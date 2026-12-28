// Lokaler Testserver: liefert die Spielseite aus und spielt die Datenbank nach (echtes Schema, im Arbeitsspeicher).
// Start: node tests/dev-server.js   →   http://127.0.0.1:8790
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const Core = require("../js/core.js");
const { createDb } = require("./testdb");

const ROOT = path.join(__dirname, "..");
const PORT = 8790;
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json" };

(async () => {
  const w = await createDb();
  const now = Core.wallClock();
  // offene Runden wie im echten Betrieb, dazu eine laufende und eine abgeschlossene Wochenrunde
  for (const mode of Core.MODE_IDS) await w.seedRound(Core.openPeriod(mode, now).id, mode, 30, { subs: Core.ALL_SUBS, perSub: mode === "year" ? 10 : 5, endsIn: 20 });
  const cur = Core.period("week", now);
  const prev = Core.period("week", Core.addDays(Core.parseYmd(cur.start), -1));
  const prev2 = Core.period("week", Core.addDays(Core.parseYmd(prev.start), -1));
  for (const [p, ends] of [[prev, -1], [prev2, -8]]) if (p.id !== Core.openPeriod("week", now).id) await w.seedRound(p.id, "week", -100, { subs: Core.ALL_SUBS, endsIn: ends });
  await w.admin("update rounds set starts = current_date - 14 where id = $1", [prev2.id]);
  await w.admin("update rounds set starts = current_date - 7 where id = $1", [prev.id]);

  http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, "http://x");
      if (url.pathname === "/js/config.js") { res.writeHead(200, { "content-type": "text/javascript" }); return res.end(`window.ND_CONFIG = { url: location.origin, key: "test" };`); }
      const m = /^\/rest\/v1\/rpc\/(nd_[a-z_]+)$/.exec(url.pathname);
      if (m && req.method === "POST") {
        let body = ""; for await (const c of req) body += c;
        try { const r = await w.rpc(m[1], JSON.parse(body || "{}")); res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify(r)); }
        catch (e) { res.writeHead(400, { "content-type": "application/json" }); return res.end(JSON.stringify({ message: String(e.message || e) })); }
      }
      // Testhilfen: Tippfenster schließen und Ergebnisse setzen
      if (url.pathname === "/test/close") { await w.admin("update rounds set tip_close = now() - interval '1 minute' where id = $1", [url.searchParams.get("round")]); return res.end("ok"); }
      if (url.pathname === "/test/resolve") {
        await w.admin("update events set outcome = case when random() < prob / 100.0 then 'yes' else 'no' end, outcome_title = 'example.org: Meldung zum Ausgang', outcome_url = 'https://example.org/beleg', outcome_why = 'So stand es in der Meldung.' where round_id = $1 and outcome is null and (id like '%|1' or $2 = 'all' or id like '%|2' or id like '%|3')", [url.searchParams.get("round"), url.searchParams.get("which") || ""]);
        return res.end("ok");
      }
      if (url.pathname === "/test/join") { // ein zweiter Spieler tritt bei und tippt überall Ja
        const code = "ZZZZYYYYXXXXWWW" + (2 + Math.floor(Math.random() * 8));
        await w.rpc("nd_register", { p_name: url.searchParams.get("name") || "Ben", p_code: code });
        const g = await w.rpc("nd_join_group", { p_code: code, p_invite: url.searchParams.get("invite") });
        const st = await w.rpc("nd_group_state", { p_code: code, p_group: g.id });
        for (const r of st.rounds) if (r.open) for (const e of r.events) await w.rpc("nd_set_tip", { p_code: code, p_group: g.id, p_event: e.id, p_side: "yes" });
        return res.end("ok");
      }
      const file = path.join(ROOT, url.pathname === "/" ? "index.html" : decodeURIComponent(url.pathname));
      if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end("nicht gefunden"); }
      res.writeHead(200, { "content-type": (TYPES[path.extname(file)] || "application/octet-stream") + "; charset=utf-8", "cache-control": "no-store" });
      res.end(fs.readFileSync(file));
    } catch (e) { res.writeHead(500); res.end(String(e.message || e)); }
  }).listen(PORT, "127.0.0.1", () => console.log("Testserver läuft auf http://127.0.0.1:" + PORT));
})();
