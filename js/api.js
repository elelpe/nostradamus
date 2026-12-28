// Nostradamus – Verbindung der Spielseite zur Datenbank. Ruft ausschließlich die nd_-Funktionen auf.
// Adresse und öffentlicher Schlüssel stehen in js/config.js; der öffentliche Schlüssel ist kein Geheimnis.
const Api = (() => {
  const cfg = window.ND_CONFIG || {};
  const ready = () => /^https?:\/\//.test(cfg.url || "") && !!cfg.key;
  async function rpc(fn, args) {
    let res;
    try {
      res = await fetch(cfg.url.replace(/\/$/, "") + "/rest/v1/rpc/" + fn, {
        method: "POST",
        headers: { apikey: cfg.key, authorization: "Bearer " + cfg.key, "content-type": "application/json" },
        body: JSON.stringify(args || {}),
      });
    } catch { const e = new Error("net"); e.code = "net"; throw e; }
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch {}
    if (res.ok) return data;
    const m = /ND_[A-Z_]+/.exec((data && data.message) || text || "");
    const e = new Error(m ? m[0] : "net");
    e.code = m ? m[0] : "net";
    throw e;
  }
  return { ready, rpc };
})();
