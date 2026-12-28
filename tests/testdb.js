// Testdatenbank im Arbeitsspeicher mit dem echten Schema (supabase/schema.sql).
// rpc() ruft eine Funktion so auf, wie es die Spielseite tut: als Rolle "anon".
const fs = require("node:fs");
const path = require("node:path");
const { PGlite } = require("@electric-sql/pglite");

async function createDb() {
  const db = new PGlite();
  await db.exec("create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;");
  await db.exec(fs.readFileSync(path.join(__dirname, "..", "supabase", "schema.sql"), "utf8"));

  async function rpc(fn, args = {}) {
    if (!/^nd_[a-z_]+$/.test(fn)) throw new Error("Unbekannte Funktion");
    const keys = Object.keys(args);
    for (const k of keys) if (!/^p_[a-z]+$/.test(k)) throw new Error("Unbekannter Parameter");
    const cast = (v) => (Array.isArray(v) ? "::text[]" : v !== null && typeof v === "object" ? "::jsonb" : "");
    const sql = `select ${fn}(${keys.map((k, i) => `${k} => $${i + 1}${cast(args[k])}`).join(", ")}) as r`;
    const vals = keys.map((k) => (args[k] !== null && typeof args[k] === "object" && !Array.isArray(args[k]) ? JSON.stringify(args[k]) : args[k]));
    await db.exec("set role anon");
    try { return (await db.query(sql, vals)).rows[0].r; }
    finally { await db.exec("reset role"); }
  }
  // Wie der KI-Lauf: direkt in die Tabellen schreiben
  const admin = (sql, vals) => db.query(sql, vals);
  const asAnon = async (sql) => {
    await db.exec("set role anon");
    try { return await db.query(sql); } finally { await db.exec("reset role"); }
  };

  // Eine Runde mit Pool anlegen. closeIn: Stunden bis zum Ende des Tippfensters (negativ = schon vorbei)
  async function seedRound(id, mode, closeIn, { perSub = 5, subs = ["pol-de", "sp-fussball", "te-ki"], langs = ["de", "en"], endsIn = 5 } = {}) {
    await admin(
      "insert into rounds (id, mode, starts, ends, tip_close) values ($1, $2, current_date - 1, current_date + $4::int, now() + ($3 || ' hours')::interval)",
      [id, mode, String(closeIn), endsIn]);
    for (const lang of langs) for (const sub of subs) for (let n = 1; n <= perSub; n++) {
      await admin(
        "insert into events (id, key, round_id, lang, sub, statement, deadline, prob, rationale, criterion, source_title, source_url) values ($1,$2,$3,$4,$5,$6, current_date + 2, $7, 'Weil.', 'Kriterium.', 'Quelle', 'https://example.org/q')",
        [`${id}|${lang}|${sub}|${n}`, `${id}|${sub}|${n}`, id, lang, sub, `Aussage ${n} zu ${sub} (${lang}): Das Ereignis tritt bis zum Stichtag ein`, 5 + ((n * 17) % 90)]);
    }
  }
  return { db, rpc, admin, asAnon, seedRound };
}

const code = (n) => "ABCDEFGHJKLMNPQR".slice(0, 15) + "23456789"[n % 8];

module.exports = { createDb, code };
