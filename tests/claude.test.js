// Prüft den Aufruf von Claude ohne Netz und ohne Schlüssel: Verbrauchszählung und gesendete Felder.
const test = require("node:test");
const assert = require("node:assert/strict");
const claude = require("../oracle/claude.js");

let lastBody;
const reply = (input) => async (body) => {
  lastBody = body;
  return { content: [{ type: "text", text: "[]" }], stop_reason: "end_turn", usage: { input_tokens: input, output_tokens: 50, server_tool_use: { web_search_requests: body.tools ? 2 : 0 } } };
};

test("Verbrauch wird je Arbeitsschritt gezählt, teure Anfragen fallen auf", async () => {
  claude.resetUsage();
  claude.setTransport(reply(120000));
  await claude.ask({ system: "s", prompt: "p", searches: 2, phase: "entwurf" });
  claude.setTransport(reply(900));
  await claude.ask({ system: "s", prompt: "p", phase: "pruefung" });
  await claude.ask({ system: "s", prompt: "p" });
  assert.deepEqual(claude.usage.byPhase.entwurf, { calls: 1, input: 120000, output: 50, searches: 2, big: 1 });
  assert.equal(claude.usage.byPhase.pruefung.calls, 1);
  assert.equal(claude.usage.byPhase.sonst.calls, 1);
  assert.equal(claude.usage.calls, 3);
  assert.equal(claude.usage.searches, 2);
  const lines = claude.usageLines();
  assert.ok(lines.some((l) => /entwurf.*1 Aufrufe.*2 Suchen.*1 über 100\.000/.test(l)), lines.join("\n"));
  assert.ok(/^Verbrauch \(.+\): 3 Aufrufe, 121800 \+ 150 Tokens, 2 Suchen, etwa \d+\.\d\d Dollar$/.test(lines[lines.length - 1]), lines[lines.length - 1]);
  claude.setTransport(null);
});

test("effort wird nur gesendet, wenn angegeben", async () => {
  claude.setTransport(reply(10));
  await claude.ask({ system: "s", prompt: "p", effort: "low" });
  assert.deepEqual(lastBody.output_config, { effort: "low" });
  await claude.ask({ system: "s", prompt: "p" });
  assert.equal("output_config" in lastBody, false);
  claude.setTransport(null);
});
