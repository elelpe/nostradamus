// Nostradamus – das Orakel: KI erzeugt Ereignisse, prüft sie selbst und löst sie später auf.
// Braucht nur eine Funktion ask(prompt, system) -> Antworttext. Läuft im Browser und in Node.
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(require("./core.js"));
  else root.Oracle = factory(root.Core);
})(typeof self !== "undefined" ? self : this, function (Core) {
  "use strict";

  const CAT_NAME = { politik: "Politik und Wirtschaft", sport: "Sport", technik: "Technik und Wissenschaft", kultur: "Unterhaltung und Kultur" };
  const SUB_HINT = {
    "pol-de": ["Deutschland", "Bundestag, Bundesregierung, Parteien, Landtagswahlen, Gesetze, Umfragewerte"],
    "pol-eu": ["Europa", "EU-Kommission, EU-Parlament, EU-Gipfel, Wahlen und Regierungen europäischer Länder"],
    "pol-welt": ["Welt", "Wahlen, Gipfeltreffen, Abkommen, Vereinte Nationen, USA, China – keine Kriegshandlungen"],
    "pol-boerse": ["Börse und Unternehmen", "Aktienindizes wie DAX und Dow Jones mit festen Kursmarken, Quartalszahlen, Übernahmen, Börsengänge"],
    "pol-konjunktur": ["Konjunktur und Zinsen", "Leitzinsentscheide von EZB und Fed, Inflationsrate, Arbeitslosenzahl, BIP, ifo-Index"],
    "sp-fussball": ["Fußball", "Bundesliga, DFB-Pokal, Champions League, Nationalmannschaften, Transfers, Trainerwechsel"],
    "sp-tennis": ["Tennis", "ATP- und WTA-Turniere, Grand Slams, Weltrangliste"],
    "sp-motor": ["Motorsport", "Formel 1, MotoGP, Rallye, Langstrecke, Fahrer- und Teamwechsel"],
    "sp-us": ["US-Sport", "NFL, NBA, NHL, MLB: Spiele, Playoffs, Titel"],
    "sp-sonst": ["Weiterer Sport", "Wintersport, Handball, Basketball, Leichtathletik, Radsport, Darts, Olympia"],
    "te-ki": ["Künstliche Intelligenz", "neue Modelle und Produkte, Regulierung, Unternehmen, Finanzierungsrunden"],
    "te-geraete": ["Geräte und Software", "Smartphones, Betriebssysteme, Apps, Chips, Produktankündigungen, Messen"],
    "te-raumfahrt": ["Raumfahrt", "Raketenstarts, Missionen, ISS, Mond- und Marsprogramme"],
    "te-forschung": ["Forschung", "Studien, Entdeckungen, Zulassungen von Medikamenten, Wissenschaftspreise"],
    "te-energie": ["Energie und Klima", "Strom-, Gas- und Ölpreise mit festen Schwellen, Ausbau der Erneuerbaren, Klimakonferenzen, gemessene Rekorde"],
    "ku-film": ["Film und Serien", "Kinostarts, Einspielergebnisse, Serienstarts, Streaming-Dienste"],
    "ku-musik": ["Musik", "Charts, Albumveröffentlichungen, Tourneen, Festivals"],
    "ku-preise": ["Preisverleihungen", "Oscars, Golden Globes, Grammys, Emmys, Filmfestivals, Nominierungen"],
    "ku-games": ["Games", "Veröffentlichungen, Verkaufszahlen, Konsolen, E-Sport"],
    "ku-promis": ["Prominente", "öffentliche Auftritte, Ankündigungen, TV-Shows, Königshäuser – kein Privatleben, keine Gesundheit"],
  };
  const MODE_NAME = { week: "Wochenrunde", month: "Monatsrunde", year: "Jahresrunde" };
  const WEEKDAYS = ["Sonntag", "Montag", "Dienstag", "Mittwoch", "Donnerstag", "Freitag", "Samstag"];
  const de = (day) => { const [y, m, d] = day.split("-"); return `${d}.${m}.${y}`; };

  // ---- JSON aus einer KI-Antwort holen --------------------------------------------------------
  function parseJson(text) {
    const t = String(text || "").replace(/```(?:json)?/gi, "");
    const starts = [t.indexOf("["), t.indexOf("{")].filter((i) => i >= 0);
    if (!starts.length) throw new Error("Kein JSON in der Antwort");
    const start = Math.min(...starts);
    const end = Math.max(t.lastIndexOf("]"), t.lastIndexOf("}"));
    const body = t.slice(start, end + 1);
    try { return JSON.parse(body); } catch { return JSON.parse(escapeInnerQuotes(body)); }
  }
  // Häufigster Fehler: Anführungszeichen mitten im Text („so"). Ein " beendet einen Text nur,
  // wenn danach , } ] oder : folgt; alle anderen werden maskiert.
  function escapeInnerQuotes(json) {
    let out = "", inString = false;
    for (let i = 0; i < json.length; i++) {
      const ch = json[i];
      if (!inString) { if (ch === '"') inString = true; out += ch; continue; }
      if (ch === "\\") { out += ch + (json[i + 1] || ""); i++; continue; }
      if (ch === "\n") { out += "\\n"; continue; }
      if (ch === '"') {
        const next = (/^\s*(.)/.exec(json.slice(i + 1)) || [])[1];
        if (next === undefined || ",}]:".includes(next)) { inString = false; out += ch; } else out += '\\"';
        continue;
      }
      out += ch;
    }
    return out;
  }
  async function askJson(ask, prompt, system) {
    let lastError;
    for (let attempt = 0; attempt < 2; attempt++) {
      const reminder = attempt ? "\n\nWichtig: Deine letzte Antwort war kein gültiges JSON. Antworte nur mit JSON und verwende innerhalb der Texte keine doppelten Anführungszeichen." : "";
      try { return parseJson(await ask(prompt + reminder, system)); } catch (e) { lastError = e; }
    }
    throw lastError;
  }

  const headlineLines = (headlines) =>
    headlines.map((h, i) => `[${i + 1}] ${h.date || "ohne Datum"} · ${h.src} · ${h.title}${h.note ? " — " + h.note : ""}`).join("\n") || "(keine Schlagzeilen verfügbar)";

  function roundLine(period) {
    const what = period.mode === "week" ? `KW ${period.num}` : period.mode === "month" ? `${String(period.num).padStart(2, "0")}/${period.year}` : String(period.num);
    return `${MODE_NAME[period.mode]} ${what}, ${de(period.start)} bis ${de(period.lastEventDay)}`;
  }
  const todayLine = (now) => `Heute ist ${WEEKDAYS[now.getDay()]}, der ${de(Core.ymd(now))}.`;
  const langName = (lang) => (lang === "en" ? "Englisch" : "Deutsch");

  // ---- 1. Erzeugen ----------------------------------------------------------------------------
  const GEN_SYSTEM =
    "Du bist die Ereignis-Redaktion des Tippspiels „Nostradamus“. Du formulierst Ja/Nein-Vorhersagen über kommende, " +
    "öffentlich nachprüfbare Ereignisse und schätzt deren Eintrittswahrscheinlichkeit nüchtern und kalibriert. " +
    "Du antwortest ausschließlich mit gültigem JSON, ohne Einleitung und ohne Markdown.";

  function genPrompt({ lang, period, sub, headlines, count, now }) {
    const [subName, hint] = SUB_HINT[sub];
    return `${todayLine(now)}
Runde: ${roundLine(period)}
Kategorie: ${CAT_NAME[Core.categoryOf(sub)]} › ${subName} (${hint})

Aktuelle Schlagzeilen (Nummer, Datum, Quelle, Titel):
${headlineLines(headlines)}

Aufgabe: Formuliere ${count} verschiedene Vorhersagen für diese Unterkategorie.

Regeln:
1. Jede Vorhersage ist eine Aussage, die am Ende eindeutig wahr oder falsch ist, zum Beispiel „X gewinnt am 03.01.2027 gegen Y“ oder „Z geschieht bis 31.01.2027“. Keine Fragen, keine Mehrfachauswahl, keine Schätzfragen ohne feste Schwelle.
2. Die Entscheidung fällt frühestens am ${de(period.firstEventDay)} und spätestens am ${de(period.lastEventDay)}. „deadline“ ist der Tag, an dem das Ergebnis spätestens feststeht. Nichts, was heute schon entschieden ist oder vor dem ${de(period.firstEventDay)} entschieden wird.
3. Das Ergebnis muss sich später durch Nachrichtenmeldungen belegen lassen; ohne Meldung wird die Vorhersage annulliert. Nenne konkrete Namen, Schwellenwerte und Termine. Vermeide Dehnbares wie „deutlich“, „erfolgreich“ oder „sorgt für Aufsehen“.
4. „probability“ ist die Wahrscheinlichkeit in Prozent (5 bis 95), dass die Aussage wahr wird. Schätze ehrlich und nutze Erfahrungswerte: Favoriten gewinnen nicht immer, Angekündigtes verzögert sich oft, und die meisten Überraschungen bleiben aus. Mische wahrscheinliche, offene und unwahrscheinliche Vorhersagen.
5. Tabu sind Todesfälle, Gewalt, Kriegshandlungen, Anschläge, Unglücke, Naturkatastrophen, Krankheiten einzelner Personen und Spekulationen über das Privatleben.
6. Stütze dich auf die Schlagzeilen und auf feste Termine, die du sicher kennst (Spielpläne, Wahlen, Sitzungen, Verleihungen, Veröffentlichungen). Erfinde keine Termine und keine Fakten. Findest du zu wenig Belastbares, liefere lieber weniger Vorhersagen.
7. Jede Vorhersage ist ohne die Schlagzeile verständlich. Keine zwei Vorhersagen zum selben Ereignis.
8. Schreibe „statement“, „rationale“ und „criterion“ auf ${langName(lang)}. „search“ sind immer zwei bis vier deutsche Suchwörter, mit denen sich später eine Meldung zum Ergebnis finden lässt.

Antworte mit einem JSON-Array. Jedes Element:
{"statement": "…", "deadline": "JJJJ-MM-TT", "probability": 35, "rationale": "ein bis zwei Sätze, warum diese Wahrscheinlichkeit", "criterion": "woran man das Ergebnis erkennt", "search": "Suchwörter", "source": 3}
„source“ ist die Nummer der Schlagzeile, auf die du dich stützt, oder null. Verwende innerhalb der Texte keine doppelten Anführungszeichen.`;
  }

  // ---- 2. Selbstprüfung -------------------------------------------------------------------------
  const CHECK_SYSTEM =
    "Du bist die strenge Schlussredaktion des Tippspiels „Nostradamus“. Du prüfst Vorhersagen, bevor sie ungesehen " +
    "veröffentlicht werden, und lässt im Zweifel durchfallen. Du antwortest ausschließlich mit gültigem JSON.";

  function checkPrompt({ period, sub, headlines, events, now }) {
    const [subName] = SUB_HINT[sub];
    const list = events
      .map((e, i) => `${i + 1}. „${e.statement}“ | Stichtag ${de(e.deadline)} | Wahrscheinlichkeit ${e.prob} % | Prüfkriterium: ${e.criterion || "–"}`)
      .join("\n");
    return `${todayLine(now)}
Runde: ${roundLine(period)}
Kategorie: ${CAT_NAME[Core.categoryOf(sub)]} › ${subName}

Schlagzeilen zum Abgleich:
${headlineLines(headlines.slice(0, 30))}

Zu prüfende Vorhersagen:
${list}

Prüfe jede Vorhersage. Sie besteht nur, wenn alles zutrifft:
a) Eindeutig: Am Ende ist sie klar wahr oder klar falsch; Namen, Schwellen und Termin sind konkret.
b) Zeitfenster: Die Entscheidung fällt zwischen ${de(period.firstEventDay)} und ${de(period.lastEventDay)}; sie ist heute noch offen.
c) Belegbar: Über das Ergebnis werden Nachrichten berichten.
d) Kein Tabu: keine Todesfälle, Gewalt, Kriegshandlungen, Anschläge, Unglücke, Naturkatastrophen, Krankheiten einzelner Personen, kein Privatleben.
e) Stimmig: keine erfundenen Termine oder Fakten, kein Widerspruch zu den Schlagzeilen, passt zur Unterkategorie.
f) Keine Dopplung mit einer früheren Vorhersage der Liste.

Prüfe außerdem die Wahrscheinlichkeit. Ist sie plausibel, übernimm sie; liegt sie klar daneben, korrigiere sie (5 bis 95).

Antworte mit einem JSON-Array, ein Element je Vorhersage, in derselben Reihenfolge:
{"nr": 1, "ok": true, "probability": 35, "reason": "nur bei ok=false: höchstens 8 Wörter"}`;
  }

  const norm = (s) => s.toLowerCase().replace(/[^a-z0-9äöüß ]/g, "").replace(/\s+/g, " ").slice(0, 60);

  // Erzeugt die Pool-Ereignisse einer Unterkategorie: erzeugen (mit Reserve) → Regelprüfung → KI-Selbstprüfung
  async function generateSub({ ask, lang, period, sub, headlines, count, now }) {
    const stats = { asked: count + 2, drafted: 0, ruleRejected: [], checkRejected: [] };
    const raw = await askJson(ask, genPrompt({ lang, period, sub, headlines, count: count + 2, now }), GEN_SYSTEM);
    const drafts = [];
    const seen = new Set();
    for (const r of Array.isArray(raw) ? raw : []) {
      stats.drafted++;
      const v = Core.validateEvent(r, period);
      if (!v.ok) { stats.ruleRejected.push({ statement: r && r.statement, reason: v.reason }); continue; }
      const key = norm(v.event.statement);
      if (seen.has(key)) { stats.ruleRejected.push({ statement: v.event.statement, reason: "Dopplung" }); continue; }
      seen.add(key);
      const h = v.event.source ? headlines[v.event.source - 1] : null;
      drafts.push({ ...v.event, sourceTitle: h ? h.title : "", sourceUrl: h ? h.url : "", sourceName: h ? h.src : "" });
    }
    if (!drafts.length) return { events: [], stats };

    let verdicts = [];
    try {
      const res = await askJson(ask, checkPrompt({ period, sub, headlines, events: drafts, now }), CHECK_SYSTEM);
      verdicts = Array.isArray(res) ? res : [];
    } catch (e) {
      stats.checkFailed = String(e.message || e); // ohne Prüfurteil wird nichts veröffentlicht
      return { events: [], stats };
    }
    const events = [];
    drafts.forEach((d, i) => {
      const v = verdicts.find((x) => Number(x.nr) === i + 1);
      if (!v || v.ok !== true) { stats.checkRejected.push({ statement: d.statement, reason: v ? String(v.reason || "") : "kein Urteil" }); return; }
      if (events.length >= count) return;
      const prob = Number.isFinite(Number(v.probability)) ? Core.clampProb(v.probability) : d.prob;
      const { source, ...rest } = d;
      events.push({
        ...rest, prob, sub, cat: Core.categoryOf(sub), mode: period.mode, roundId: period.id, lang,
        id: `${period.id}|${lang}|${sub}|${events.length + 1}`,
      });
    });
    return { events, stats };
  }

  // ---- 3. Auflösung: nur anhand vorgelegter Meldungen --------------------------------------------
  const RESOLVE_SYSTEM =
    "Du bist die Schiedsstelle des Tippspiels „Nostradamus“. Du entscheidest ausschließlich anhand der vorgelegten " +
    "Meldungen, ob eine Vorhersage eingetreten ist. Dein eigenes Wissen zählt nicht als Beleg. Reicht keine Meldung " +
    "aus, sagst du das. Du antwortest ausschließlich mit gültigem JSON.";

  function resolvePrompt({ event, evidence, now, lang }) {
    return `${todayLine(now)}

Vorhersage: „${event.statement}“
Stichtag: ${de(event.deadline)}
Prüfkriterium: ${event.criterion || "–"}

Meldungen (Nummer, Datum, Quelle, Titel):
${headlineLines(evidence)}

Entscheide:
- "yes": Eine Meldung belegt, dass die Vorhersage eingetreten ist.
- "no": Eine Meldung belegt den entscheidenden Ausgang, und danach ist die Vorhersage nicht eingetreten (zum Beispiel ein anderes Spielergebnis, eine andere Entscheidung, ein anderer Messwert).
- "unknown": Keine Meldung belegt das Ergebnis ausreichend. Das bloße Fehlen einer Meldung ist kein Beleg.

Antworte mit JSON: {"outcome": "yes" | "no" | "unknown", "evidence": Nummer der belegenden Meldung oder null, "explanation": "ein Satz auf ${langName(lang || event.lang)}"}`;
  }

  // Aus vielen Meldungen die auswählen, die zur Vorhersage passen könnten
  const STOP = new Set("der die das den dem des ein eine einen einem einer und oder bis zum zur vom von mit für auf aus bei nach über unter wird werden ist sind hat haben nicht mehr als the and for with until will than that this from into over under have has not more".split(" "));
  function keywords(event) {
    const words = `${event.search || ""} ${event.statement}`.toLowerCase().match(/[a-zäöüß0-9]{3,}/g) || [];
    return [...new Set(words.filter((w) => !STOP.has(w) && !/^\d{1,2}$/.test(w)))];
  }
  function pickEvidence(event, items, limit = 30) {
    const kw = keywords(event);
    const scored = [];
    for (const it of items) {
      const text = `${it.title} ${it.note || ""}`.toLowerCase();
      const score = kw.reduce((n, w) => n + (text.includes(w) ? 1 : 0), 0);
      if (score >= 2 || (score >= 1 && it.viaSearch)) scored.push({ it, score });
    }
    scored.sort((a, b) => b.score - a.score || (b.it.date || "").localeCompare(a.it.date || ""));
    return scored.slice(0, limit).map((s) => s.it);
  }

  // Meldungen zusammentragen, die das Ergebnis belegen könnten: gezielte Suche, aktuelle Schlagzeilen
  // des Themas, Wikipedia-Tageschronik rund um den Stichtag und früher gesehene Schlagzeilen
  async function gatherEvidence({ event, period, feeds, archive, now }) {
    const words = (event.search || "").split(/\s+/).filter(Boolean);
    const queries = [...new Set([words.join(" "), words.slice(0, 2).join(" "), words[0] || ""].filter(Boolean))];
    let found = [];
    for (const q of queries) {
      found = found.concat((await feeds.search(q)).map((x) => ({ ...x, viaSearch: true })));
      if (found.length >= 5) break;
    }
    const current = await feeds.forSub(event.sub, now, 60);
    const d = Core.parseYmd(event.deadline);
    const wiki = (await Promise.all([-1, 0, 1].map((k) => feeds.wikiDay(Core.addDays(d, k))))).flat();
    const old = (archive || []).filter((a) => a.sub === event.sub).map((a) => ({ title: a.t, url: a.u, date: a.d, src: a.s, note: "" }));
    // nur Meldungen aus der Zeit, in der die Entscheidung fallen konnte
    const minDay = Core.ymd(Core.addDays(Core.parseYmd(period.firstEventDay), -1));
    const all = feeds.dedupe([...found, ...current, ...wiki, ...old]).filter((x) => !x.date || x.date >= minDay);
    return pickEvidence(event, all, 30);
  }

  async function resolveEvent({ ask, event, evidence, now, lang }) {
    if (!evidence.length) return { outcome: "unknown", evidence: null, explanation: "" };
    const res = await askJson(ask, resolvePrompt({ event, evidence, now, lang }), RESOLVE_SYSTEM);
    const item = Number.isInteger(res.evidence) ? evidence[res.evidence - 1] : null;
    // Ja oder Nein gilt nur mit einer vorgelegten Meldung als Beleg
    const outcome = (res.outcome === "yes" || res.outcome === "no") && item ? res.outcome : "unknown";
    return { outcome, evidence: outcome === "unknown" ? null : item, explanation: String(res.explanation || "").slice(0, 300) };
  }

  return { CAT_NAME, SUB_HINT, parseJson, escapeInnerQuotes, genPrompt, checkPrompt, resolvePrompt, generateSub, pickEvidence, gatherEvidence, resolveEvent, keywords };
});
