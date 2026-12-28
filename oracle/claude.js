// Aufruf von Claude mit optionaler Websuche. Läuft nur im KI-Lauf bei GitHub, nie im Browser.
// Der Schlüssel kommt aus der Umgebung (GitHub-Geheimnis ANTHROPIC_API_KEY) und steht in keiner Datei.
"use strict";

const API = "https://api.anthropic.com/v1/messages";
const MODEL = process.env.ORACLE_MODEL || "claude-haiku-5-5";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Verbrauch des Laufs, gesamt und je Arbeitsschritt (phase). big: Anfragen über 100.000 Eingabe-Tokens (teurere Preisstufe).
const BIG = 100000;
const usage = { calls: 0, input: 0, output: 0, searches: 0, byPhase: {} };
function resetUsage() { Object.assign(usage, { calls: 0, input: 0, output: 0, searches: 0, byPhase: {} }); }
function count(phase, res) {
  const u = res.usage || {};
  const input = u.input_tokens || 0, output = u.output_tokens || 0, searches = (u.server_tool_use && u.server_tool_use.web_search_requests) || 0;
  const p = usage.byPhase[phase] || (usage.byPhase[phase] = { calls: 0, input: 0, output: 0, searches: 0, big: 0 });
  for (const t of [usage, p]) { t.calls++; t.input += input; t.output += output; t.searches += searches; }
  if (input > BIG) p.big++;
}
// grobe Kosten nach Listenpreis des kleinen Modells; bei anderem Modell und bei Anfragen über 100.000 Tokens nur als Anhalt
const cost = (u) => (u.input * 0.1 + u.output * 0.5) / 1e6 + u.searches * 0.01;
function usageLines() {
  const lines = Object.entries(usage.byPhase).map(([phase, u]) =>
    `  ${phase}: ${u.calls} Aufrufe, ${u.input} + ${u.output} Tokens, ${u.searches} Suchen${u.big ? `, ${u.big} über 100.000 Tokens` : ""}`);
  lines.push(`Verbrauch (${MODEL}): ${usage.calls} Aufrufe, ${usage.input} + ${usage.output} Tokens, ${usage.searches} Suchen, etwa ${cost(usage).toFixed(2)} Dollar`);
  return lines;
}

async function post(body) {
  const key = String(process.env.ANTHROPIC_API_KEY || "").replace(/\s+/g, "");
  if (!key) throw new Error("ANTHROPIC_API_KEY fehlt (GitHub-Geheimnis nicht gesetzt)");
  let last;
  for (let attempt = 0; attempt < 5; attempt++) {
    if (attempt) await sleep(2000 * 2 ** attempt);
    let res;
    try {
      res = await fetch(API, {
        method: "POST",
        headers: { "x-api-key": key, "anthropic-version": "2026-10-21", "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(180000),
      });
    } catch (e) { last = e; continue; }
    if (res.ok) return res.json();
    const text = (await res.text()).slice(0, 300);
    last = new Error(`Claude antwortet mit ${res.status}: ${text}`);
    if (res.status !== 429 && res.status < 500) throw last; // falsche Anfrage oder Schlüssel: nicht wiederholen
  }
  throw last;
}

// Liefert { text, sources }: text ist die Antwort nach der letzten Suche, sources sind alle
// Treffer der Websuche ({ url, title, age }) – nur diese gelten später als Beleg.
let transport = post;
const setTransport = (fn) => { transport = fn || post; }; // nur für Tests: ersetzt den Netzaufruf

// phase: Arbeitsschritt für die Verbrauchszählung
// effort: "low" spart Nachdenk-Tokens bei einfachen Schritten; ohne Angabe gilt der Standard des Modells
async function ask({ system, prompt, searches = 0, maxTokens = 4000, phase = "sonst", effort }) {
  const messages = [{ role: "user", content: prompt }];
  const body = { model: MODEL, max_tokens: maxTokens, system, messages };
  if (effort) body.output_config = { effort };
  if (searches > 0) body.tools = [{ type: "web_search_20250305", name: "web_search", max_uses: searches }];
  const blocks = [];
  let stop = "";
  for (let turn = 0; turn < 6; turn++) {
    const res = await transport(body);
    count(phase, res);
    blocks.push(...(res.content || []));
    stop = res.stop_reason || "";
    if (res.stop_reason !== "pause_turn") break;
    body.messages = [...messages, { role: "assistant", content: blocks.slice() }]; // unterbrochene Suche fortsetzen
  }
  return { ...read(blocks), stop }; // stop: warum die Antwort endete (max_tokens = abgeschnitten)
}

function read(blocks) {
  const sources = [];
  let lastResult = -1;
  blocks.forEach((b, i) => {
    if (b.type !== "web_search_tool_result") return;
    lastResult = i;
    if (!Array.isArray(b.content)) return; // Fehler der Suche
    for (const r of b.content) if (r.type === "web_search_result" && r.url) sources.push({ url: r.url, title: r.title || "", age: r.page_age || "" });
  });
  const text = blocks.slice(lastResult + 1).filter((b) => b.type === "text").map((b) => b.text).join("");
  return { text, sources };
}

module.exports = { ask, read, usage, usageLines, resetUsage, setTransport, MODEL };
