// Aufruf von Claude mit optionaler Websuche. Läuft nur im KI-Lauf bei GitHub, nie im Browser.
// Der Schlüssel kommt aus der Umgebung (GitHub-Geheimnis ANTHROPIC_API_KEY) und steht in keiner Datei.
"use strict";

const API = "https://api.anthropic.com/v1/messages";
const MODEL = process.env.ORACLE_MODEL || "claude-haiku-5-5";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const usage = { calls: 0, input: 0, output: 0, searches: 0 };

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
async function ask({ system, prompt, searches = 0, maxTokens = 4000 }) {
  const messages = [{ role: "user", content: prompt }];
  const body = { model: MODEL, max_tokens: maxTokens, system, messages };
  if (searches > 0) body.tools = [{ type: "web_search_20250305", name: "web_search", max_uses: searches }];
  const blocks = [];
  let stop = "";
  for (let turn = 0; turn < 6; turn++) {
    const res = await post(body);
    usage.calls++;
    usage.input += (res.usage && res.usage.input_tokens) || 0;
    usage.output += (res.usage && res.usage.output_tokens) || 0;
    usage.searches += (res.usage && res.usage.server_tool_use && res.usage.server_tool_use.web_search_requests) || 0;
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

module.exports = { ask, read, usage, MODEL };
