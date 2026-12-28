// Datenbankzugriff des KI-Laufs über die Supabase-Schnittstelle.
// Adresse und Dienstschlüssel kommen aus der Umgebung (GitHub-Geheimnisse), nie aus einer Datei.
"use strict";

// Eingefügte Geheimnisse enthalten oft Zeilenumbrüche oder stehen versehentlich doppelt da
function tidy(value) {
  const v = String(value || "").replace(/\s+/g, "");
  const half = v.slice(0, v.length / 2);
  return v.length % 2 === 0 && half && half === v.slice(v.length / 2) ? half : v;
}

function createStore({ url = process.env.SUPABASE_URL, key = process.env.SUPABASE_SERVICE_KEY } = {}) {
  url = tidy(url).replace(/\/+$/, ""); key = tidy(key);
  if (!url || !key) throw new Error("SUPABASE_URL oder SUPABASE_SERVICE_KEY fehlt (GitHub-Geheimnisse nicht gesetzt)");
  const base = url.replace(/\/$/, "") + "/rest/v1/";
  async function call(method, path, body, prefer) {
    const res = await fetch(base + path, {
      method,
      headers: { apikey: key, authorization: "Bearer " + key, "content-type": "application/json", ...(prefer ? { prefer } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(30000),
    });
    if (!res.ok) throw new Error(`Datenbank antwortet mit ${res.status}: ${(await res.text()).slice(0, 300)}`);
    const text = await res.text();
    return text ? JSON.parse(text) : null;
  }
  const q = encodeURIComponent;
  return {
    upsertRound: (round) => call("POST", "rounds?on_conflict=id", round, "resolution=merge-duplicates"),
    roundEvents: (roundId) => call("GET", `events?round_id=eq.${q(roundId)}&select=id,key,lang,sub,statement,deadline,prob,rationale,criterion,source_title,source_url,round_id`),
    insertEvents: (rows) => call("POST", "events?on_conflict=id", rows, "resolution=ignore-duplicates"),
    // Kennungen aller Ereignisse, die Gruppen in dieser Runde gezogen haben
    roundDraws: async (roundId) => (await call("GET", `draws?round_id=eq.${q(roundId)}&select=event_ids`)).flatMap((d) => d.event_ids),
    // Löscht beide Sprachfassungen
    async deleteEvents(keys) {
      for (let i = 0; i < keys.length; i += 20) await call("DELETE", `events?key=in.(${keys.slice(i, i + 20).map((k) => q(JSON.stringify(k))).join(",")})`);
    },
    // Gibt es eine Gruppe in dieser Sprache?
    hasGroupLang: async (lang) => (await call("GET", `groups?lang=eq.${q(lang)}&select=id&limit=1`)).length > 0,
    // Versuchstage der Erzeugung je Unterkategorie: [{ sub, day }]
    tries: (roundId) => call("GET", `gen_tries?round_id=eq.${q(roundId)}&select=sub,day`),
    addTry: (roundId, sub, day) => call("POST", "gen_tries?on_conflict=round_id,sub,day", { round_id: roundId, sub, day }, "resolution=ignore-duplicates"),
    dueEvents: (today) => call("POST", "rpc/nd_due_events", { p_today: today }),
    // fields gilt für beide Sprachfassungen; whys = { de, en } setzt die Begründung je Sprache
    async setOutcome(eventKey, fields, whys) {
      if (!whys) return call("PATCH", `events?key=eq.${q(eventKey)}`, fields);
      // Deutsch zuletzt: Fällige Ereignisse werden an der deutschen Fassung erkannt. Scheitert ein Schreiben
      // dazwischen, ist das Ereignis beim nächsten Lauf wieder fällig und beide Fassungen werden nachgezogen.
      for (const lang of ["en", "de"]) await call("PATCH", `events?key=eq.${q(eventKey)}&lang=eq.${lang}`, { ...fields, outcome_why: whys[lang] || "" });
    },
  };
}

module.exports = { createStore };
