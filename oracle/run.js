// Einstieg für den KI-Lauf (GitHub startet ihn nach Zeitplan).
//   node oracle/run.js             Pool erzeugen und fällige Ereignisse auswerten
//   node oracle/run.js generate    nur erzeugen
//   node oracle/run.js resolve     nur auswerten
//   node oracle/run.js probe [Thema …]   Probelauf: erzeugt Wochenereignisse und zeigt sie nur an, speichert nichts
"use strict";
const Core = require("../js/core.js");
const claude = require("./claude.js");
const pipeline = require("./pipeline.js");

async function main() {
  const [what, ...rest] = process.argv.slice(2);
  const now = Core.wallClock();
  let failures = 0;
  if (what === "probe") {
    const period = pipeline.targets(now).find((p) => p.mode === "week") || Core.openPeriod("week", now);
    for (const sub of rest.length ? rest : ["sp-fussball", "pol-konjunktur", "ku-film"]) {
      const t = Date.now();
      const { events, stats } = await pipeline.generateSub({ ask: claude.ask, period, sub, count: 5, now });
      console.log(`\n${sub} – ${period.id} – ${Math.round((Date.now() - t) / 1000)} s – entworfen ${stats.drafted}, Regeln −${stats.ruleRejected}, Prüfung −${stats.checkRejected}`);
      for (const e of events) console.log(`  ${String(e.prob).padStart(2)} %  bis ${e.deadline}  ${e.statement}\n        ${e.rationale}\n        ${e.source_url || "(ohne Quelle)"}`);
    }
  } else {
    const { createStore } = require("./store.js");
    failures = await pipeline.run({ ask: claude.ask, store: createStore(), now, only: what });
  }
  const u = claude.usage;
  // grobe Kosten nach Listenpreis des kleinen Modells; bei anderem Modell nur als Anhalt
  const cost = (u.input * 0.1 + u.output * 0.5) / 1e6 + u.searches * 0.01;
  console.log(`\nVerbrauch (${claude.MODEL}): ${u.calls} Aufrufe, ${u.input} + ${u.output} Tokens, ${u.searches} Suchen, etwa ${cost.toFixed(2)} Dollar`);
  // Fehler sollen auffallen: GitHub meldet einen gescheiterten Lauf per E-Mail
  if (failures) { console.error(`\n${failures} Fehler in diesem Lauf (siehe Zeilen mit FEHLER). Betroffenes wird beim nächsten Lauf erneut versucht.`); process.exitCode = 1; }
}

main().catch((e) => { console.error(String(e.message || e)); process.exit(1); });
