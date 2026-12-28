// Prüft die Datenbank-Regeln: Konten, Gruppen, Ziehung, Tippfenster, Sichtbarkeit, Wertung.
const test = require("node:test");
const assert = require("node:assert/strict");
const { createDb, code } = require("./testdb");
const Core = require("../js/core.js");

const SUBS = ["pol-de", "sp-fussball", "te-ki"];
const COUNTS = { week: 6, month: 10, year: 20 };

async function world() {
  const w = await createDb();
  w.anna = await w.rpc("nd_register", { p_name: " Anna ", p_code: code(0) });
  w.ben = await w.rpc("nd_register", { p_name: "Ben", p_code: code(1) });
  w.group = await w.rpc("nd_create_group", { p_code: code(0), p_name: "Runde 1", p_lang: "de", p_subs: SUBS, p_counts: COUNTS, p_bots: false });
  return w;
}

test("Konto: Name wird bereinigt, Code geprüft, Anmeldung nur mit richtigem Code", async () => {
  const w = await world();
  assert.equal(w.anna.name, "Anna");
  const me = await w.rpc("nd_me", { p_code: code(0) });
  assert.equal(me.id, w.anna.id);
  assert.equal(me.groups.length, 1);
  assert.equal(me.groups[0].leader, true);
  await assert.rejects(w.rpc("nd_me", { p_code: code(5) }), /ND_AUTH/);
  await assert.rejects(w.rpc("nd_register", { p_name: "X", p_code: "kurz" }), /ND_BAD_CODE/);
  await assert.rejects(w.rpc("nd_register", { p_name: "   ", p_code: code(6) }), /ND_BAD_NAME/);
  await assert.rejects(w.rpc("nd_register", { p_name: "Doppelt", p_code: code(0) }), /duplicate|unique/i);
});

test("Der Code steht nirgends im Klartext in der Datenbank", async () => {
  const w = await world();
  const rows = (await w.admin("select secret_hash from players")).rows;
  for (const r of rows) { assert.match(r.secret_hash, /^[0-9a-f]{64}$/); assert.ok(!r.secret_hash.includes(code(0))); }
});

test("Die Spielseite kommt an keine Tabelle direkt heran", async () => {
  const w = await world();
  for (const tbl of ["players", "groups", "members", "rounds", "events", "draws", "tips"]) {
    await assert.rejects(w.asAnon(`select * from ${tbl}`), /permission denied/);
    await assert.rejects(w.asAnon(`delete from ${tbl}`), /permission denied/);
  }
  await assert.rejects(w.asAnon(`select nd.auth('${code(0)}')`), /permission denied/);
});

test("Gruppe: Einstellungen werden begrenzt, unbekannte Themen verworfen", async () => {
  const w = await world();
  const g = await w.rpc("nd_create_group", { p_code: code(0), p_name: "Viel", p_lang: "en", p_subs: ["te-ki", "gibt-es-nicht", "te-ki"], p_counts: { week: 99, month: 0, year: 500 }, p_bots: true });
  assert.deepEqual(g.subs, ["te-ki"]);
  assert.deepEqual(g.counts, { week: 20, month: 1, year: 40 });
  assert.match(g.invite, /^[A-Z2-9]{8}$/);
  await assert.rejects(w.rpc("nd_create_group", { p_code: code(0), p_name: "Leer", p_lang: "de", p_subs: ["quatsch"], p_counts: COUNTS, p_bots: false }), /ND_NEED_TOPIC/);
  await assert.rejects(w.rpc("nd_update_group", { p_code: code(1), p_group: g.id, p_name: "Meins", p_lang: "de", p_subs: SUBS, p_counts: COUNTS, p_bots: false }), /ND_NOT_LEADER/);
});

test("Beitritt per Einladungscode, auch klein geschrieben und mit Bindestrich", async () => {
  const w = await world();
  await assert.rejects(w.rpc("nd_join_group", { p_code: code(1), p_invite: "FALSCH99" }), /ND_BAD_INVITE/);
  const inv = w.group.invite;
  const g = await w.rpc("nd_join_group", { p_code: code(1), p_invite: inv.slice(0, 4).toLowerCase() + "-" + inv.slice(4) });
  assert.equal(g.id, w.group.id);
  await w.rpc("nd_join_group", { p_code: code(1), p_invite: inv }); // zweimal schadet nicht
  const st = await w.rpc("nd_group_state", { p_code: code(1), p_group: w.group.id });
  assert.deepEqual(st.members.map((m) => m.name), ["Anna", "Ben"]);
  assert.equal(st.members[0].leader, true);
});

test("Fremde sehen nichts von einer Gruppe", async () => {
  const w = await world();
  await assert.rejects(w.rpc("nd_group_state", { p_code: code(1), p_group: w.group.id }), /ND_NOT_MEMBER/);
});

test("Ziehung: richtige Anzahl, nur gewählte Themen und Sprache, gleichmäßig verteilt, bleibt stabil", async () => {
  const w = await world();
  await w.seedRound("week:2027-W02", "week", 24, { subs: [...SUBS, "ku-film"] });
  const a = await w.rpc("nd_group_state", { p_code: code(0), p_group: w.group.id });
  assert.equal(a.rounds.length, 1);
  const r = a.rounds[0];
  assert.equal(r.open, true);
  assert.equal(r.events.length, 6);
  const perSub = {};
  for (const e of r.events) { assert.ok(e.id.includes("|de|")); perSub[e.sub] = (perSub[e.sub] || 0) + 1; }
  assert.deepEqual(perSub, { "pol-de": 2, "sp-fussball": 2, "te-ki": 2 });
  const b = await w.rpc("nd_group_state", { p_code: code(0), p_group: w.group.id });
  assert.deepEqual(b.rounds[0].events.map((e) => e.id), r.events.map((e) => e.id));
});

test("Ziehung: ist der Pool zu klein, bekommt die Gruppe weniger; ohne Pool keine Runde", async () => {
  const w = await world();
  await w.seedRound("week:2027-W02", "week", 24, { subs: ["pol-de"], perSub: 2 });
  await w.seedRound("month:2027-02", "month", 24, { subs: ["ku-film"] });
  const st = await w.rpc("nd_group_state", { p_code: code(0), p_group: w.group.id });
  assert.equal(st.rounds.length, 1);
  assert.equal(st.rounds[0].events.length, 2);
});

test("Wer später beitritt, tippt auf dieselbe Ziehung", async () => {
  const w = await world();
  await w.seedRound("week:2027-W02", "week", 24);
  const a = await w.rpc("nd_group_state", { p_code: code(0), p_group: w.group.id });
  await w.rpc("nd_join_group", { p_code: code(1), p_invite: w.group.invite });
  const b = await w.rpc("nd_group_state", { p_code: code(1), p_group: w.group.id });
  assert.deepEqual(b.rounds[0].events.map((e) => e.id), a.rounds[0].events.map((e) => e.id));
});

test("Tippen: setzen, ändern, zurücknehmen; fremde Tipps bleiben bis zum Ende des Tippfensters verborgen", async () => {
  const w = await world();
  await w.seedRound("week:2027-W02", "week", 24);
  await w.rpc("nd_join_group", { p_code: code(1), p_invite: w.group.invite });
  const st = await w.rpc("nd_group_state", { p_code: code(0), p_group: w.group.id });
  const [e1, e2] = st.rounds[0].events;
  await w.rpc("nd_set_tip", { p_code: code(0), p_group: w.group.id, p_event: e1.id, p_side: "yes" });
  await w.rpc("nd_set_tip", { p_code: code(0), p_group: w.group.id, p_event: e1.id, p_side: "no" });
  await w.rpc("nd_set_tip", { p_code: code(0), p_group: w.group.id, p_event: e2.id, p_side: "yes" });
  await w.rpc("nd_set_tip", { p_code: code(0), p_group: w.group.id, p_event: e2.id, p_side: null });
  await w.rpc("nd_set_tip", { p_code: code(1), p_group: w.group.id, p_event: e1.id, p_side: "yes" });

  const anna = await w.rpc("nd_group_state", { p_code: code(0), p_group: w.group.id });
  assert.deepEqual(anna.rounds[0].tips, { [w.anna.id]: { [e1.id]: "no" } });
  const ben = await w.rpc("nd_group_state", { p_code: code(1), p_group: w.group.id });
  assert.deepEqual(ben.rounds[0].tips, { [w.ben.id]: { [e1.id]: "yes" } });
  assert.deepEqual(anna.scores, []); // offene Runden stehen in keiner Wertung

  await w.admin("update rounds set tip_close = now() - interval '1 minute'");
  const after = await w.rpc("nd_group_state", { p_code: code(0), p_group: w.group.id });
  assert.equal(after.rounds[0].open, false);
  assert.deepEqual(after.rounds[0].tips, { [w.anna.id]: { [e1.id]: "no" }, [w.ben.id]: { [e1.id]: "yes" } });
});

test("Tippen: nach Ende des Tippfensters, auf fremde Ereignisse und für Nichtmitglieder gesperrt", async () => {
  const w = await world();
  await w.seedRound("week:2027-W02", "week", 24, { subs: [...SUBS, "ku-film"] });
  const st = await w.rpc("nd_group_state", { p_code: code(0), p_group: w.group.id });
  const ev = st.rounds[0].events[0].id;
  await assert.rejects(w.rpc("nd_set_tip", { p_code: code(1), p_group: w.group.id, p_event: ev, p_side: "yes" }), /ND_NOT_MEMBER/);
  await assert.rejects(w.rpc("nd_set_tip", { p_code: code(0), p_group: w.group.id, p_event: "week:2027-W02|de|ku-film|1", p_side: "yes" }), /ND_NO_EVENT/);
  await w.admin("update rounds set tip_close = now() - interval '1 second'");
  await assert.rejects(w.rpc("nd_set_tip", { p_code: code(0), p_group: w.group.id, p_event: ev, p_side: "yes" }), /ND_CLOSED/);
});

test("Wertung: Punkte wie in den Spielregeln, annullierte und offene Ereignisse zählen nicht", async () => {
  const w = await world();
  await w.seedRound("week:2027-W02", "week", 24);
  await w.rpc("nd_join_group", { p_code: code(1), p_invite: w.group.invite });
  const st = await w.rpc("nd_group_state", { p_code: code(0), p_group: w.group.id });
  const evs = st.rounds[0].events;
  const tips = { anna: {}, ben: {} };
  for (const [i, e] of evs.entries()) {
    tips.anna[e.id] = i % 3 ? "yes" : "no";
    tips.ben[e.id] = "yes";
    await w.rpc("nd_set_tip", { p_code: code(0), p_group: w.group.id, p_event: e.id, p_side: tips.anna[e.id] });
    if (i < 5) await w.rpc("nd_set_tip", { p_code: code(1), p_group: w.group.id, p_event: e.id, p_side: "yes" }); else delete tips.ben[e.id];
  }
  await w.admin("update rounds set tip_close = now() - interval '1 minute'");
  const outcomes = {};
  const plan = ["yes", "no", "yes", "void", null, "no"];
  for (const [i, e] of evs.entries()) {
    if (!plan[i]) continue;
    outcomes[e.id] = plan[i];
    await w.admin("update events set outcome = $2 where id = $1", [e.id, plan[i]]);
  }
  const res = await w.rpc("nd_group_state", { p_code: code(0), p_group: w.group.id });
  const expected = Core.scoreRound(evs, tips, outcomes);
  const sc = res.scores[0];
  assert.equal(sc.done, false);
  assert.deepEqual(sc.rows[w.anna.id], [expected.anna.points, expected.anna.hits]);
  assert.deepEqual(sc.rows[w.ben.id], [expected.ben.points, expected.ben.hits]);
  assert.ok(expected.anna.points > 0 && expected.ben.points > 0);
  assert.equal(sc.ev, null); // Testgegner sind aus
  assert.equal(res.rounds[0].outcomes[evs[3].id].o, "void");

  await w.admin("update events set outcome = 'no' where outcome is null");
  await w.rpc("nd_update_group", { p_code: code(0), p_group: w.group.id, p_name: "Runde 1", p_lang: "de", p_subs: SUBS, p_counts: COUNTS, p_bots: true });
  const done = await w.rpc("nd_group_state", { p_code: code(0), p_group: w.group.id });
  assert.equal(done.scores[0].done, true);
  assert.equal(done.scores[0].ev.length, evs.length); // mit Testgegnern: Daten für deren Wertung
});

test("Ältere Runden: Punkte bleiben in der Wertung, Einzelheiten nur auf Nachfrage", async () => {
  const w = await world();
  await w.seedRound("week:2026-W40", "week", -2000, { endsIn: -60 });
  await w.admin("insert into draws (group_id, round_id, event_ids) select $1, 'week:2026-W40', array_agg(id) from events where lang = 'de' and sub = 'pol-de'", [w.group.id]);
  const st = await w.rpc("nd_group_state", { p_code: code(0), p_group: w.group.id });
  assert.equal(st.rounds.length, 0);
  assert.equal(st.scores.length, 1);
  const one = await w.rpc("nd_group_state", { p_code: code(0), p_group: w.group.id, p_round: "week:2026-W40" });
  assert.equal(one.rounds[0].events.length, 5);
});

test("Verlassen: Leitung geht über, die letzte Person löst die Gruppe auf", async () => {
  const w = await world();
  await w.rpc("nd_join_group", { p_code: code(1), p_invite: w.group.invite });
  await w.rpc("nd_leave_group", { p_code: code(0), p_group: w.group.id });
  const st = await w.rpc("nd_group_state", { p_code: code(1), p_group: w.group.id });
  assert.equal(st.group.leader, w.ben.id);
  assert.deepEqual(st.members.map((m) => m.name), ["Ben"]);
  await w.rpc("nd_leave_group", { p_code: code(1), p_group: w.group.id });
  assert.equal((await w.admin("select count(*)::int n from groups")).rows[0].n, 0);
  assert.equal((await w.rpc("nd_me", { p_code: code(1) })).groups.length, 0);
});

test("Ziehung wächst mit dem Pool, solange getippt werden kann; Gezogenes und Tipps bleiben", async () => {
  const w = await world();
  await w.seedRound("week:2027-W02", "week", 24, { subs: ["pol-de"], perSub: 2 });
  const first = (await w.rpc("nd_group_state", { p_code: code(0), p_group: w.group.id })).rounds[0].events.map((e) => e.id);
  assert.equal(first.length, 2);
  await w.rpc("nd_set_tip", { p_code: code(0), p_group: w.group.id, p_event: first[0], p_side: "yes" });
  for (const sub of ["pol-de", "te-ki"]) for (let n = 3; n <= 6; n++) {
    await w.admin(
      "insert into events (id, key, round_id, lang, sub, statement, deadline, prob) values ($1,$2,'week:2027-W02','de',$3,$4, current_date + 2, 50)",
      [`week:2027-W02|de|${sub}|${n}`, `week:2027-W02|${sub}|${n}`, sub, `Neue Aussage ${n} zu ${sub}`]);
  }
  const st = await w.rpc("nd_group_state", { p_code: code(0), p_group: w.group.id });
  const ids = st.rounds[0].events.map((e) => e.id);
  assert.equal(ids.length, Math.min(10, COUNTS.week));
  assert.equal(new Set(ids).size, ids.length);
  for (const id of first) assert.ok(ids.includes(id));
  assert.equal(st.rounds[0].tips[w.anna.id][first[0]], "yes");
  const again = (await w.rpc("nd_group_state", { p_code: code(0), p_group: w.group.id })).rounds[0].events.map((e) => e.id);
  assert.deepEqual(again.sort(), ids.slice().sort());
  // Tippfenster zu: nichts kommt mehr dazu
  await w.admin("update rounds set tip_close = now() - interval '1 hour' where id = 'week:2027-W02'");
  await w.admin("insert into events (id, key, round_id, lang, sub, statement, deadline, prob) values ('week:2027-W02|de|te-ki|9','week:2027-W02|te-ki|9','week:2027-W02','de','te-ki','Zu spät', current_date + 2, 50)");
  const late = (await w.rpc("nd_group_state", { p_code: code(0), p_group: w.group.id })).rounds[0].events.length;
  assert.equal(late, ids.length);
});

test("Sprachwechsel in offener Runde: die Runde bleibt in ihrer Sprache, kein Ereignis doppelt", async () => {
  const w = await world();
  await w.seedRound("week:2027-W02", "week", 24);
  await w.rpc("nd_update_group", { p_code: code(0), p_group: w.group.id, p_name: "Runde 1", p_lang: "de", p_subs: SUBS, p_counts: { ...COUNTS, week: 3 }, p_bots: false });
  const first = (await w.rpc("nd_group_state", { p_code: code(0), p_group: w.group.id })).rounds[0].events.map((e) => e.id);
  assert.equal(first.length, 3);
  await w.rpc("nd_update_group", { p_code: code(0), p_group: w.group.id, p_name: "Runde 1", p_lang: "en", p_subs: SUBS, p_counts: { ...COUNTS, week: 8 }, p_bots: false });
  const ids = (await w.rpc("nd_group_state", { p_code: code(0), p_group: w.group.id })).rounds[0].events.map((e) => e.id);
  assert.equal(ids.length, 8);
  for (const id of first) assert.ok(ids.includes(id));
  const rows = (await w.admin("select key, lang from events where id = any ($1)", [ids])).rows;
  assert.equal(new Set(rows.map((r) => r.key)).size, 8); // acht verschiedene Vorhersagen
  assert.deepEqual([...new Set(rows.map((r) => r.lang))], ["de"]); // begonnene Runde bleibt deutsch
  // Eine neue Runde wird in der neuen Sprache gezogen
  await w.seedRound("month:2027-02", "month", 24);
  const st = await w.rpc("nd_group_state", { p_code: code(0), p_group: w.group.id });
  const month = st.rounds.find((r) => r.id === "month:2027-02").events.map((e) => e.id);
  const langs = (await w.admin("select distinct lang from events where id = any ($1)", [month])).rows.map((r) => r.lang);
  assert.deepEqual(langs, ["en"]);
});

test("Bremse: zu viele neue Konten oder Gruppen in kurzer Zeit werden abgewiesen; verwaiste Konten verschwinden", async () => {
  const w = await world();
  // ein altes Konto ohne Gruppe und eines mit Gruppe (Anna, künstlich gealtert)
  await w.rpc("nd_register", { p_name: "Karteileiche", p_code: code(7) });
  await w.admin("update players set created_at = now() - interval '100 days' where name in ('Karteileiche', 'Anna')");
  await w.admin("insert into players (name, secret_hash) select 'Skript ' || n, 'h' || n from generate_series(1, 57) n"); // mit Ben: 58 in der letzten Stunde
  await w.rpc("nd_register", { p_name: "Nr 59", p_code: code(2) });
  await w.rpc("nd_register", { p_name: "Nr 60", p_code: code(3) });
  await assert.rejects(w.rpc("nd_register", { p_name: "Zu viel", p_code: code(4) }), /ND_BUSY/);
  assert.equal((await w.admin("select count(*)::int n from players where name = 'Karteileiche'")).rows[0].n, 0);
  assert.equal((await w.rpc("nd_me", { p_code: code(0) })).name, "Anna"); // spielt in einer Gruppe, bleibt
  // nach einer Stunde geht es wieder
  await w.admin("update players set created_at = now() - interval '2 hours' where name like 'Skript %'");
  await w.rpc("nd_register", { p_name: "Wieder frei", p_code: code(5) });

  await w.admin("insert into groups (name, lang, subs, counts, invite, leader) select 'G' || n, 'de', '{pol-de}', '{}', 'INV' || n, $1 from generate_series(1, 29) n", [w.ben.id]); // mit Runde 1: 30
  await assert.rejects(w.rpc("nd_create_group", { p_code: code(0), p_name: "Noch eine", p_lang: "de", p_subs: SUBS, p_counts: COUNTS, p_bots: false }), /ND_BUSY/);
  await assert.rejects(w.asAnon("select nd.throttle(0, 0, 1, 1)"), /permission denied/);
});

test("Leitung: neuer Einladungscode macht den alten ungültig; entferntes Mitglied verliert Tipps und kommt nicht zurück", async () => {
  const w = await world();
  await w.seedRound("week:2027-W02", "week", 24);
  const old = w.group.invite;
  await w.rpc("nd_join_group", { p_code: code(1), p_invite: old });
  const ev = (await w.rpc("nd_group_state", { p_code: code(1), p_group: w.group.id })).rounds[0].events[0].id;
  await w.rpc("nd_set_tip", { p_code: code(1), p_group: w.group.id, p_event: ev, p_side: "yes" });

  await assert.rejects(w.rpc("nd_new_invite", { p_code: code(1), p_group: w.group.id }), /ND_NOT_LEADER/);
  await assert.rejects(w.rpc("nd_remove_member", { p_code: code(1), p_group: w.group.id, p_player: w.anna.id }), /ND_NOT_LEADER/);
  await assert.rejects(w.rpc("nd_remove_member", { p_code: code(0), p_group: w.group.id, p_player: w.anna.id }), /ND_BAD_TARGET/); // nicht sich selbst
  await assert.rejects(w.rpc("nd_remove_member", { p_code: code(0), p_group: w.group.id, p_player: "00000000-0000-0000-0000-000000000000" }), /ND_BAD_TARGET/);

  const g1 = await w.rpc("nd_new_invite", { p_code: code(0), p_group: w.group.id });
  assert.match(g1.invite, /^[A-Z2-9]{8}$/);
  assert.notEqual(g1.invite, old);
  await w.rpc("nd_register", { p_name: "Cem", p_code: code(2) });
  await assert.rejects(w.rpc("nd_join_group", { p_code: code(2), p_invite: old }), /ND_BAD_INVITE/);

  const g2 = await w.rpc("nd_remove_member", { p_code: code(0), p_group: w.group.id, p_player: w.ben.id });
  assert.notEqual(g2.invite, g1.invite); // Code wird beim Entfernen erneuert
  await assert.rejects(w.rpc("nd_group_state", { p_code: code(1), p_group: w.group.id }), /ND_NOT_MEMBER/);
  await assert.rejects(w.rpc("nd_join_group", { p_code: code(1), p_invite: g1.invite }), /ND_BAD_INVITE/);
  assert.equal((await w.admin("select count(*)::int n from tips where player_id = $1", [w.ben.id])).rows[0].n, 0);
  assert.deepEqual((await w.rpc("nd_group_state", { p_code: code(0), p_group: w.group.id })).members.map((m) => m.name), ["Anna"]);
});
