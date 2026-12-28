// Tests der Spielregeln:  node --test tests
const test = require("node:test");
const assert = require("node:assert/strict");
const C = require("../js/core.js");

const D = (y, m, d, h = 12) => new Date(y, m - 1, d, h);

test("Kalenderwoche: Montag bis Sonntag, ISO-Nummer", () => {
  const p = C.period("week", D(2026, 12, 28));
  assert.equal(p.id, "week:2026-W53");
  assert.equal(p.start, "2026-12-28");
  assert.equal(p.end, "2027-01-04");
  assert.equal(p.tipClose, "2026-12-30");
  assert.equal(p.firstEventDay, "2026-12-30");
  assert.equal(p.lastEventDay, "2027-01-03");
  assert.equal(C.period("week", D(2027, 1, 3)).id, "week:2026-W53");
  assert.equal(C.period("week", D(2027, 1, 4)).id, "week:2027-W01");
  assert.equal(C.period("week", D(2026, 1, 1)).id, "week:2026-W01");
  assert.equal(C.period("week", D(2025, 12, 29)).id, "week:2026-W01");
});

test("Monat und Jahr nach Kalender, Tippfenster eine Woche", () => {
  const m = C.period("month", D(2027, 1, 15));
  assert.deepEqual([m.id, m.start, m.end, m.tipClose, m.lastEventDay], ["month:2027-01", "2027-01-01", "2027-02-01", "2027-01-08", "2027-01-31"]);
  const y = C.period("year", D(2027, 6, 1));
  assert.deepEqual([y.id, y.start, y.end, y.tipClose, y.lastEventDay], ["year:2027", "2027-01-01", "2028-01-01", "2027-01-08", "2027-12-31"]);
});

test("periodById findet dieselbe Runde wieder", () => {
  for (const [mode, date] of [["week", D(2026, 12, 28)], ["week", D(2027, 3, 10)], ["month", D(2027, 2, 9)], ["year", D(2027, 5, 5)]]) {
    const p = C.period(mode, date);
    assert.deepEqual(C.periodById(p.id), p);
  }
});

test("Offene Runde: laufende Runde im Tippfenster, sonst die nächste", () => {
  assert.equal(C.openPeriod("week", D(2026, 12, 28)).id, "week:2026-W53"); // Montag
  assert.equal(C.openPeriod("week", D(2026, 12, 29, 23)).id, "week:2026-W53"); // Dienstag spät
  assert.equal(C.openPeriod("week", D(2026, 12, 30, 0)).id, "week:2027-W01"); // Mittwoch: Fenster zu
  assert.equal(C.openPeriod("month", D(2026, 12, 28)).id, "month:2027-01");
  assert.equal(C.openPeriod("month", D(2027, 1, 7)).id, "month:2027-01");
  assert.equal(C.openPeriod("month", D(2027, 1, 8)).id, "month:2027-02");
  assert.equal(C.openPeriod("year", D(2026, 12, 28)).id, "year:2027");
  assert.equal(C.openPeriod("year", D(2027, 1, 9)).id, "year:2028");
});

test("Punkte: 100 geteilt durch die Wahrscheinlichkeit der getippten Seite", () => {
  assert.equal(C.points(20, "yes"), 500);
  assert.equal(C.points(20, "no"), 125);
  assert.equal(C.points(80, "yes"), 125);
  assert.equal(C.points(50, "yes"), 200);
  assert.equal(C.points(50, "no"), 200);
});

test("Wahrscheinlichkeit ist auf 5 bis 95 Prozent begrenzt", () => {
  assert.equal(C.clampProb(1), 5);
  assert.equal(C.clampProb(99.4), 95);
  assert.equal(C.points(1, "yes"), 2000);
  assert.equal(C.points(1, "no"), 105);
  assert.equal(C.points(99, "yes"), 105);
});

const pool = [];
for (const sub of C.ALL_SUBS) for (let i = 0; i < 5; i++) pool.push({ id: `${sub}-${i}`, sub, prob: 10 + i * 20 });

test("Ziehung: nur gewählte Unterkategorien, gewünschte Anzahl, keine Doppelten", () => {
  const ids = C.drawEvents(pool, ["sp-fussball", "te-ki", "ku-film"], 9, "seed-a");
  assert.equal(ids.length, 9);
  assert.equal(new Set(ids).size, 9);
  const perSub = {};
  for (const id of ids) { const s = id.slice(0, id.lastIndexOf("-")); perSub[s] = (perSub[s] || 0) + 1; }
  assert.deepEqual(perSub, { "sp-fussball": 3, "te-ki": 3, "ku-film": 3 });
});

test("Ziehung: reicht der Pool nicht, gibt es weniger", () => {
  assert.equal(C.drawEvents(pool, ["sp-tennis"], 20, "x").length, 5);
  assert.equal(C.drawEvents(pool, [], 10, "x").length, 0);
});

test("Ziehung: gleicher Startwert gleiche Ziehung, anderer Startwert andere", () => {
  const a = C.drawEvents(pool, C.ALL_SUBS, 10, "gruppe-1");
  assert.deepEqual(C.drawEvents(pool, C.ALL_SUBS, 10, "gruppe-1"), a);
  assert.notDeepEqual(C.drawEvents(pool, C.ALL_SUBS, 10, "gruppe-2"), a);
});

test("Testgegner: Favorit, Außenseiter, Münzwurf", () => {
  const [fav, out, coin] = C.BOTS;
  assert.equal(C.botTip(fav, { id: "e", prob: 70 }), "yes");
  assert.equal(C.botTip(fav, { id: "e", prob: 30 }), "no");
  assert.equal(C.botTip(out, { id: "e", prob: 70 }), "no");
  assert.equal(C.botTip(out, { id: "e", prob: 30 }), "yes");
  const tips = pool.map((ev) => C.botTip(coin, ev));
  assert.deepEqual(pool.map((ev) => C.botTip(coin, ev)), tips); // bleibt stabil
  const yes = tips.filter((t) => t === "yes").length;
  assert.ok(yes > 30 && yes < 70, `Münzwurf etwa halbe-halbe, war ${yes}/100`);
});

test("Testlauf würfelt nach den Wahrscheinlichkeiten", () => {
  const many = [];
  for (let i = 0; i < 2000; i++) many.push({ id: "e" + i, prob: 20 });
  const out = C.simulateOutcomes(many, "s");
  const yes = Object.values(out).filter((o) => o === "yes").length;
  assert.ok(yes > 330 && yes < 470, `rund 20 % Ja, war ${yes}/2000`);
  assert.deepEqual(C.simulateOutcomes(many, "s"), out);
});

test("Wertung: richtig punktet, falsch 0, annulliert und offen zählen nicht", () => {
  const events = [
    { id: "a", prob: 20 }, { id: "b", prob: 80 }, { id: "c", prob: 50 }, { id: "d", prob: 50 }, { id: "e", prob: 50 },
  ];
  const tips = { ich: { a: "yes", b: "yes", c: "yes", d: "no" }, du: { a: "no", b: "no", c: "no", d: "no", e: "yes" } };
  const outcomes = { a: "yes", b: "no", c: "void" }; // d und e noch offen
  const s = C.scoreRound(events, tips, outcomes);
  assert.deepEqual(s.ich, { points: 500, hits: 1, misses: 1, pending: 1, voided: 1, untipped: 1 });
  assert.deepEqual(s.du, { points: 500, hits: 1, misses: 1, pending: 2, voided: 1, untipped: 0 });
});

test("Rangliste: Punktgleiche teilen sich den Platz", () => {
  const r = C.rank([{ name: "A", points: 300 }, { name: "B", points: 500 }, { name: "C", points: 300 }, { name: "D", points: 0 }]);
  assert.deepEqual(r.map((x) => [x.name, x.rank]), [["B", 1], ["A", 2], ["C", 2], ["D", 4]]);
});

test("Ereignisprüfung: Stichtag muss nach dem Tippfenster und in der Runde liegen", () => {
  const p = C.period("week", D(2026, 12, 28));
  const base = { statement: "Der DAX schließt am 30.12. über 25.000 Punkten.", probability: 40, rationale: "r", criterion: "k", search: "DAX", source: 2 };
  assert.equal(C.validateEvent({ ...base, deadline: "2026-12-30" }, p).ok, true);
  assert.equal(C.validateEvent({ ...base, deadline: "2027-01-03" }, p).ok, true);
  assert.equal(C.validateEvent({ ...base, deadline: "2026-12-29" }, p).ok, false); // noch im Tippfenster
  assert.equal(C.validateEvent({ ...base, deadline: "2027-01-04" }, p).ok, false); // nächste Woche
  assert.equal(C.validateEvent({ ...base, deadline: "bald" }, p).ok, false);
  const ev = C.validateEvent({ ...base, deadline: "2026-12-31", probability: 99 }, p).event;
  assert.equal(ev.prob, 95);
  assert.equal(ev.source, 2);
});

test("Ereignisprüfung: Tabuthemen und Unfug fallen durch", () => {
  const p = C.period("week", D(2026, 12, 28));
  const mk = (statement) => C.validateEvent({ statement, deadline: "2026-12-31", probability: 30 }, p).ok;
  assert.equal(mk("Bei einem Anschlag in Berlin gibt es bis 31.12. Verletzte."), false);
  assert.equal(mk("A well-known actor dies before December 31."), false);
  assert.equal(mk("Kurz"), false);
  assert.equal(mk("Bayern München gewinnt das Heimspiel am 31.12."), true);
  assert.equal(mk("Die neue Methode wird bis 31.12. von der EU zugelassen."), true); // "Methode" enthält kein Tabuwort
  assert.equal(C.validateEvent({ statement: "Bayern München gewinnt das Heimspiel am 31.12.", deadline: "2026-12-31" }, p).ok, false);
});

test("Auflösung: fällig am Tag nach dem Stichtag, annulliert nach drei weiteren Tagen", () => {
  const ev = { deadline: "2026-12-31" };
  assert.equal(C.isDue(ev, D(2026, 12, 31, 23)), false);
  assert.equal(C.isDue(ev, D(2027, 1, 1, 0)), true);
  assert.equal(C.isExpired(ev, D(2027, 1, 3, 23)), false);
  assert.equal(C.isExpired(ev, D(2027, 1, 4, 0)), true);
});

// ---- Orakel: Antworten der KI lesen, Belege auswählen (ohne KI-Aufruf) ----
const O = require("../js/oracle.js");
const F = require("../js/feeds.js");

test("KI-Antwort: JSON auch mit Markdown-Rahmen und Anführungszeichen im Text", () => {
  assert.deepEqual(O.parseJson('```json\n[{"a": 1}]\n```'), [{ a: 1 }]);
  assert.deepEqual(O.parseJson('Hier: {"outcome": "yes", "evidence": 2}'), { outcome: "yes", evidence: 2 });
  const broken = '[{"statement": "Der Film „Dune" startet bis 31.01.", "probability": 40}, {"statement": "Zweite", "probability": 5}]';
  assert.throws(() => JSON.parse(broken));
  const fixed = O.parseJson(broken);
  assert.equal(fixed.length, 2);
  assert.equal(fixed[0].statement, 'Der Film „Dune" startet bis 31.01.');
  assert.equal(fixed[0].probability, 40);
});

test("Auflösung: Ja oder Nein gilt nur mit vorgelegter Meldung als Beleg", async () => {
  const event = { statement: "Die EZB senkt den Leitzins bis 31.01.2027.", deadline: "2027-01-31", lang: "de" };
  const evidence = [{ title: "EZB senkt Leitzins auf 2,5 Prozent", url: "https://example.org/a", src: "tagesschau", date: "2027-01-28" }];
  const run = (answer, ev = evidence) => O.resolveEvent({ ask: async () => JSON.stringify(answer), event, evidence: ev, now: new Date(2027, 1, 1) });
  assert.equal((await run({ outcome: "yes", evidence: 1, explanation: "x" })).outcome, "yes");
  assert.equal((await run({ outcome: "yes", evidence: 1, explanation: "x" })).evidence.url, "https://example.org/a");
  assert.equal((await run({ outcome: "yes", evidence: null })).outcome, "unknown"); // ohne Beleg
  assert.equal((await run({ outcome: "no", evidence: 7 })).outcome, "unknown"); // Beleg gibt es nicht
  assert.equal((await run({ outcome: "vielleicht", evidence: 1 })).outcome, "unknown");
  assert.equal((await run({ outcome: "yes", evidence: 1 }, [])).outcome, "unknown"); // keine Meldungen
});

test("Beleg-Auswahl: nur Meldungen, die zur Vorhersage passen", () => {
  const event = { statement: "Die EZB senkt den Leitzins bis 31.01.2027.", search: "EZB Leitzins" };
  const items = [
    { title: "EZB senkt Leitzins auf 2,5 Prozent", date: "2027-01-28" },
    { title: "Bayern gewinnt gegen Dortmund", date: "2027-01-28" },
    { title: "Leitzins: Was Sparer jetzt wissen müssen", date: "2027-01-29", viaSearch: true },
  ];
  assert.deepEqual(O.pickEvidence(event, items).map((x) => x.title), ["EZB senkt Leitzins auf 2,5 Prozent", "Leitzins: Was Sparer jetzt wissen müssen"]);
});

test("Schlagzeilen lesen: RSS, Atom, Tagesschau, Wikipedia", () => {
  const rss = '<rss><channel><item><title>Zverev &amp; Co. im Halbfinale</title><link>https://k.de/a</link><description>Kurztext</description><pubDate>Sun, 27 Dec 2026 21:36:56 GMT</pubDate></item></channel></rss>';
  assert.deepEqual(F.parseFeed(rss, "kicker"), [{ title: "Zverev & Co. im Halbfinale", url: "https://k.de/a", date: "2026-12-27", src: "kicker", note: "Kurztext" }]);
  const atom = '<feed><entry><title type="html"><![CDATA[Neue KI vorgestellt]]></title><updated>2026-12-27T16:49:00+01:00</updated><link href="https://h.de/b"/><summary type="html"><![CDATA[<p>Mehr dazu</p>]]></summary></entry></feed>';
  assert.deepEqual(F.parseFeed(atom, "heise"), [{ title: "Neue KI vorgestellt", url: "https://h.de/b", date: "2026-12-27", src: "heise", note: "Mehr dazu" }]);
  const ts = { news: [{ title: "Bahn kündigt Baustellen an", topline: "Baustellen", date: "2026-12-28T07:46:58.531+01:00", shareURL: "https://t.de/c", firstSentence: "Satz." }, { title: "Nur Video" }] };
  assert.deepEqual(F.parseTagesschau(ts, "tagesschau"), [{ title: "Baustellen: Bahn kündigt Baustellen an", url: "https://t.de/c", date: "2026-12-28", src: "tagesschau", note: "Satz." }]);
  const wiki = "'''Sports'''\n*[[2026 in tennis|Tennis]]\n**[[Alexander Zverev]] wins the final. [https://example.org/x (Reuters)]\n'''Arts and culture'''\n*A film ''premieres''. [https://example.org/y (BBC)]";
  const items = F.parseWikiDay(wiki, "2026-12-27");
  assert.deepEqual(items.map((x) => [x.section, x.title, x.url]), [["Sports", "Alexander Zverev wins the final.", "https://example.org/x"], ["Arts and culture", "A film premieres.", "https://example.org/y"]]);
});

test("Spielzeit ist deutsche Zeit, unabhängig von der Uhr des Geräts", () => {
  const w = C.wallClock("Europe/Berlin", new Date(Date.UTC(2026, 11, 29, 23, 30))); // 30.12. 00:30 in Berlin
  assert.deepEqual([w.getFullYear(), w.getMonth() + 1, w.getDate(), w.getHours(), w.getMinutes()], [2026, 12, 30, 0, 30]);
  assert.equal(C.openPeriod("week", w).id, "week:2027-W01"); // Tippfenster der KW 53 ist in Deutschland schon zu
  const s = C.wallClock("Europe/Berlin", new Date(Date.UTC(2027, 5, 30, 22, 5))); // Sommerzeit: 1.7. 00:05
  assert.deepEqual([s.getMonth() + 1, s.getDate(), s.getHours()], [7, 1, 0]);
});
