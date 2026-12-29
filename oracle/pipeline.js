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
const MAX_TRY_DAYS = 2; // an so vielen Tagen wird ein dünnes Thema einer Runde höchstens nachgefüllt
const SEARCHES = { generate: 2, resolve: 4 };
// Auswertung: eine Suche je Ereignis plus eine, höchstens SEARCHES.resolve; höchstens RESOLVE_BATCH Ereignisse je Aufruf
const resolveSearches = (n) => Math.min(SEARCHES.resolve, n + 1);
const RESOLVE_BATCH = 8;
const TRANSLATE_BATCH = 15; // so viele Ereignisse übersetzt ein Aufruf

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

// Betreffen zwei Aussagen dasselbe Ereignis? Vergleich der Wortstämme (erste fünf Buchstaben) und Zahlen.
function stems(s) {
  return new Set(String(s || "").toLowerCase().split(/[^a-z0-9äöüß]+/).filter((w) => w.length > 3 || /^\d+$/.test(w)).map((w) => (/^\d+$/.test(w) ? w : w.slice(0, 5))));
}
function similar(a, b) {
  const x = stems(a), y = stems(b);
  if (x.size < 3 || y.size < 3) return false;
  let both = 0;
  for (const w of x) if (y.has(w)) both++;
  return both / (x.size + y.size - both) >= 0.6;
}

// Kalender-Vorhersagen: ob ein fest angesetzter Termin stattfindet, beginnt oder endet. Das ist keine Weissagung.
const DATE = "am (?:[A-Za-zäöü]+, )?\\d{1,2}\\.\\d{1,2}\\.\\d{4}";
const CALENDAR = [
  /\bfinde[nt]\b.*\bstatt\b/i,
  /wie geplant|planmäßig|wie (?:im|vom|von) .{0,60}vorgesehen/i,
  new RegExp(`\\b(?:beginnt|beginnen|endet|enden|startet|starten|eröffnet|spielt|spielen)\\b.*\\b${DATE}`, "i"),
  new RegExp(`\\bgibt\\b.*\\b${DATE} bekannt`, "i"),
];
// Fast sichere Aussagen sind keine Weissagung: Über dieser Quote kommt nichts in den Pool.
const SURE = 85;
const calendarOnly = (s) => CALENDAR.some((r) => r.test(String(s)));

// Jahresrunde: Die Stichtage sollen sich über das Jahr verteilen. Je Unterkategorie dürfen sich
// höchstens EARLY_MAX Ereignisse in den ersten EARLY_DAYS Tagen entscheiden.
const EARLY_DAYS = 60, EARLY_MAX = 2;
const earlyCutoff = (period) => (period.mode === "year" ? Core.ymd(Core.addDays(Core.parseYmd(period.start), EARLY_DAYS)) : "");

// ---- 1. Erzeugen ----------------------------------------------------------------------------------
const GEN_SYSTEM =
  "Du bist die Ereignis-Redaktion des Tippspiels „Nostradamus“. Du recherchierst mit der Websuche aktuelle Meldungen und " +
  "feste Termine, formulierst daraus Ja/Nein-Vorhersagen über kommende, öffentlich nachprüfbare Ereignisse und schätzt deren " +
  "Eintrittswahrscheinlichkeit nüchtern und kalibriert. Deine Antwort endet mit gültigem JSON ohne Markdown.";

function genPrompt({ period, sub, count, now, avoid = [] }) {
  const [subName, hint] = Oracle.SUB_HINT[sub];
  const cutoff = earlyCutoff(period);
  const spread = cutoff ? `\n9. Dies ist eine Jahresrunde: Verteile die Stichtage über das ganze Jahr. Höchstens ${EARLY_MAX} Vorhersagen dürfen sich vor dem ${de(cutoff)} entscheiden; die übrigen betreffen Ereignisse im Frühjahr, Sommer, Herbst und zum Jahresende (Meisterschaften, Wahlen, Jahresbilanzen, angekündigte Starts, Rekorde und Schwellenwerte im Jahresverlauf).` : "";
  const taken = avoid.length ? `\n\nDiese Vorhersagen gibt es in der Runde schon. Formuliere nichts, was dasselbe Ereignis betrifft:\n${avoid.slice(-40).map((s) => "- " + s).join("\n")}` : "";
  return `${todayLine(now)}
Runde: ${roundLine(period)}
Kategorie: ${Oracle.CAT_NAME[Core.categoryOf(sub)]} › ${subName} (${hint})

Aufgabe: Suche zuerst im Netz nach aktuellen Meldungen und nach festen Terminen dieser Unterkategorie, die zwischen dem ${de(period.firstEventDay)} und dem ${de(period.lastEventDay)} liegen (Spielpläne, Sitzungen, Wahlen, Verleihungen, Veröffentlichungen, Zahlen mit festem Veröffentlichungstag). Formuliere danach ${count} verschiedene Vorhersagen.

Regeln:
1. Jede Vorhersage ist eine Aussage, die am Ende eindeutig wahr oder falsch ist, zum Beispiel „X gewinnt am 03.01.2027 gegen Y“ oder „Z geschieht bis 31.01.2027“. Keine Fragen, keine Mehrfachauswahl, keine Schätzfragen ohne feste Schwelle.
2. Die Entscheidung fällt frühestens am ${de(period.firstEventDay)} und spätestens am ${de(period.lastEventDay)}. „deadline“ ist der Tag, an dem das Ergebnis spätestens feststeht. Nichts, was heute schon entschieden ist oder vor dem ${de(period.firstEventDay)} entschieden wird. Bis zum ${de(period.firstEventDay)} darf noch getippt werden: Kann eine Vorhersage schon vorher eintreten oder scheitern (zum Beispiel „Z geschieht bis …“, obwohl Z jederzeit geschehen kann), ist sie unzulässig. „earliest“ ist der früheste Tag, an dem das Ergebnis feststehen kann; er darf nicht vor dem ${de(period.firstEventDay)} liegen.
3. Das Ergebnis muss sich später durch Nachrichtenmeldungen belegen lassen; ohne Meldung wird die Vorhersage annulliert. Nenne konkrete Namen, Schwellenwerte und Termine. Vermeide Dehnbares wie „deutlich“, „erfolgreich“ oder „sorgt für Aufsehen“.
4. „probability“ ist die Wahrscheinlichkeit in Prozent (5 bis 95), dass die Aussage wahr wird. Schätze ehrlich und nutze Erfahrungswerte: Favoriten gewinnen nicht immer, Angekündigtes verzögert sich oft, und die meisten Überraschungen bleiben aus. Mische wahrscheinliche, offene und unwahrscheinliche Vorhersagen. Nichts über ${SURE} Prozent: Was so gut wie sicher eintritt, ist keine Vorhersage.
5. Tabu sind Todesfälle, Gewalt, Kriegshandlungen, Anschläge, Unglücke, Naturkatastrophen, Krankheiten einzelner Personen und Spekulationen über das Privatleben.
6. Stütze dich nur auf das, was die Suche ergeben hat. Erfinde keine Termine und keine Fakten. Findest du zu wenig Belastbares, liefere lieber weniger Vorhersagen.
7. Jede Vorhersage ist für sich verständlich. Keine zwei Vorhersagen zum selben Ereignis. Bleibe eng bei dieser Unterkategorie.
8. Keine Vorhersagen darüber, ob ein fest angesetzter Termin, Wettkampf oder eine Veranstaltung planmäßig stattfindet, beginnt oder endet, und keine darüber, ob eine Behörde ihre Zahlen am angekündigten Tag veröffentlicht. Vorherzusagen ist das Ergebnis, nicht der Kalender.${spread}
10. Schreibe „statement“, „rationale“ und „criterion“ auf Deutsch.

Antworte am Ende mit einem JSON-Array. Jedes Element:
{"statement": "…", "earliest": "JJJJ-MM-TT", "deadline": "JJJJ-MM-TT", "probability": 35, "rationale": "ein Satz, höchstens 25 Wörter, warum diese Wahrscheinlichkeit", "criterion": "woran man das Ergebnis erkennt", "source_url": "Adresse des Suchtreffers, auf den du dich stützt, unverändert übernommen, sonst leer"}
Verwende innerhalb der Texte keine doppelten Anführungszeichen.${taken}`;
}

const CHECK_SYSTEM =
  "Du bist die strenge Schlussredaktion des Tippspiels „Nostradamus“. Du prüfst Vorhersagen, bevor sie ungesehen " +
  "veröffentlicht werden, und lässt im Zweifel durchfallen. Durchfallen lässt du Vorhersagen, deren Ausgang schon vor dem ersten Tag der Runde feststehen kann, weil bis dahin noch getippt wird. Durchfallen lässt du auch Vorhersagen, die nur fragen, ob ein fest angesetzter Termin oder eine " +
  "Veranstaltung planmäßig stattfindet, beginnt oder endet. Du antwortest ausschließlich mit gültigem JSON.";

const TRANSLATE_SYSTEM =
  "Du übersetzt Vorhersagen eines Tippspiels vom Deutschen ins Englische: genau, natürlich, ohne etwas hinzuzufügen oder " +
  "wegzulassen. Namen, Zahlen und Daten bleiben unverändert. Du antwortest ausschließlich mit gültigem JSON.";

function translatePrompt(events) {
  return `Übersetze die Texte ins Englische. Antworte mit einem JSON-Array in derselben Reihenfolge, je Element {"nr": 1, "statement": "…", "rationale": "…", "criterion": "…"}. Verwende innerhalb der Texte keine doppelten Anführungszeichen.

${JSON.stringify(events.map((e, i) => ({ nr: i + 1, statement: e.statement, rationale: e.rationale, criterion: e.criterion })))}`;
}

// Deutsche Pool-Ereignisse einer Unterkategorie: suchen und entwerfen → Regelprüfung → KI-Selbstprüfung
// avoid: Aussagen, die es in der Runde schon gibt (auch aus anderen Unterkategorien); startNo: höchste vergebene Nummer;
// earlyHave: so viele frühe Ereignisse hat die Unterkategorie schon (nur Jahresrunde)
async function generateSub({ ask, period, sub, count, now, avoid = [], startNo = 0, earlyHave = 0 }) {
  const cutoff = earlyCutoff(period);
  let early = earlyHave;
  const stats = { drafted: 0, ruleRejected: 0, checkRejected: 0 };
  const { json, sources } = await askJson(ask, { system: GEN_SYSTEM, prompt: genPrompt({ period, sub, count: count + 2, now, avoid }), searches: SEARCHES.generate, maxTokens: 8000, phase: "entwurf" });
  stats.sources = sources.length;
  const drafts = [], seen = new Set();
  for (const raw of Array.isArray(json) ? json : []) {
    stats.drafted++;
    const v = Core.validateEvent(raw, period);
    const key = v.ok ? norm(v.event.statement) : "";
    if (!v.ok || seen.has(key) || calendarOnly(v.event.statement) || avoid.some((s) => similar(s, v.event.statement))) { stats.ruleRejected++; continue; }
    // Solange getippt werden darf, soll nichts entschieden sein können: frühester Entscheidungstag ab Tippschluss
    const earliest = Core.parseYmd(String(raw.earliest || ""));
    if (!earliest || Core.ymd(earliest) < period.firstEventDay) { stats.ruleRejected++; continue; }
    if (cutoff && v.event.deadline < cutoff && ++early > EARLY_MAX) { stats.ruleRejected++; continue; }
    seen.add(key);
    const src = matchSource(raw.source_url, sources);
    drafts.push({ statement: v.event.statement, deadline: v.event.deadline, prob: v.event.prob, rationale: v.event.rationale, criterion: v.event.criterion,
      source_title: src ? src.title.slice(0, 200) : "", source_url: src ? httpsOnly(src.url) : "" });
  }
  if (!drafts.length) return { events: [], stats };

  // Selbstprüfung ohne erneute Suche; die Suchtreffer dienen als Abgleich. Ohne Urteil wird nichts veröffentlicht.
  const headlines = sources.slice(0, 30).map((s) => ({ date: s.age, src: host(s.url), title: s.title }));
  const check = await askJson(ask, { system: CHECK_SYSTEM, prompt: Oracle.checkPrompt({ period, sub, headlines, events: drafts, now }), maxTokens: 3000, phase: "pruefung", effort: "low" });
  const verdicts = Array.isArray(check.json) ? check.json : [];
  const events = [];
  drafts.forEach((d, i) => {
    const v = verdicts.find((x) => Number(x.nr) === i + 1);
    if (!v || v.ok !== true) { stats.checkRejected++; return; }
    if (events.length >= count) return;
    const n = startNo + events.length + 1;
    const prob = Number.isFinite(Number(v.probability)) ? Core.clampProb(v.probability) : d.prob;
    if (prob > SURE) { stats.checkRejected++; return; }
    events.push({ ...d, prob,
      id: `${period.id}|de|${sub}|${n}`, key: `${period.id}|${sub}|${n}`, round_id: period.id, lang: "de", sub });
  });
  return { events, stats };
}

async function translateSub({ ask, events }) {
  const { json } = await askJson(ask, { system: TRANSLATE_SYSTEM, prompt: translatePrompt(events), maxTokens: 8000, phase: "uebersetzung", effort: "low" });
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

// Räumt den Pool einer Runde auf, bevor er ergänzt wird: Doppelungen zwischen Unterkategorien, bloße Termine und (Jahresrunde)
// zu viele frühe Stichtage. Gelöscht wird nur, was noch keine Gruppe gezogen hat.
async function prune({ store, period, have, log }) {
  if (!store.roundDraws || !store.deleteEvents) return have;
  const keyOf = new Map(have.map((e) => [e.id, e.key]));
  const drawn = new Set((await store.roundDraws(period.id)).map((id) => keyOf.get(id)));
  const cutoff = earlyCutoff(period), kept = [], early = {}, gone = [];
  for (const e of have.filter((x) => x.lang === "de").sort((x, y) => (x.id < y.id ? -1 : 1))) {
    const isEarly = cutoff && e.deadline < cutoff;
    const drop = e.prob > SURE || calendarOnly(e.statement) || kept.some((k) => k.sub !== e.sub && similar(k.statement, e.statement)) || (isEarly && (early[e.sub] || 0) >= EARLY_MAX);
    if (drop && !drawn.has(e.key)) { gone.push(e.key); continue; }
    kept.push(e);
    if (isEarly) early[e.sub] = (early[e.sub] || 0) + 1;
  }
  if (!gone.length) return have;
  await store.deleteEvents(gone);
  log(`${period.id}: ${gone.length} Ereignisse aus dem Pool entfernt (Doppelungen, bloße Termine, fast Sicheres oder zu früher Stichtag)`);
  return have.filter((e) => !gone.includes(e.key));
}

// translate: englische Fassungen erzeugen (nur nötig, wenn es eine englische Gruppe gibt)
async function generateRound({ ask, store, period, now, log, subs = Core.ALL_SUBS, translate = true }) {
  await store.upsertRound({ id: period.id, mode: period.mode, starts: period.start, ends: period.end, tip_close: `${period.tipClose} 00:00:00 Europe/Berlin` });
  let have = await store.roundEvents(period.id);
  try { have = await prune({ store, period, have, log }); }
  catch (e) { log(`${period.id}: Aufräumen übersprungen (${String(e.message || e).slice(0, 200)})`); have = await store.roundEvents(period.id); }
  const perSub = Core.MODES[period.mode].perSub, cutoff = earlyCutoff(period);
  const taken = have.filter((e) => e.lang === "de").map((e) => e.statement); // wächst während des Laufs
  // Versuchstage je Unterkategorie; null = Zähler nicht verfügbar, dann ohne Begrenzung
  const today = Core.ymd(now);
  let tries = null;
  if (store.tries && store.addTry) {
    try { tries = await store.tries(period.id); }
    catch (e) { log(`${period.id}: Versuchszähler nicht verfügbar (${String(e.message || e).slice(0, 120)}), es wird ohne Begrenzung nachgefüllt`); }
  }
  const mayTry = (sub) => {
    if (!tries) return true;
    const mine = tries.filter((t) => t.sub === sub);
    return mine.length < MAX_TRY_DAYS && !mine.some((t) => String(t.day).slice(0, 10) === today);
  };
  let failed = 0;
  const added = []; // in diesem Lauf neu entstandene deutsche Ereignisse
  await parallel(subs, 4, async (sub) => {
    try {
      const german = have.filter((e) => e.sub === sub && e.lang === "de");
      // Auffüllen, wenn die Unterkategorie leer ist oder weniger als die Hälfte des Solls hat
      const need = german.length < Math.ceil(perSub / 2) ? perSub - german.length : 0;
      if (need && mayTry(sub)) {
        const startNo = Math.max(0, ...german.map((e) => Number(e.id.split("|").pop()) || 0));
        const earlyHave = cutoff ? german.filter((e) => e.deadline < cutoff).length : 0;
        const { events, stats } = await generateSub({ ask, period, sub, count: need, now, avoid: taken.slice(), startNo, earlyHave });
        // Läuft parallel: was inzwischen eine andere Unterkategorie geliefert hat, zählt ebenfalls als vergeben
        const fresh = events.filter((e) => !taken.some((s) => similar(s, e.statement)));
        taken.push(...fresh.map((e) => e.statement));
        log(`${period.id} ${sub}: ${fresh.length} Ereignisse (entworfen ${stats.drafted}, Regeln −${stats.ruleRejected}, Prüfung −${stats.checkRejected}, doppelt −${events.length - fresh.length})`);
        if (fresh.length) await store.insertEvents(fresh);
        // Erst jetzt zählt der Versuch: Fällt die KI oder das Speichern aus, bleibt er erhalten. Ein Tag ohne
        // Suchtreffer und ohne Entwurf (Suche gestört) zählt ebenfalls nicht.
        if (tries && (stats.drafted > 0 || stats.sources > 0)) {
          try { await store.addTry(period.id, sub, today); }
          catch (e) { log(`${period.id} ${sub}: Versuch nicht gezählt (${String(e.message || e).slice(0, 120)})`); }
        }
        added.push(...fresh);
      }
    } catch (e) { failed++; log(`${period.id} ${sub}: FEHLER ${String(e.message || e).slice(0, 200)}`); }
  });
  if (translate) {
    // Alles Deutsche der Runde ohne englische Fassung, gebündelt über die Themen hinweg
    const english = new Set(have.filter((e) => e.lang === "en").map((e) => e.key));
    const todo = [...have.filter((e) => e.lang === "de" && subs.includes(e.sub)), ...added].filter((e) => !english.has(e.key));
    for (let i = 0; i < todo.length; i += TRANSLATE_BATCH) {
      try {
        const out = await translateSub({ ask, events: todo.slice(i, i + TRANSLATE_BATCH) });
        if (out.length) await store.insertEvents(out);
        log(`${period.id}: ${out.length} übersetzt`);
      } catch (e) { failed++; log(`${period.id} Übersetzung: FEHLER ${String(e.message || e).slice(0, 200)}`); }
    }
  }
  return failed;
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
{"nr": 1, "outcome": "yes" | "no" | "unknown", "source_url": "Adresse des belegenden Suchtreffers, unverändert übernommen, sonst leer", "decided_on": "JJJJ-MM-TT: der Tag, an dem das Ergebnis laut Meldung feststand (bei einer Vorhersage mit „bis“ der Tag, an dem das Ereignis eintrat), sonst leer", "why_de": "ein Satz auf Deutsch", "why_en": "derselbe Satz auf Englisch"}
Verwende innerhalb der Texte keine doppelten Anführungszeichen.`;
}

// Tag, an dem das Ergebnis laut KI feststand, wenn er vor dem Tippschluss der Runde liegt; sonst "".
// Ohne brauchbares Datum gilt das Urteil wie bisher.
function decidedEarly(ev, decidedOn) {
  const day = Core.parseYmd(String(decidedOn || "").slice(0, 10));
  let period = null;
  try { period = Core.periodById(ev.round_id); } catch { period = null; }
  return day && period && Core.ymd(day) < period.tipClose ? Core.ymd(day) : "";
}

// Wertet die fälligen Ereignisse einer Unterkategorie gemeinsam aus. Ja oder Nein gilt nur mit einem
// Suchtreffer als Beleg; sonst wird am nächsten Tag erneut gesucht und nach der Frist annulliert.
// Annulliert wird nur, wenn die KI zu genau diesem Ereignis geantwortet hat. Fällt die KI aus (Guthaben leer,
// Störung) oder fehlt ein Ereignis in der Antwort, bleibt es unberührt und ist beim nächsten Lauf wieder dran.
// Gibt die Zahl der Ereignisse zurück, die nicht ausgewertet werden konnten.
async function resolveBatch({ ask, store, events, now, log }) {
  const today = Core.ymd(now);
  let verdicts, sources;
  try {
    const res = await askJson(ask, { system: RESOLVE_SYSTEM, prompt: resolvePrompt({ events, now }), searches: resolveSearches(events.length), maxTokens: 3000, phase: "auswertung" });
    verdicts = (Array.isArray(res.json) ? res.json : []).filter((x) => x && typeof x === "object");
    sources = res.sources;
  } catch (e) {
    log(`Auswertung ${events[0].sub}: FEHLER ${String(e.message || e).slice(0, 200)}`);
    return events.length;
  }
  let failed = 0;
  for (const [i, ev] of events.entries()) {
    const v = verdicts.find((x) => Number(x.nr) === i + 1);
    if (!v || !["yes", "no", "unknown"].includes(v.outcome)) { failed++; log(`${ev.key}: FEHLER keine Antwort der KI zu diesem Ereignis`); continue; }
    const src = matchSource(v.source_url, sources);
    try {
      const early = (v.outcome === "yes" || v.outcome === "no") && src && httpsOnly(src.url) ? decidedEarly(ev, v.decided_on) : "";
      if (early) {
        // Stand schon fest, als noch getippt werden durfte: niemand bekommt Punkte
        await store.setOutcome(ev.key, { outcome: "void", outcome_title: `${host(src.url)}: ${src.title}`.slice(0, 200), outcome_url: src.url, last_try: today },
          { de: `Stand schon am ${de(early)} fest, vor dem Tippschluss.`, en: `Was already decided on ${early}, before tips closed.` });
        log(`${ev.key}: annulliert (schon am ${early} entschieden, vor Tippschluss)`);
      } else if ((v.outcome === "yes" || v.outcome === "no") && src && httpsOnly(src.url)) {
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
    } catch (e) { failed++; log(`${ev.key}: FEHLER beim Speichern ${String(e.message || e).slice(0, 200)}`); }
  }
  return failed;
}

async function resolveDue({ ask, store, now, log, stats }) {
  const due = (await store.dueEvents(Core.ymd(now))).filter((e) => Core.isDue(e, now));
  const batches = new Map();
  for (const e of due) {
    // Ein Thema über alle Runden hinweg gemeinsam: Woche und Monat teilen sich die Suchen
    if (!batches.has(e.sub)) batches.set(e.sub, []);
    batches.get(e.sub).push(e);
  }
  const packs = [];
  for (const list of batches.values()) {
    list.sort((a, b) => (a.round_id + "|" + a.id < b.round_id + "|" + b.id ? -1 : 1));
    for (let i = 0; i < list.length; i += RESOLVE_BATCH) packs.push(list.slice(i, i + RESOLVE_BATCH));
  }
  let failed = 0;
  await parallel(packs, 3, async (events) => { const n = await resolveBatch({ ask, store, events, now, log }); failed += n; }); // erst warten, dann zählen: sonst gehen Fehler paralleler Päckchen verloren
  if (stats) stats.failed = failed;
  return due.length;
}

// Gibt die Zahl der Fehler zurück (Themen ohne Erzeugung, Ereignisse ohne Auswertung), damit der Lauf nicht still scheitert
// subs und periods: nur für Tests und Probeläufe; sonst alle Themen der anstehenden Runden
async function run({ ask, store, now = Core.wallClock(), log = console.log, only, subs = Core.ALL_SUBS, periods = targets(now) }) {
  let failures = 0;
  if (!only || only === "generate") {
    // Englisch wird nur gebraucht, wenn eine englische Gruppe existiert. Im Zweifel übersetzen.
    let translate = true;
    if (store.hasGroupLang) { try { translate = await store.hasGroupLang("en"); } catch { translate = true; } }
    if (!translate) log("Keine englische Gruppe: Es wird nicht übersetzt.");
    for (const period of periods) failures += await generateRound({ ask, store, period, now, log, subs, translate });
  }
  if (!only || only === "resolve") {
    const stats = {};
    log(`Auswertung: ${await resolveDue({ ask, store, now, log, stats })} fällige Ereignisse`);
    failures += stats.failed;
  }
  return failures;
}

module.exports = { targets, generateSub, translateSub, generateRound, resolveBatch, resolveDue, run, matchSource, genPrompt, resolvePrompt, similar, calendarOnly, SURE, MAX_TRY_DAYS, resolveSearches, RESOLVE_BATCH, TRANSLATE_BATCH };
