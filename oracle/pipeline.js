// Der KI-Lauf: Pool für anstehende Runden erzeugen, fällige Ereignisse auswerten.
// Ohne eigene Abhängigkeiten nach außen: ask (Claude) und store (Datenbank) werden hereingereicht,
// damit sich der Ablauf ohne Schlüssel und ohne Netz testen lässt.
"use strict";
const Core = require("../js/core.js");
const Oracle = require("../js/oracle.js");

const MODE_NAME = { week: "Wochenrunde", month: "Monatsrunde", year: "Jahresrunde" };
const WEEKDAYS = ["Sonntag", "Montag", "Dienstag", "Mittwoch", "Donnerstag", "Freitag", "Samstag"];
const de = (day) => { const [y, m, d] = day.split("-"); return `${d}.${m}.${y}`; };
const todayLine = (now) => `Heute ist ${WEEKDAYS[now.getDay()]}, der ${de(Core.ymd(now))}.`;
function roundLine(p) {
  const what = p.mode === "week" ? `KW ${p.num}` : p.mode === "month" ? `${String(p.num).padStart(2, "0")}/${p.year}` : String(p.num);
  return `${MODE_NAME[p.mode]} ${what}, ${de(p.start)} bis ${de(p.lastEventDay)}`;
}
const LEAD_DAYS = { week: 2, month: 4, year: 10 }; // so viele Tage vor Rundenbeginn entsteht der Pool
const SEARCHES = { generate: 3, resolve: 4 };

// Welche Runden brauchen jetzt einen Pool? Die laufende, solange ihr Tippfenster offen ist,
// und die nächste, sobald ihr Beginn nahe ist.
function targets(now) {
  const out = [];
  for (const mode of Core.MODE_IDS) {
    const cur = Core.period(mode, now);
    if (Core.tipWindowOpen(cur, now)) out.push(cur);
    const next = Core.nextPeriod(cur);
    if (now >= Core.addDays(Core.parseYmd(next.start), -LEAD_DAYS[mode])) out.push(next);
  }
  return out;
}

// Abgeschnittene Antwort retten: alles bis zum letzten vollständigen Element behalten
function salvage(text) {
  const t = String(text || "");
  const start = t.indexOf("["), end = t.lastIndexOf("}");
  if (start < 0 || end < start) throw new Error("nichts zu retten");
  return Oracle.parseJson(t.slice(start, end + 1) + "]");
}

async function askJson(ask, req) {
  let last;
  for (let attempt = 0; attempt < 2; attempt++) {
    const reminder = attempt ? "\n\nWichtig: Deine letzte Antwort war kein gültiges JSON. Fasse dich kurz, antworte nur mit JSON und verwende innerhalb der Texte keine doppelten Anführungszeichen." : "";
    let res;
    try {
      res = await ask({ ...req, prompt: req.prompt + reminder, maxTokens: (req.maxTokens || 4000) * (attempt ? 2 : 1) });
      return { json: Oracle.parseJson(res.text), sources: res.sources || [] };
    } catch (e) {
      if (res) {
        try { return { json: salvage(res.text), sources: res.sources || [] }; } catch { /* nächster Versuch */ }
        const text = String(res.text || "");
        last = new Error(`Antwort der KI ist kein JSON (${e.message}; Ende: ${res.stop || "?"}; ${text.length} Zeichen; Schluss: ${JSON.stringify(text.slice(-160))})`);
      } else last = e;
    }
  }
  throw last;
}

const host = (url) => { try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return ""; } };
const httpsOnly = (url) => (/^https:\/\//i.test(String(url || "")) ? String(url) : "");
// Eine Quelle zählt nur, wenn die Websuche sie in diesem Aufruf wirklich geliefert hat
function matchSource(url, sources) {
  const clean = (u) => String(u || "").trim().replace(/[#?].*$/, "").replace(/\/$/, "").toLowerCase();
  const want = clean(url);
  return want ? sources.find((s) => clean(s.url) === want) || null : null;
}
const norm = (s) => s.toLowerCase().replace(/[^a-z0-9äöüß ]/g, "").replace(/\s+/g, " ").slice(0, 60);

// ---- 1. Erzeugen ----------------------------------------------------------------------------------
const GEN_SYSTEM =
  "Du bist die Ereignis-Redaktion des Tippspiels „Nostradamus“. Du recherchierst mit der Websuche aktuelle Meldungen und " +
  "feste Termine, formulierst daraus Ja/Nein-Vorhersagen über kommende, öffentlich nachprüfbare Ereignisse und schätzt deren " +
  "Eintrittswahrscheinlichkeit nüchtern und kalibriert. Deine Antwort endet mit gültigem JSON ohne Markdown.";

function genPrompt({ period, sub, count, now }) {
  const [subName, hint] = Oracle.SUB_HINT[sub];
  return `${todayLine(now)}
Runde: ${roundLine(period)}
Kategorie: ${Oracle.CAT_NAME[Core.categoryOf(sub)]} › ${subName} (${hint})

Aufgabe: Suche zuerst im Netz nach aktuellen Meldungen und nach festen Terminen dieser Unterkategorie, die zwischen dem ${de(period.firstEventDay)} und dem ${de(period.lastEventDay)} liegen (Spielpläne, Sitzungen, Wahlen, Verleihungen, Veröffentlichungen, Zahlen mit festem Veröffentlichungstag). Formuliere danach ${count} verschiedene Vorhersagen.

Regeln:
1. Jede Vorhersage ist eine Aussage, die am Ende eindeutig wahr oder falsch ist, zum Beispiel „X gewinnt am 03.01.2027 gegen Y“ oder „Z geschieht bis 31.01.2027“. Keine Fragen, keine Mehrfachauswahl, keine Schätzfragen ohne feste Schwelle.
2. Die Entscheidung fällt frühestens am ${de(period.firstEventDay)} und spätestens am ${de(period.lastEventDay)}. „deadline“ ist der Tag, an dem das Ergebnis spätestens feststeht. Nichts, was heute schon entschieden ist oder vor dem ${de(period.firstEventDay)} entschieden wird.
3. Das Ergebnis muss sich später durch Nachrichtenmeldungen belegen lassen; ohne Meldung wird die Vorhersage annulliert. Nenne konkrete Namen, Schwellenwerte und Termine. Vermeide Dehnbares wie „deutlich“, „erfolgreich“ oder „sorgt für Aufsehen“.
4. „probability“ ist die Wahrscheinlichkeit in Prozent (5 bis 95), dass die Aussage wahr wird. Schätze ehrlich und nutze Erfahrungswerte: Favoriten gewinnen nicht immer, Angekündigtes verzögert sich oft, und die meisten Überraschungen bleiben aus. Mische wahrscheinliche, offene und unwahrscheinliche Vorhersagen.
5. Tabu sind Todesfälle, Gewalt, Kriegshandlungen, Anschläge, Unglücke, Naturkatastrophen, Krankheiten einzelner Personen und Spekulationen über das Privatleben.
6. Stütze dich nur auf das, was die Suche ergeben hat. Erfinde keine Termine und keine Fakten. Findest du zu wenig Belastbares, liefere lieber weniger Vorhersagen.
7. Jede Vorhersage ist für sich verständlich. Keine zwei Vorhersagen zum selben Ereignis.
8. Schreibe „statement“, „rationale“ und „criterion“ auf Deutsch.

Antworte am Ende mit einem JSON-Array. Jedes Element:
{"statement": "…", "deadline": "JJJJ-MM-TT", "probability": 35, "rationale": "ein bis zwei Sätze, warum diese Wahrscheinlichkeit", "criterion": "woran man das Ergebnis erkennt", "source_url": "Adresse des Suchtreffers, auf den du dich stützt, unverändert übernommen, sonst leer"}
Verwende innerhalb der Texte keine doppelten Anführungszeichen.`;
}

const CHECK_SYSTEM =
  "Du bist die strenge Schlussredaktion des Tippspiels „Nostradamus“. Du prüfst Vorhersagen, bevor sie ungesehen " +
  "veröffentlicht werden, und lässt im Zweifel durchfallen. Du antwortest ausschließlich mit gültigem JSON.";

const TRANSLATE_SYSTEM =
  "Du übersetzt Vorhersagen eines Tippspiels vom Deutschen ins Englische: genau, natürlich, ohne etwas hinzuzufügen oder " +
  "wegzulassen. Namen, Zahlen und Daten bleiben unverändert. Du antwortest ausschließlich mit gültigem JSON.";

function translatePrompt(events) {
  return `Übersetze die Texte ins Englische. Antworte mit einem JSON-Array in derselben Reihenfolge, je Element {"nr": 1, "statement": "…", "rationale": "…", "criterion": "…"}. Verwende innerhalb der Texte keine doppelten Anführungszeichen.

${JSON.stringify(events.map((e, i) => ({ nr: i + 1, statement: e.statement, rationale: e.rationale, criterion: e.criterion })))}`;
}

// Deutsche Pool-Ereignisse einer Unterkategorie: suchen und entwerfen → Regelprüfung → KI-Selbstprüfung
async function generateSub({ ask, period, sub, count, now }) {
  const stats = { drafted: 0, ruleRejected: 0, checkRejected: 0 };
  const { json, sources } = await askJson(ask, { system: GEN_SYSTEM, prompt: genPrompt({ period, sub, count: count + 2, now }), searches: SEARCHES.generate, maxTokens: 8000 });
  const drafts = [], seen = new Set();
  for (const raw of Array.isArray(json) ? json : []) {
    stats.drafted++;
    const v = Core.validateEvent(raw, period);
    const key = v.ok ? norm(v.event.statement) : "";
    if (!v.ok || seen.has(key)) { stats.ruleRejected++; continue; }
    seen.add(key);
    const src = matchSource(raw.source_url, sources);
    drafts.push({ statement: v.event.statement, deadline: v.event.deadline, prob: v.event.prob, rationale: v.event.rationale, criterion: v.event.criterion,
      source_title: src ? src.title.slice(0, 200) : "", source_url: src ? httpsOnly(src.url) : "" });
  }
  if (!drafts.length) return { events: [], stats };

  // Selbstprüfung ohne erneute Suche; die Suchtreffer dienen als Abgleich. Ohne Urteil wird nichts veröffentlicht.
  const headlines = sources.slice(0, 30).map((s) => ({ date: s.age, src: host(s.url), title: s.title }));
  const check = await askJson(ask, { system: CHECK_SYSTEM, prompt: Oracle.checkPrompt({ period, sub, headlines, events: drafts, now }), maxTokens: 2000 });
  const verdicts = Array.isArray(check.json) ? check.json : [];
  const events = [];
  drafts.forEach((d, i) => {
    const v = verdicts.find((x) => Number(x.nr) === i + 1);
    if (!v || v.ok !== true) { stats.checkRejected++; return; }
    if (events.length >= count) return;
    const n = events.length + 1;
    events.push({ ...d, prob: Number.isFinite(Number(v.probability)) ? Core.clampProb(v.probability) : d.prob,
      id: `${period.id}|de|${sub}|${n}`, key: `${period.id}|${sub}|${n}`, round_id: period.id, lang: "de", sub });
  });
  return { events, stats };
}

async function translateSub({ ask, events }) {
  const { json } = await askJson(ask, { system: TRANSLATE_SYSTEM, prompt: translatePrompt(events), maxTokens: 4000 });
  const out = [];
  events.forEach((e, i) => {
    const t = (Array.isArray(json) ? json : []).find((x) => Number(x.nr) === i + 1);
    const statement = t ? String(t.statement || "").trim() : "";
    if (statement.length < 15 || statement.length > 300) return;
    out.push({ ...e, id: e.id.replace("|de|", "|en|"), lang: "en", statement,
      rationale: String(t.rationale || "").trim().slice(0, 400), criterion: String(t.criterion || "").trim().slice(0, 300) });
  });
  return out;
}

async function parallel(items, limit, fn) {
  const queue = items.slice();
  await Promise.all(Array.from({ length: Math.min(limit, queue.length) }, async () => { while (queue.length) await fn(queue.shift()); }));
}

async function generateRound({ ask, store, period, now, log, subs = Core.ALL_SUBS }) {
  await store.upsertRound({ id: period.id, mode: period.mode, starts: period.start, ends: period.end, tip_close: `${period.tipClose} 00:00:00 Europe/Berlin` });
  const have = await store.roundEvents(period.id);
  const perSub = Core.MODES[period.mode].perSub;
  await parallel(subs, 4, async (sub) => {
    try {
      let german = have.filter((e) => e.sub === sub && e.lang === "de");
      if (!german.length) {
        const { events, stats } = await generateSub({ ask, period, sub, count: perSub, now });
        log(`${period.id} ${sub}: ${events.length} Ereignisse (entworfen ${stats.drafted}, Regeln −${stats.ruleRejected}, Prüfung −${stats.checkRejected})`);
        if (!events.length) return;
        await store.insertEvents(events);
        german = events;
      }
      if (!have.some((e) => e.sub === sub && e.lang === "en")) {
        const english = await translateSub({ ask, events: german });
        if (english.length) await store.insertEvents(english);
        log(`${period.id} ${sub}: ${english.length} übersetzt`);
      }
    } catch (e) { log(`${period.id} ${sub}: FEHLER ${String(e.message || e).slice(0, 200)}`); }
  });
}

// ---- 2. Auswerten ---------------------------------------------------------------------------------
const RESOLVE_SYSTEM =
  "Du bist die Schiedsstelle des Tippspiels „Nostradamus“. Du suchst im Netz nach Meldungen und entscheidest ausschließlich " +
  "anhand gefundener Meldungen, ob eine Vorhersage eingetreten ist. Dein eigenes Wissen zählt nicht als Beleg. Reicht keine " +
  "Meldung aus, sagst du das. Deine Antwort endet mit gültigem JSON ohne Markdown.";

function resolvePrompt({ events, now }) {
  const list = events.map((e, i) => `${i + 1}. „${e.statement}“ | Stichtag ${de(e.deadline)} | Prüfkriterium: ${e.criterion || "–"}`).join("\n");
  return `${todayLine(now)}

Vorhersagen, deren Stichtag vorbei ist:
${list}

Suche im Netz nach Meldungen zum Ausgang und entscheide jede Vorhersage:
- "yes": Eine gefundene Meldung belegt, dass die Vorhersage eingetreten ist.
- "no": Eine gefundene Meldung belegt den entscheidenden Ausgang, und danach ist die Vorhersage nicht eingetreten (zum Beispiel ein anderes Spielergebnis, eine andere Entscheidung, ein anderer Messwert).
- "unknown": Keine gefundene Meldung belegt das Ergebnis ausreichend. Das bloße Fehlen einer Meldung ist kein Beleg.

Antworte am Ende mit einem JSON-Array, ein Element je Vorhersage, in derselben Reihenfolge:
{"nr": 1, "outcome": "yes" | "no" | "unknown", "source_url": "Adresse des belegenden Suchtreffers, unverändert übernommen, sonst leer", "why_de": "ein Satz auf Deutsch", "why_en": "derselbe Satz auf Englisch"}
Verwende innerhalb der Texte keine doppelten Anführungszeichen.`;
}

// Wertet die fälligen Ereignisse einer Unterkategorie gemeinsam aus. Ja oder Nein gilt nur mit einem
// Suchtreffer als Beleg; sonst wird am nächsten Tag erneut gesucht und nach der Frist annulliert.
async function resolveBatch({ ask, store, events, now, log }) {
  const today = Core.ymd(now);
  let verdicts = [], sources = [];
  try {
    const res = await askJson(ask, { system: RESOLVE_SYSTEM, prompt: resolvePrompt({ events, now }), searches: SEARCHES.resolve, maxTokens: 3000 });
    verdicts = Array.isArray(res.json) ? res.json : [];
    sources = res.sources;
  } catch (e) { log(`Auswertung ${events[0].sub}: FEHLER ${String(e.message || e).slice(0, 200)}`); }
  for (const [i, ev] of events.entries()) {
    const v = verdicts.find((x) => Number(x.nr) === i + 1) || {};
    const src = matchSource(v.source_url, sources);
    if ((v.outcome === "yes" || v.outcome === "no") && src && httpsOnly(src.url)) {
      await store.setOutcome(ev.key, { outcome: v.outcome, outcome_title: `${host(src.url)}: ${src.title}`.slice(0, 200), outcome_url: src.url, last_try: today },
        { de: String(v.why_de || "").slice(0, 300), en: String(v.why_en || "").slice(0, 300) });
      log(`${ev.key}: ${v.outcome}`);
    } else if (Core.isExpired(ev, now)) {
      await store.setOutcome(ev.key, { outcome: "void", last_try: today }, { de: "", en: "" });
      log(`${ev.key}: annulliert (kein Beleg)`);
    } else {
      await store.setOutcome(ev.key, { last_try: today }, null);
      log(`${ev.key}: noch kein Beleg`);
    }
  }
}

async function resolveDue({ ask, store, now, log }) {
  const due = (await store.dueEvents(Core.ymd(now))).filter((e) => Core.isDue(e, now));
  const batches = new Map();
  for (const e of due) {
    const k = e.round_id + "|" + e.sub;
    if (!batches.has(k)) batches.set(k, []);
    batches.get(k).push(e);
  }
  await parallel([...batches.values()], 3, (events) => resolveBatch({ ask, store, events, now, log }));
  return due.length;
}

async function run({ ask, store, now = Core.wallClock(), log = console.log, only }) {
  if (!only || only === "generate") for (const period of targets(now)) await generateRound({ ask, store, period, now, log });
  if (!only || only === "resolve") log(`Auswertung: ${await resolveDue({ ask, store, now, log })} fällige Ereignisse`);
}

module.exports = { targets, generateSub, translateSub, generateRound, resolveBatch, resolveDue, run, matchSource, genPrompt, resolvePrompt };
