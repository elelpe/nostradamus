// Prüft den KI-Lauf mit einer gespielten KI und der Testdatenbank: Zeitplan, Erzeugung, Übersetzung, Auswertung.
const test = require("node:test");
const assert = require("node:assert/strict");
const Core = require("../js/core.js");
const P = require("../oracle/pipeline.js");
const { read } = require("../oracle/claude.js");
const { createDb, code } = require("./testdb");

const day = (s) => Core.parseYmd(s);
const ids = (now) => P.targets(day(now)).map((p) => p.id);

test("Zeitplan: Pool für die laufende Runde im Tippfenster und für die nächste kurz vor Beginn", () => {
  assert.deepEqual(ids("2026-12-28"), ["week:2026-W53", "month:2027-01", "year:2027"]); // Montag: Woche offen, Januar und Jahr 2027 nahen
  assert.deepEqual(ids("2026-12-30"), ["month:2027-01", "year:2027"]); // Tippfenster der Woche zu
  assert.deepEqual(ids("2027-01-02"), ["week:2027-W01", "month:2027-01", "year:2027"]); // Samstag: nächste Woche naht
  assert.deepEqual(ids("2027-01-15"), []);
  assert.deepEqual(ids("2027-06-17"), []);
});

test("Antwort lesen: Text nach der letzten Suche, alle Suchtreffer als Quellen, Suchfehler werden übergangen", () => {
  const r = read([
    { type: "text", text: "Ich suche [kurz]." },
    { type: "server_tool_use", name: "web_search" },
    { type: "web_search_tool_result", content: [{ type: "web_search_result", url: "https://a.example/1", title: "A", page_age: "1. Januar 2027" }] },
    { type: "web_search_tool_result", content: { type: "web_search_tool_result_error", error_code: "unavailable" } },
    { type: "text", text: "[{\"nr\"" }, { type: "text", text: ": 1}]" },
  ]);
  assert.equal(r.text, '[{"nr": 1}]');
  assert.deepEqual(r.sources, [{ url: "https://a.example/1", title: "A", age: "1. Januar 2027" }]);
});

test("Quelle zählt nur, wenn die Suche sie geliefert hat", () => {
  const sources = [{ url: "https://News.example/Artikel/?x=1", title: "T" }];
  assert.ok(P.matchSource("https://news.example/artikel", sources));
  assert.equal(P.matchSource("https://erfunden.example/artikel", sources), null);
  assert.equal(P.matchSource("", sources), null);
});

// Gespielte KI: antwortet je nach Aufgabe; merkt sich, was gefragt wurde
function fakeAi(period, { resolve } = {}) {
  const calls = [];
  const SRC = { url: "https://news.example/meldung", title: "Meldung", age: "" };
  const ask = async (req) => {
    calls.push(req);
    if (req.system.includes("Ereignis-Redaktion")) {
      const drafts = [1, 2, 3, 4, 5, 6, 7].map((n) => ({
        statement: `Der Verein ${n} gewinnt sein Spiel am Stichtag gegen den Gegner ${n}`, earliest: period.firstEventDay, deadline: period.lastEventDay, probability: n * 13,
        rationale: "Formstark.", criterion: "Endergebnis.", source_url: n === 1 ? SRC.url : n === 2 ? "https://erfunden.example/x" : "" }));
      drafts[5].statement = "Ein Spieler stirbt bis zum Stichtag auf dem Platz"; // Tabu
      drafts[6].deadline = "2020-01-01"; // außerhalb der Runde
      return { text: "Hier sind sie:\n" + JSON.stringify(drafts), sources: [SRC] };
    }
    if (req.system.includes("Schlussredaktion")) {
      return { text: JSON.stringify([{ nr: 1, ok: true, probability: 20 }, { nr: 2, ok: true }, { nr: 3, ok: false, reason: "unklar" }, { nr: 4, ok: true, probability: 99 }, { nr: 5, ok: true }]), sources: [] };
    }
    if (req.system.includes("übersetzt")) {
      const list = JSON.parse(req.prompt.slice(req.prompt.indexOf("[{")));
      return { text: JSON.stringify(list.map((x) => ({ nr: x.nr, statement: "EN " + x.statement, rationale: "EN r", criterion: "EN c" }))), sources: [] };
    }
    if (req.system.includes("Schiedsstelle")) return resolve(req, SRC);
    throw new Error("unerwartete Aufgabe");
  };
  return { ask, calls };
}

// Speicher wie oracle/store.js, aber auf der Testdatenbank
function dbStore(w) {
  const cols = ["id", "key", "round_id", "lang", "sub", "statement", "deadline", "prob", "rationale", "criterion", "source_title", "source_url"];
  return {
    upsertRound: (r) => w.admin("insert into rounds (id, mode, starts, ends, tip_close) values ($1,$2,$3,$4,$5::timestamptz) on conflict (id) do nothing", [r.id, r.mode, r.starts, r.ends, r.tip_close]),
    roundEvents: async (id) => (await w.admin("select id, key, lang, sub, statement, to_char(deadline, 'YYYY-MM-DD') deadline, prob, rationale, criterion, source_title, source_url, round_id from events where round_id = $1", [id])).rows,
    insertEvents: async (rows) => { for (const e of rows) await w.admin(`insert into events (${cols.join(",")}) values (${cols.map((_, i) => "$" + (i + 1)).join(",")}) on conflict do nothing`, cols.map((c) => e[c])); },
    roundDraws: async (id) => (await w.admin("select event_ids from draws where round_id = $1", [id])).rows.flatMap((d) => d.event_ids),
    deleteEvents: async (keys) => { await w.admin("delete from events where key = any ($1)", [keys]); },
    hasGroupLang: async (lang) => (await w.admin("select 1 from groups where lang = $1 limit 1", [lang])).rows.length > 0,
    tries: async (id) => (await w.admin("select sub, to_char(day, 'YYYY-MM-DD') as day from gen_tries where round_id = $1", [id])).rows,
    addTry: async (id, sub, d) => { await w.admin("insert into gen_tries (round_id, sub, day) values ($1,$2,$3::date) on conflict do nothing", [id, sub, d]); },
    dueEvents: async (today) => (await w.admin("select id, key, round_id, sub, statement, to_char(deadline, 'YYYY-MM-DD') deadline, criterion from nd_due_events($1::date)", [today])).rows,
    async setOutcome(key, fields, whys) {
      for (const lang of ["de", "en"]) {
        const f = whys ? { ...fields, outcome_why: whys[lang] || "" } : fields;
        const k = Object.keys(f);
        await w.admin(`update events set ${k.map((c, i) => `${c} = $${i + 3}`).join(", ")} where key = $1 and lang = $2`, [key, lang, ...k.map((c) => f[c])]);
      }
    },
  };
}

test("Erzeugung: Regeln und Selbstprüfung sieben aus, Quoten werden begrenzt, erfundene Quellen entfallen, Englisch entsteht als Übersetzung", async () => {
  const w = await createDb();
  const now = day("2026-12-28");
  const period = Core.period("week", now);
  const ai = fakeAi(period);
  const log = [];
  await P.generateRound({ ask: ai.ask, store: dbStore(w), period, now, log: (m) => log.push(m), subs: ["sp-fussball"] });

  const rows = (await w.admin("select * from events order by id")).rows;
  const german = rows.filter((e) => e.lang === "de"), english = rows.filter((e) => e.lang === "en");
  assert.equal(german.length, 3); // 7 Entwürfe − Tabu − falscher Stichtag − von der Prüfung abgelehnt − fast sicher (99 %)
  assert.deepEqual(german.map((e) => e.prob), [20, 26, 65]);
  assert.equal(german[0].source_url, "https://news.example/meldung");
  assert.equal(german[1].source_url, "");
  assert.equal(english.length, 3);
  assert.deepEqual(english.map((e) => e.key), german.map((e) => e.key));
  assert.ok(english[0].statement.startsWith("EN "));
  assert.equal(english[0].prob, german[0].prob);
  const round = (await w.admin("select to_char(tip_close at time zone 'Europe/Berlin', 'YYYY-MM-DD HH24:MI') t from rounds")).rows[0];
  assert.equal(round.t, "2026-12-30 00:00"); // Tippfenster endet nach deutscher Zeit
  assert.equal(ai.calls.filter((c) => c.searches > 0).length, 1); // nur der Entwurf sucht im Netz

  const before = ai.calls.length;
  await P.generateRound({ ask: ai.ask, store: dbStore(w), period, now, log: () => {}, subs: ["sp-fussball"] });
  assert.equal(ai.calls.length, before); // zweiter Lauf: nichts doppelt, keine Kosten
});

test("Auswertung: nur gezogene Ereignisse, Ja/Nein nur mit Suchtreffer, sonst später annulliert", async () => {
  const w = await createDb();
  await w.rpc("nd_register", { p_name: "Anna", p_code: code(0) });
  const g = await w.rpc("nd_create_group", { p_code: code(0), p_name: "G", p_lang: "en", p_subs: ["pol-de"], p_counts: { week: 3 }, p_bots: false });
  await w.seedRound("week:2026-W50", "week", 24, { subs: ["pol-de"], perSub: 5 });
  const drawn = (await w.rpc("nd_group_state", { p_code: code(0), p_group: g.id })).rounds[0].events.map((e) => e.id); // englische Fassungen
  await w.admin("update events set deadline = '2026-12-10'");
  await w.admin("update events set statement = 'TREFFER ' || statement where key = (select key from events where id = $1)", [drawn[0]]);
  await w.admin("update events set statement = 'ERFUNDEN ' || statement where key = (select key from events where id = $1)", [drawn[1]]);
  await w.admin("update rounds set tip_close = now() - interval '1 day'");

  const resolve = (req, SRC) => {
    const v = (req.prompt.match(/^\d+\. „.*$/gm) || []).map((line, i) =>
      line.includes("TREFFER") ? { nr: i + 1, outcome: "yes", source_url: SRC.url, why_de: "Belegt.", why_en: "Proven." }
      : line.includes("ERFUNDEN") ? { nr: i + 1, outcome: "no", source_url: "https://erfunden.example/y", why_de: "x", why_en: "x" }
      : { nr: i + 1, outcome: "unknown", source_url: "", why_de: "", why_en: "" });
    return { text: JSON.stringify(v), sources: [SRC] };
  };
  const ai = fakeAi(null, { resolve });
  const store = dbStore(w);

  const n1 = await P.resolveDue({ ask: ai.ask, store, now: day("2026-12-11"), log: () => {} });
  assert.equal(n1, 3); // nur die drei gezogenen, nicht alle fünf im Pool
  let rows = (await w.admin("select id, lang, outcome, outcome_why, outcome_url from events where outcome is not null order by id")).rows;
  assert.equal(rows.length, 2); // ein Ereignis, beide Sprachfassungen
  assert.deepEqual(rows.map((r) => r.outcome_why), ["Belegt.", "Proven."]);
  assert.ok(drawn.includes(rows.find((r) => r.lang === "en").id));

  assert.equal(await P.resolveDue({ ask: ai.ask, store, now: day("2026-12-11"), log: () => {} }), 0); // am selben Tag nicht noch einmal
  await P.resolveDue({ ask: ai.ask, store, now: day("2026-12-12"), log: () => {} }); // weiter kein Beleg, Frist läuft noch
  assert.equal((await w.admin("select count(*)::int n from events where outcome = 'void'")).rows[0].n, 0);
  await P.resolveDue({ ask: ai.ask, store, now: day("2026-12-14"), log: () => {} }); // Frist vorbei
  rows = (await w.admin("select outcome, count(*)::int n from events where outcome is not null group by outcome order by outcome")).rows;
  assert.deepEqual(rows, [{ outcome: "void", n: 4 }, { outcome: "yes", n: 2 }]);
});

test("Auswertung: fällt die KI aus oder antwortet lückenhaft, wird nichts annulliert und der Fehler gezählt", async () => {
  const w = await createDb();
  await w.rpc("nd_register", { p_name: "Anna", p_code: code(0) });
  await w.rpc("nd_create_group", { p_code: code(0), p_name: "G", p_lang: "de", p_subs: ["pol-de"], p_counts: { week: 3 }, p_bots: false });
  await w.seedRound("week:2026-W50", "week", 24, { subs: ["pol-de"], perSub: 5 });
  await w.rpc("nd_group_state", { p_code: code(0), p_group: (await w.admin("select id from groups")).rows[0].id }); // zieht
  await w.admin("update events set deadline = '2026-12-01'"); // Frist längst vorbei
  await w.admin("update rounds set tip_close = now() - interval '1 day'");
  const store = dbStore(w), now = day("2026-12-20"), log = [];
  const touched = async () => (await w.admin("select count(*)::int n from events where outcome is not null or last_try is not null")).rows[0].n;

  // 1. Die KI ist nicht erreichbar (zum Beispiel Guthaben aufgebraucht)
  let stats = {};
  await P.resolveDue({ ask: async () => { throw new Error("400 credit balance too low"); }, store, now, log: (m) => log.push(m), stats });
  assert.equal(stats.failed, 3);
  assert.equal(await touched(), 0); // nichts annulliert, am selben Tag erneut versuchbar
  assert.ok(log.some((m) => m.includes("FEHLER")));

  // 2. Die Antwort ist lückenhaft: null, nur ein Ereignis mit Urteil
  stats = {};
  await P.resolveDue({ ask: async () => ({ text: JSON.stringify([null, { nr: 2, outcome: "unknown" }]), sources: [] }), store, now, log: () => {}, stats });
  assert.equal(stats.failed, 2);
  assert.deepEqual((await w.admin("select outcome, count(*)::int n from events where outcome is not null group by outcome")).rows, [{ outcome: "void", n: 2 }]); // nur das beantwortete, beide Sprachen

  // 3. Die Datenbank fällt beim Speichern aus: der Lauf bricht nicht ab, die übrigen bleiben fällig
  stats = {};
  const broken = { ...store, setOutcome: async () => { throw new Error("503"); } };
  const all = async (req) => ({ text: JSON.stringify((req.prompt.match(/^\d+\. „/gm) || []).map((_, i) => ({ nr: i + 1, outcome: "unknown" }))), sources: [] });
  await P.resolveDue({ ask: all, store: broken, now, log: () => {}, stats });
  assert.equal(stats.failed, 2);
  assert.equal((await w.admin("select count(*)::int n from events where outcome = 'void'")).rows[0].n, 2);

  // run() meldet die Fehlerzahl weiter
  assert.equal(await P.run({ ask: async () => { throw new Error("aus"); }, store, now, log: () => {}, only: "resolve" }), 2);
});

test("Doppelungen: dasselbe Ereignis in anderen Worten wird erkannt, verschiedene Ereignisse nicht", () => {
  assert.ok(P.similar("Die Academy gibt die Oscar-Nominierungen für die 99. Verleihung am 21.01.2027 bekannt.", "Die Academy gibt die Nominierungen für die 99. Oscars am 21.01.2027 bekannt."));
  assert.ok(!P.similar("Bayern München gewinnt am 09.01.2027 gegen Borussia Dortmund.", "RB Leipzig gewinnt am 09.01.2027 gegen den VfB Stuttgart."));
  assert.ok(!P.similar("Der DAX schließt am 30.12.2026 über 27.001,67 Punkten.", "Der DAX schließt am 30.12.2026 im Xetra-Handel über dem Schlussstand vom 23.12.2026 von 26.305,62 Punkten."));
});

test("Zwei Themen liefern dasselbe: Es kommt nur einmal in den Pool", async () => {
  const w = await createDb();
  const now = day("2026-12-28");
  const period = Core.period("week", now);
  const ai = fakeAi(period); // antwortet für jedes Thema mit denselben Aussagen
  await P.generateRound({ ask: ai.ask, store: dbStore(w), period, now, log: () => {}, subs: ["ku-film", "ku-preise"] });
  const rows = (await w.admin("select lang, count(*)::int n from events group by lang order by lang")).rows;
  assert.deepEqual(rows, [{ lang: "de", n: 3 }, { lang: "en", n: 3 }]); // die vierte Aussage wäre fast sicher (99 %) und entfällt
});

test("Aufräumen: Doppelungen zwischen Themen verschwinden aus dem Pool, Gezogenes bleibt", async () => {
  const w = await createDb();
  const now = day("2026-12-28");
  const period = Core.period("week", now);
  await w.seedRound(period.id, "week", 24, { subs: ["pol-de", "te-ki"], perSub: 5 }); // Testaussagen beider Themen gleichen sich
  await w.rpc("nd_register", { p_name: "Anna", p_code: code(0) });
  const g = await w.rpc("nd_create_group", { p_code: code(0), p_name: "G", p_lang: "de", p_subs: ["te-ki"], p_counts: { week: 2 }, p_bots: false });
  const drawn = (await w.rpc("nd_group_state", { p_code: code(0), p_group: g.id })).rounds[0].events.map((e) => e.id);
  assert.equal(drawn.length, 2);

  const ai = fakeAi(period);
  await P.generateRound({ ask: ai.ask, store: dbStore(w), period, now, log: () => {}, subs: [] });
  const left = (await w.admin("select id, lang, sub from events order by id")).rows;
  assert.equal(left.filter((e) => e.sub === "pol-de").length, 8); // zuerst da, bleibt in beiden Sprachen; nur die Aussage mit 90 % fällt weg
  assert.deepEqual(left.filter((e) => e.sub === "te-ki" && e.lang === "de").map((e) => e.id).sort(), drawn.slice().sort()); // nur Gezogenes bleibt
  assert.equal(left.filter((e) => e.sub === "te-ki" && e.lang === "en").length, 2);
  assert.equal(ai.calls.length, 0);
});

test("Jahresrunde: höchstens zwei frühe Stichtage je Thema, Nummern schließen an Vorhandenes an", async () => {
  const period = Core.period("year", day("2027-01-02"));
  const names = ["Alpha", "Bravo", "Charlie", "Delta", "Echo", "Foxtrott", "Golf"];
  const ask = async (req) => {
    if (req.system.includes("Ereignis-Redaktion")) {
      assert.match(req.prompt, /Jahresrunde: Verteile die Stichtage/);
      assert.match(req.prompt, /Schon vergeben und anders/);
      return { text: JSON.stringify(names.map((n, i) => ({ statement: `Die Mannschaft ${n} wird in dieser Saison Meister ihrer Liga`, earliest: "2027-01-15", deadline: i < 4 ? "2027-01-20" : "2027-09-01", probability: 30, rationale: "r", criterion: "c", source_url: "" }))), sources: [] };
    }
    return { text: JSON.stringify([1, 2, 3, 4, 5].map((nr) => ({ nr, ok: true }))), sources: [] };
  };
  const { events, stats } = await P.generateSub({ ask, period, sub: "sp-fussball", count: 10, now: day("2027-01-02"), avoid: ["Schon vergeben und anders formuliert bis zum Jahresende"], startNo: 7 });
  assert.equal(events.filter((e) => e.deadline === "2027-01-20").length, 2);
  assert.equal(events.filter((e) => e.deadline === "2027-09-01").length, 3);
  assert.equal(stats.ruleRejected, 2);
  assert.deepEqual(events.map((e) => e.id.split("|").pop()), ["8", "9", "10", "11", "12"]);
});

test("Bloße Termine sind keine Weissagung: stattfinden, beginnen, enden, bekannt geben am festen Tag", () => {
  for (const s of [
    "Die CES 2027 endet am 09.01.2027 in Las Vegas wie im offiziellen Programm vorgesehen.",
    "Die 84. Golden Globe Awards finden am 10.01.2027 in Beverly Hills statt.",
    "Das Hauptfeld der Australian Open 2027 beginnt am 17.01.2027.",
    "Die Academy gibt die Oscar-Nominierungen für die 99. Verleihung am 21.01.2027 bekannt.",
    "Apple eröffnet die WWDC 2027 mit der Keynote am Montag, 07.06.2027.",
    "Die Band Prong spielt am 08.06.2027 im Wizemann in Stuttgart.",
    "Die 99. Oscars finden am 14.03.2027 wie geplant in Hollywood statt.",
  ]) assert.equal(P.calendarOnly(s), true, s);
  for (const s of [
    "Die EZB erhöht den Einlagesatz bei ihrer Sitzung am 04.02.2027 gegenüber dem bisherigen Stand.",
    "Die CDU wird bei der Landtagswahl in Schleswig-Holstein am 18.04.2027 stärkste Partei vor AfD, SPD und Grünen.",
    "Die Blue-Origin-Mission Blue Moon Pathfinder Mission 1 startet bis einschließlich 31.03.2027 mit einer New Glenn von Cape Canaveral.",
    "Der 21. Parteitag der KP Chinas wird bis 31.12.2027 eröffnet.",
    "Light No Fire von Hello Games erscheint bis zum 31.12.2027.",
    "Die Carolina Hurricanes gewinnen den Stanley Cup 2027.",
  ]) assert.equal(P.calendarOnly(s), false, s);
});

// ---- Sparsamkeit ----------------------------------------------------------------------------------
const emptyAi = () => { const calls = []; return { calls, ask: async (req) => { calls.push(req); return { text: "[]", sources: [{ url: "https://news.example/a", title: "A", age: "" }] }; } }; };

test("Dünnes Thema: höchstens zwei Versuchstage, nie zweimal am selben Tag", async () => {
  const w = await createDb();
  const period = Core.period("week", day("2026-12-28"));
  const ai = emptyAi(), store = dbStore(w), log = () => {};
  await P.generateRound({ ask: ai.ask, store, period, now: day("2026-12-28"), log, subs: ["sp-motor"] });
  await P.generateRound({ ask: ai.ask, store, period, now: day("2026-12-28"), log, subs: ["sp-motor"] });
  assert.equal(ai.calls.length, 1); // selber Tag: kein zweiter Aufruf
  await P.generateRound({ ask: ai.ask, store, period, now: day("2026-12-29"), log, subs: ["sp-motor"] });
  await P.generateRound({ ask: ai.ask, store, period, now: day("2026-12-30"), log, subs: ["sp-motor"] });
  assert.equal(ai.calls.length, 2); // dritter Tag: nichts mehr
  assert.deepEqual((await store.tries(period.id)).map((t) => t.day).sort(), ["2026-12-28", "2026-12-29"]);
});

test("Fällt die KI aus, wird kein Versuch verbraucht und der Fehler gezählt", async () => {
  const w = await createDb();
  const now = day("2026-12-28"), period = Core.period("week", now), store = dbStore(w);
  const failed = await P.generateRound({ ask: async () => { throw new Error("credit balance is too low"); }, store, period, now, log: () => {}, subs: ["sp-motor"] });
  assert.equal(failed, 1);
  assert.equal((await store.tries(period.id)).length, 0);
});

test("Ohne Versuchszähler läuft die Erzeugung weiter", async () => {
  const w = await createDb();
  const now = day("2026-12-28"), period = Core.period("week", now), store = dbStore(w), lines = [];
  const s = { ...store, tries: async () => { throw new Error("relation gen_tries does not exist"); } };
  await P.generateRound({ ask: fakeAi(period).ask, store: s, period, now, log: (m) => lines.push(m), subs: ["sp-fussball"] });
  assert.ok(lines.some((l) => /Versuchszähler nicht verfügbar/.test(l)), lines.join("\n"));
  assert.ok((await store.roundEvents(period.id)).length > 0);
});

test("Erzeugung erlaubt zwei Suchen je Thema; Schlussprüfung und Übersetzung laufen sparsam", async () => {
  const w = await createDb();
  const now = day("2026-12-28"), period = Core.period("week", now), ai = fakeAi(period);
  await w.rpc("nd_register", { p_name: "Anna", p_code: code(0) });
  await w.rpc("nd_create_group", { p_code: code(0), p_name: "E", p_lang: "en", p_subs: ["sp-fussball"], p_counts: { week: 5 }, p_bots: false });
  await P.run({ ask: ai.ask, store: dbStore(w), now, log: () => {}, only: "generate", subs: ["sp-fussball"], periods: [period] });
  assert.deepEqual(ai.calls.map((c) => [c.phase, c.searches || 0, c.effort]), [["entwurf", 2, undefined], ["pruefung", 0, "low"], ["uebersetzung", 0, "low"]]);
  assert.ok(ai.calls[0].prompt.includes("höchstens 25 Wörter"));
});

test("Schlussprüfung ohne gültiges JSON: zweiter Versuch, sonst nichts im Pool", async () => {
  const now = day("2026-12-28"), period = Core.period("week", now), base = fakeAi(period), calls = [];
  const ask = async (req) => { calls.push(req); return req.system.includes("Schlussredaktion") ? { text: "leider kein json", sources: [] } : base.ask(req); };
  await assert.rejects(P.generateSub({ ask, period, sub: "sp-fussball", count: 5, now }), /kein JSON/);
  assert.equal(calls.filter((c) => c.phase === "pruefung").length, 2);
});

// Zwei Runden mit je einem gezogenen, fälligen Ereignis desselben Themas
async function twoRoundsDue(perSub = 1) {
  const w = await createDb();
  await w.rpc("nd_register", { p_name: "Anna", p_code: code(0) });
  const g = await w.rpc("nd_create_group", { p_code: code(0), p_name: "G", p_lang: "de", p_subs: ["pol-de"], p_counts: { week: 10, month: 10 }, p_bots: false });
  await w.seedRound("week:2026-W50", "week", 24, { subs: ["pol-de"], perSub });
  await w.seedRound("month:2026-12", "month", 24, { subs: ["pol-de"], perSub });
  await w.rpc("nd_group_state", { p_code: code(0), p_group: g.id });
  await w.admin("update events set deadline = '2026-12-10'");
  await w.admin("update rounds set tip_close = now() - interval '1 day'");
  return w;
}

test("Auswertung: Wochen- und Monatsrunde desselben Themas in einem Aufruf, Urteile landen richtig", async () => {
  const w = await twoRoundsDue();
  // Reihenfolge im Päckchen: month:… vor week:… (nach Runde, dann Kennung). Die KI antwortet nur zu Nummer 2.
  const resolve = (req, SRC) => ({ text: JSON.stringify([{ nr: 2, outcome: "yes", source_url: SRC.url, why_de: "Belegt.", why_en: "Proven." }]), sources: [SRC] });
  const ai = fakeAi(null, { resolve }), stats = {};
  await P.resolveDue({ ask: ai.ask, store: dbStore(w), now: day("2026-12-11"), log: () => {}, stats });
  assert.equal(ai.calls.length, 1);
  assert.equal(ai.calls[0].searches, 3); // 2 Ereignisse + 1
  const out = Object.fromEntries((await w.admin("select round_id, outcome from events where lang = 'de'")).rows.map((r) => [r.round_id, r.outcome]));
  assert.deepEqual(out, { "month:2026-12": null, "week:2026-W50": "yes" });
  assert.equal(stats.failed, 1); // das ausgelassene bleibt offen und zählt als Fehler
});

test("Neun fällige Ereignisse eines Themas ergeben zwei Aufrufe mit höchstens vier Suchen", async () => {
  const w = await twoRoundsDue(5); // 5 + 5 im Pool, Gruppe zieht je Runde alle fünf
  await w.admin("delete from events where id like 'week:%|5'");
  const resolve = (req) => ({ text: JSON.stringify((req.prompt.match(/^\d+\. „.*$/gm) || []).map((_, i) => ({ nr: i + 1, outcome: "unknown" }))), sources: [] });
  const ai = fakeAi(null, { resolve });
  assert.equal(await P.resolveDue({ ask: ai.ask, store: dbStore(w), now: day("2026-12-11"), log: () => {} }), 9);
  assert.deepEqual(ai.calls.map((c) => c.searches).sort(), [2, 4]); // 8 Ereignisse → 4 Suchen, 1 Ereignis → 2
});

test("Ohne englische Gruppe wird nicht übersetzt; kommt eine dazu, holt der nächste Lauf alles nach, ohne neu zu suchen", async () => {
  const w = await createDb();
  const now = day("2026-12-28"), period = Core.period("week", now), ai = fakeAi(period), store = dbStore(w), log = [];
  const rows = async (lang) => (await w.admin("select key from events where lang = $1", [lang])).rows;
  await P.run({ ask: ai.ask, store, now, log: (m) => log.push(m), only: "generate", subs: ["sp-fussball"], periods: [period] });
  assert.equal(ai.calls.filter((c) => c.phase === "uebersetzung").length, 0);
  assert.equal((await rows("en")).length, 0);
  assert.equal((await rows("de")).length, 3);
  assert.ok(log.some((l) => /Keine englische Gruppe/.test(l)));

  await w.rpc("nd_register", { p_name: "Anna", p_code: code(0) });
  await w.rpc("nd_create_group", { p_code: code(0), p_name: "E", p_lang: "en", p_subs: ["sp-fussball"], p_counts: { week: 5 }, p_bots: false });
  const searches = ai.calls.filter((c) => c.searches > 0).length;
  await P.run({ ask: ai.ask, store, now, log: () => {}, only: "generate", subs: ["sp-fussball"], periods: [period] });
  assert.equal((await rows("en")).length, 3);
  assert.equal(ai.calls.filter((c) => c.searches > 0).length, searches);
});

test("Vierzig Ereignisse einer Runde ergeben drei Übersetzungs-Aufrufe", async () => {
  const w = await createDb();
  const now = day("2026-12-28"), period = Core.period("week", now), ai = fakeAi(period);
  const subs = ["pol-de", "pol-eu", "pol-welt", "pol-boerse", "sp-fussball", "sp-tennis", "te-ki", "ku-film"];
  await w.seedRound(period.id, "week", 24, { subs, perSub: 5, langs: ["de"] });
  // Testaussagen verschiedener Themen gleichen sich: unterscheidbar machen, damit das Aufräumen nichts entfernt
  await w.admin("update events set statement = 'Thema ' || sub || ' Ereignis ' || md5(id) || ' ' || md5(key || 'x'), prob = 50");
  await P.generateRound({ ask: ai.ask, store: dbStore(w), period, now, log: () => {}, subs });
  assert.equal(ai.calls.filter((c) => c.phase === "uebersetzung").length, 3);
  assert.equal((await w.admin("select count(*)::int n from events where lang = 'en'")).rows[0].n, 40);
});

test("Auswertung: Fehler paralleler Päckchen gehen nicht verloren", async () => {
  const w = await createDb();
  await w.rpc("nd_register", { p_name: "Anna", p_code: code(0) });
  const g = await w.rpc("nd_create_group", { p_code: code(0), p_name: "G", p_lang: "de", p_subs: ["pol-de", "te-ki"], p_counts: { week: 10 }, p_bots: false });
  await w.seedRound("week:2026-W50", "week", 24, { subs: ["pol-de", "te-ki"], perSub: 2 });
  await w.rpc("nd_group_state", { p_code: code(0), p_group: g.id });
  await w.admin("update events set deadline = '2026-12-10'");
  await w.admin("update rounds set tip_close = now() - interval '1 day'");
  const ask = async (req) => {
    if (req.prompt.includes("zu pol-de")) throw new Error("KI gestört"); // scheitert sofort
    await new Promise((r) => setTimeout(r, 50)); // das andere Päckchen endet später
    return { text: JSON.stringify([{ nr: 1, outcome: "unknown" }, { nr: 2, outcome: "unknown" }]), sources: [] };
  };
  const stats = {};
  await P.resolveDue({ ask, store: dbStore(w), now: day("2026-12-11"), log: () => {}, stats });
  assert.equal(stats.failed, 2);
});

test("Liefert die Suche nichts und die KI keinen Entwurf, zählt der Tag nicht als Versuch", async () => {
  const w = await createDb();
  const now = day("2026-12-28"), period = Core.period("week", now), store = dbStore(w);
  await P.generateRound({ ask: async () => ({ text: "[]", sources: [] }), store, period, now, log: () => {}, subs: ["sp-motor"] });
  assert.equal((await store.tries(period.id)).length, 0);
});

test("Scheitert das Speichern, bleibt der Versuch erhalten", async () => {
  const w = await createDb();
  const now = day("2026-12-28"), period = Core.period("week", now), store = dbStore(w);
  const s = { ...store, insertEvents: async () => { throw new Error("Datenbank antwortet nicht"); } };
  const failed = await P.generateRound({ ask: fakeAi(period).ask, store: s, period, now, log: () => {}, subs: ["sp-fussball"], translate: false });
  assert.equal(failed, 1);
  assert.equal((await store.tries(period.id)).length, 0);
});

test("Früh-Tipps vorbeugen: Was schon vor Tippschluss feststehen kann oder keinen frühesten Tag nennt, kommt nicht in den Pool", async () => {
  const period = Core.period("week", day("2026-12-28"));
  const mk = (n, earliest) => ({ statement: `Der Verband ${n} beschließt bis zum Stichtag die Reform Nummer ${n}`, ...(earliest === undefined ? {} : { earliest }), deadline: period.lastEventDay, probability: 40, rationale: "r", criterion: "c", source_url: "" });
  const before = Core.ymd(Core.addDays(Core.parseYmd(period.firstEventDay), -1));
  const ask = async (req) => {
    if (req.system.includes("Ereignis-Redaktion")) {
      assert.match(req.prompt, /„earliest“ ist der früheste Tag/);
      return { text: JSON.stringify([mk("Alpha", period.firstEventDay), mk("Bravo", before), mk("Charlie"), mk("Delta", "irgendwann"), mk("Echo", period.lastEventDay)]), sources: [] };
    }
    return { text: JSON.stringify([1, 2].map((nr) => ({ nr, ok: true }))), sources: [] };
  };
  const { events, stats } = await P.generateSub({ ask, period, sub: "pol-de", count: 5, now: day("2026-12-28") });
  assert.deepEqual(events.map((e) => e.statement.split(" ")[2]), ["Alpha", "Echo"]);
  assert.equal(stats.ruleRejected, 3);
});

test("Früh-Tipps absichern: Stand das Ergebnis schon vor Tippschluss fest, wird annulliert; sonst zählt es", async () => {
  const w = await createDb();
  await w.rpc("nd_register", { p_name: "Anna", p_code: code(0) });
  const g = await w.rpc("nd_create_group", { p_code: code(0), p_name: "G", p_lang: "de", p_subs: ["pol-de"], p_counts: { week: 3 }, p_bots: false });
  await w.seedRound("week:2026-W50", "week", 24, { subs: ["pol-de"], perSub: 3 });
  const drawn = (await w.rpc("nd_group_state", { p_code: code(0), p_group: g.id })).rounds[0].events.map((e) => e.id);
  await w.admin("update events set deadline = '2026-12-10'");
  for (const [i, tag] of ["FRUEH", "SPAET", "OHNE"].entries()) await w.admin("update events set statement = $2 || ' ' || statement where key = (select key from events where id = $1)", [drawn[i], tag]);
  await w.admin("update rounds set tip_close = now() - interval '1 day'");
  const tipClose = Core.periodById("week:2026-W50").tipClose;
  const before = Core.ymd(Core.addDays(Core.parseYmd(tipClose), -1));

  const resolve = (req, SRC) => ({ sources: [SRC], text: JSON.stringify((req.prompt.match(/^\d+\. „.*$/gm) || []).map((line, i) => ({
    nr: i + 1, outcome: "yes", source_url: SRC.url, why_de: "Belegt.", why_en: "Proven.",
    decided_on: line.includes("FRUEH") ? before : line.includes("SPAET") ? tipClose : "" }))) });
  const ai = fakeAi(null, { resolve });
  assert.match(P.resolvePrompt({ events: [{ statement: "x", deadline: "2026-12-10" }], now: day("2026-12-11") }), /"decided_on"/);
  const log = [];
  await P.resolveDue({ ask: ai.ask, store: dbStore(w), now: day("2026-12-11"), log: (m) => log.push(m) });

  const rows = (await w.admin("select statement, outcome, outcome_why, outcome_url from events where lang = 'de' order by statement")).rows;
  const by = (tag) => rows.find((r) => r.statement.startsWith(tag));
  assert.equal(by("FRUEH").outcome, "void");
  assert.match(by("FRUEH").outcome_why, /vor dem Tippschluss/);
  assert.equal(by("FRUEH").outcome_url, "https://news.example/meldung"); // Beleg bleibt sichtbar
  assert.equal(by("SPAET").outcome, "yes"); // am Tag des Tippschlusses entschieden: zählt
  assert.equal(by("OHNE").outcome, "yes"); // ohne Datum gilt das Urteil wie bisher
  assert.ok(log.some((m) => m.includes("vor Tippschluss")));
});
