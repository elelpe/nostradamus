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
        statement: `Der Verein ${n} gewinnt sein Spiel am Stichtag gegen den Gegner ${n}`, deadline: period.lastEventDay, probability: n * 13,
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
    roundEvents: async (id) => (await w.admin("select id, key, lang, sub, statement, to_char(deadline, 'YYYY-MM-DD') deadline, prob, rationale, criterion, round_id from events where round_id = $1", [id])).rows,
    insertEvents: async (rows) => { for (const e of rows) await w.admin(`insert into events (${cols.join(",")}) values (${cols.map((_, i) => "$" + (i + 1)).join(",")}) on conflict do nothing`, cols.map((c) => e[c])); },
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
  assert.equal(german.length, 4); // 7 Entwürfe − Tabu − falscher Stichtag − von der Prüfung abgelehnt
  assert.deepEqual(german.map((e) => e.prob), [20, 26, 95, 65]);
  assert.equal(german[0].source_url, "https://news.example/meldung");
  assert.equal(german[1].source_url, "");
  assert.equal(english.length, 4);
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
