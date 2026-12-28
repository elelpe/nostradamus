// Nostradamus – Schlagzeilen einsammeln (Tagesschau, kicker, heise, Deutsche Welle, Wikipedia).
// Alle Quellen lassen sich direkt aus dem Browser abrufen. Läuft auch in Node (Tests).
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.Feeds = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const TS = (ressort) => ({ kind: "ts", src: "tagesschau", url: `https://www.tagesschau.de/api2u/news/?ressort=${ressort}` });
  const TSS = (q) => ({ kind: "tss", src: "tagesschau", url: `https://www.tagesschau.de/api2u/search/?searchText=${encodeURIComponent(q)}&pageSize=20&resultPage=0` });
  const RSS = (src, url) => ({ kind: "rss", src, url });
  const WIKI = (...sections) => ({ kind: "wiki", src: "Wikipedia", sections });
  const DW = (name) => RSS("Deutsche Welle", `https://rss.dw.com/rdf/rss-${name}`);
  const KICKER = (name) => RSS("kicker", `https://newsfeed.kicker.de/news/${name}`);
  const HEISE = RSS("heise", "https://www.heise.de/rss/heise-top-atom.xml");

  // Welche Quellen eine Unterkategorie speisen
  const SUB_SOURCES = {
    "pol-de": [TS("inland")],
    "pol-eu": [TS("ausland"), DW("de-top"), WIKI("International relations", "Politics and elections")],
    "pol-welt": [TS("ausland"), DW("en-world"), WIKI("International relations", "Politics and elections")],
    "pol-boerse": [TS("wirtschaft"), DW("en-bus"), WIKI("Business and economy")],
    "pol-konjunktur": [TS("wirtschaft"), DW("de-eco")],
    "sp-fussball": [KICKER("fussball"), TS("sport")],
    "sp-tennis": [KICKER("tennis"), WIKI("Sports")],
    "sp-motor": [KICKER("aktuell"), TSS("Formel 1"), DW("en-sports")],
    "sp-us": [KICKER("basketball"), TSS("NFL"), WIKI("Sports")],
    "sp-sonst": [KICKER("wintersport"), TS("sport"), DW("de-sport")],
    "te-ki": [HEISE, TSS("Künstliche Intelligenz")],
    "te-geraete": [HEISE],
    "te-raumfahrt": [TSS("Raumfahrt"), TS("wissen"), DW("en-science")],
    "te-forschung": [TS("wissen"), DW("de-wissenschaft"), DW("en-science"), WIKI("Science and technology", "Health and environment")],
    "te-energie": [TSS("Energie"), TSS("Klima"), TS("wissen")],
    "ku-film": [TSS("Kino"), TSS("Streaming"), DW("de-cul"), DW("en-cul"), WIKI("Arts and culture")],
    "ku-musik": [TSS("Musik"), DW("de-cul"), DW("en-cul")],
    "ku-preise": [TSS("Auszeichnung"), DW("de-cul"), DW("en-cul"), WIKI("Arts and culture")],
    "ku-games": [TSS("Videospiele"), HEISE],
    "ku-promis": [TSS("Prominente"), DW("de-cul"), DW("en-cul")],
  };

  const pad = (n) => String(n).padStart(2, "0");
  const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  // Datum einer Meldung immer nach deutscher Zeit, unabhängig von der Uhr des Geräts
  const dayFmt = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin", year: "numeric", month: "2-digit", day: "2-digit" });
  const toDay = (s) => { const d = new Date(s); return isNaN(d) ? "" : dayFmt.format(d); };
  const clip = (s, n) => (s.length > n ? s.slice(0, n - 1).trimEnd() + "…" : s);

  const ENT = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
  function decode(s) {
    return String(s || "")
      .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
      .replace(/<[^>]+>/g, " ")
      .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
      .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
      .replace(/&([a-z]+);/gi, (m, n) => ENT[n.toLowerCase()] ?? m)
      .replace(/\s+/g, " ")
      .trim();
  }
  const tag = (xml, name) => { const m = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, "i").exec(xml); return m ? m[1] : ""; };

  // RSS 2.0, RDF (Deutsche Welle) und Atom (heise)
  function parseFeed(xml, src) {
    const out = [];
    const blocks = xml.match(/<(item|entry)[\s>][\s\S]*?<\/\1>/gi) || [];
    for (const b of blocks) {
      const title = decode(tag(b, "title"));
      if (!title) continue;
      let url = decode(tag(b, "link"));
      if (!url) { const m = /<link[^>]*href="([^"]+)"/i.exec(b); url = m ? decode(m[1]) : ""; }
      const date = toDay(decode(tag(b, "pubDate") || tag(b, "dc:date") || tag(b, "published") || tag(b, "updated")));
      const note = clip(decode(tag(b, "description") || tag(b, "summary")), 170);
      out.push({ title, url, date, src, note: note === title ? "" : note });
    }
    return out;
  }

  function parseTagesschau(json, src) {
    const list = json.news || json.searchResults || [];
    return list
      .filter((x) => x && x.title && (x.shareURL || x.detailsweb))
      .map((x) => ({
        title: x.topline ? `${x.topline}: ${x.title}` : x.title,
        url: x.shareURL || x.detailsweb,
        date: toDay(x.date),
        src,
        note: clip(String(x.firstSentence || "").trim(), 170),
      }));
  }

  // Wikipedia "Current events": Abschnitte stehen als '''Titel''', Meldungen als Aufzählung mit Quelle
  function parseWikiDay(wikitext, day) {
    const out = [];
    let section = "";
    for (const line of String(wikitext || "").split("\n")) {
      const h = /^'''(.+?)'''\s*$/.exec(line.trim());
      if (h) { section = h[1]; continue; }
      if (!/^\*+/.test(line) || !/\[https?:\/\//.test(line)) continue;
      const url = (/\[(https?:\/\/[^\s\]]+)/.exec(line) || [])[1] || "";
      const title = line
        .replace(/^\*+\s*/, "")
        .replace(/\[https?:\/\/[^\]]*\]/g, "")
        .replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, "$1")
        .replace(/\{\{[^}]*\}\}/g, "")
        .replace(/'{2,}/g, "")
        .replace(/\s+/g, " ")
        .trim();
      if (title) out.push({ title: clip(title, 260), url, date: day, src: "Wikipedia", note: "", section });
    }
    return out;
  }
  const WIKI_MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  const wikiUrl = (d) =>
    `https://en.wikipedia.org/w/api.php?action=parse&page=Portal:Current_events/${d.getFullYear()}_${WIKI_MONTHS[d.getMonth()]}_${d.getDate()}&format=json&prop=wikitext&origin=*`;

  // ---- Abruf mit Zwischenspeicher (jede Adresse höchstens einmal je halbe Stunde) ------------
  const cache = new Map();
  const TTL = 30 * 60 * 1000;
  async function load(url, parse) {
    const hit = cache.get(url);
    if (hit && Date.now() - hit.at < TTL) return hit.promise;
    const promise = (async () => {
      try {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 20000);
        const r = await fetch(url, { signal: ctrl.signal });
        clearTimeout(timer);
        if (!r.ok) return [];
        return parse(await r.text());
      } catch { return []; }
    })();
    cache.set(url, { at: Date.now(), promise });
    return promise;
  }
  const safeJson = (t) => { try { return JSON.parse(t); } catch { return {}; } };

  async function wikiDay(date) {
    const day = ymd(date);
    return load(wikiUrl(date), (t) => parseWikiDay(((safeJson(t).parse || {}).wikitext || {})["*"], day));
  }
  async function loadSource(s, now) {
    if (s.kind === "ts" || s.kind === "tss") return load(s.url, (t) => parseTagesschau(safeJson(t), s.src));
    if (s.kind === "rss") return load(s.url, (t) => parseFeed(t, s.src));
    if (s.kind === "wiki") {
      const days = await Promise.all([0, 1, 2].map((n) => wikiDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() - n))));
      return days.flat().filter((x) => s.sections.includes(x.section));
    }
    return [];
  }

  function dedupe(items) {
    const seen = new Set();
    return items.filter((x) => { const k = x.title.toLowerCase().slice(0, 70); if (seen.has(k)) return false; seen.add(k); return true; });
  }

  // Aktuelle Schlagzeilen für eine Unterkategorie, neueste zuerst
  async function forSub(sub, now = new Date(), limit = 45) {
    const lists = await Promise.all((SUB_SOURCES[sub] || []).map((s) => loadSource(s, now)));
    const oldest = ymd(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 21));
    // reihum aus allen Quellen nehmen, damit keine Quelle die anderen verdrängt
    const fresh = lists.map((l) => l.filter((x) => !x.date || x.date >= oldest).sort((a, b) => (b.date || "").localeCompare(a.date || "")));
    const mixed = [];
    for (let i = 0; mixed.length < limit * 2 && fresh.some((l) => i < l.length); i++) for (const l of fresh) if (i < l.length) mixed.push(l[i]);
    return dedupe(mixed).slice(0, limit);
  }

  // Tagesschau-Suche, für die Beleg-Suche bei der Auflösung
  async function search(query) {
    const q = String(query || "").trim();
    return q ? loadSource(TSS(q)) : [];
  }

  return { SUB_SOURCES, parseFeed, parseTagesschau, parseWikiDay, forSub, search, wikiDay, dedupe, ymd };
});
