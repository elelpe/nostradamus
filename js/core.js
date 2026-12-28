// Nostradamus – Spielregeln (ohne Oberfläche, ohne KI). Läuft im Browser und in Node (Tests).
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.Core = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  // ---- Kategorien und Modi ---------------------------------------------------------------
  const CATEGORIES = [
    { id: "politik", subs: ["pol-de", "pol-eu", "pol-welt", "pol-boerse", "pol-konjunktur"] },
    { id: "sport", subs: ["sp-fussball", "sp-tennis", "sp-motor", "sp-us", "sp-sonst"] },
    { id: "technik", subs: ["te-ki", "te-geraete", "te-raumfahrt", "te-forschung", "te-energie"] },
    { id: "kultur", subs: ["ku-film", "ku-musik", "ku-preise", "ku-games", "ku-promis"] },
  ];
  const ALL_SUBS = CATEGORIES.flatMap((c) => c.subs);
  const categoryOf = (sub) => (CATEGORIES.find((c) => c.subs.includes(sub)) || {}).id;

  // tipDays: Tippfenster ab Rundenbeginn; maxEvents: Obergrenze je Gruppe; perSub: Poolgröße je Unterkategorie
  const MODES = {
    week: { tipDays: 2, maxEvents: 20, perSub: 5, defaultCount: 10 },
    month: { tipDays: 7, maxEvents: 20, perSub: 5, defaultCount: 10 },
    year: { tipDays: 7, maxEvents: 40, perSub: 10, defaultCount: 20 },
  };
  const MODE_IDS = ["week", "month", "year"];
  const PROB_MIN = 5, PROB_MAX = 95;
  const GRACE_DAYS = 3; // so lange wird nach dem Stichtag noch nach einem Beleg gesucht

  // ---- Datum (immer Ortszeit, Tage als "JJJJ-MM-TT") ---------------------------------------
  const pad = (n) => String(n).padStart(2, "0");
  const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  function parseYmd(s) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || "").trim());
    if (!m) return null;
    const d = new Date(+m[1], +m[2] - 1, +m[3]);
    return d.getFullYear() === +m[1] && d.getMonth() === +m[2] - 1 && d.getDate() === +m[3] ? d : null;
  }
  // Das Spiel läuft nach deutscher Zeit, egal wie die Uhr des Geräts eingestellt ist.
  // Liefert die Uhrzeit dieser Zeitzone als Datum, dessen Felder (Tag, Stunde …) dazu passen.
  const GAME_TZ = "Europe/Berlin";
  function wallClock(tz = GAME_TZ, date = new Date()) {
    const parts = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).formatToParts(date);
    const v = Object.fromEntries(parts.map((p) => [p.type, +p.value]));
    return new Date(v.year, v.month - 1, v.day, v.hour, v.minute, v.second);
  }
  const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);

  function isoWeek(date) {
    const d = startOfDay(date);
    const monday = addDays(d, -((d.getDay() + 6) % 7));
    const thursday = addDays(monday, 3);
    const isoYear = thursday.getFullYear();
    const jan4 = new Date(isoYear, 0, 4);
    const week1Monday = addDays(jan4, -((jan4.getDay() + 6) % 7));
    const week = 1 + Math.round((monday - week1Monday) / (7 * 864e5));
    return { isoYear, week, monday };
  }

  // Die Kalenderrunde eines Modus, in die das Datum fällt.
  // start/end/tipClose sind Tage ("JJJJ-MM-TT"); end und tipClose sind exklusiv (0 Uhr dieses Tages).
  function period(mode, date) {
    let start, end, id, num;
    if (mode === "week") {
      const w = isoWeek(date);
      start = w.monday; end = addDays(start, 7);
      id = `week:${w.isoYear}-W${pad(w.week)}`; num = w.week;
    } else if (mode === "month") {
      start = new Date(date.getFullYear(), date.getMonth(), 1);
      end = new Date(date.getFullYear(), date.getMonth() + 1, 1);
      id = `month:${start.getFullYear()}-${pad(start.getMonth() + 1)}`; num = start.getMonth() + 1;
    } else if (mode === "year") {
      start = new Date(date.getFullYear(), 0, 1);
      end = new Date(date.getFullYear() + 1, 0, 1);
      id = `year:${start.getFullYear()}`; num = start.getFullYear();
    } else throw new Error("Unbekannter Modus: " + mode);
    const tipClose = addDays(start, MODES[mode].tipDays);
    return {
      id, mode, num,
      year: mode === "week" ? isoWeek(date).isoYear : start.getFullYear(),
      start: ymd(start), end: ymd(end), tipClose: ymd(tipClose),
      firstEventDay: ymd(tipClose), lastEventDay: ymd(addDays(end, -1)),
    };
  }
  const periodById = (id) => {
    const [mode, rest] = id.split(":");
    if (mode === "year") return period("year", new Date(+rest, 0, 1));
    if (mode === "month") { const [y, m] = rest.split("-"); return period("month", new Date(+y, +m - 1, 1)); }
    const [y, w] = rest.split("-W");
    const jan4 = new Date(+y, 0, 4);
    return period("week", addDays(jan4, (+w - 1) * 7));
  };
  const nextPeriod = (p) => period(p.mode, parseYmd(p.end));

  // Die Runde, auf die gerade getippt werden kann: die laufende, solange ihr Tippfenster offen
  // ist, sonst schon die nächste. So gibt es je Modus immer genau eine offene Runde.
  function openPeriod(mode, now) {
    const p = period(mode, now);
    return now < parseYmd(p.tipClose) ? p : nextPeriod(p);
  }
  const tipWindowOpen = (p, now) => now < parseYmd(p.tipClose);

  // ---- Punkte ----------------------------------------------------------------------------
  const clampProb = (p) => Math.min(PROB_MAX, Math.max(PROB_MIN, Math.round(Number(p))));
  // prob = Wahrscheinlichkeit für "Ja" in Prozent; side = "yes" | "no"
  function points(prob, side) {
    const p = clampProb(prob);
    return Math.round(10000 / (side === "yes" ? p : 100 - p));
  }

  // ---- Zufall (wiederholbar über einen Startwert) -------------------------------------------
  function rngFrom(seed) {
    let h = 1779033703 ^ String(seed).length;
    for (const ch of String(seed)) { h = Math.imul(h ^ ch.charCodeAt(0), 3432918353); h = (h << 13) | (h >>> 19); }
    let a = (Math.imul(h ^ (h >>> 16), 2246822507) ^ 0x9e3779b9) >>> 0;
    return function () {
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function shuffle(list, rng) {
    const a = list.slice();
    for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
    return a;
  }

  // ---- Ziehung: zufällig aus dem Pool, gleichmäßig über die gewählten Unterkategorien ---------
  function drawEvents(pool, subs, count, seed) {
    const rng = rngFrom(seed);
    const bySub = new Map();
    for (const ev of pool) {
      if (!subs.includes(ev.sub)) continue;
      if (!bySub.has(ev.sub)) bySub.set(ev.sub, []);
      bySub.get(ev.sub).push(ev);
    }
    const order = shuffle([...bySub.keys()].sort(), rng);
    for (const s of order) bySub.set(s, shuffle(bySub.get(s), rng));
    const out = [];
    let took = true;
    while (out.length < count && took) {
      took = false;
      for (const s of order) {
        const list = bySub.get(s);
        if (list.length && out.length < count) { out.push(list.pop().id); took = true; }
      }
    }
    return out;
  }

  // ---- Testgegner ------------------------------------------------------------------------
  const BOTS = [
    { id: "bot-pythia", name: "Pythia", strategy: "favorite" },
    { id: "bot-kassandra", name: "Kassandra", strategy: "outsider" },
    { id: "bot-fortuna", name: "Fortuna", strategy: "coin" },
  ];
  function botTip(bot, ev) {
    if (bot.strategy === "favorite") return ev.prob >= 50 ? "yes" : "no";
    if (bot.strategy === "outsider") return ev.prob >= 50 ? "no" : "yes";
    return rngFrom(bot.id + "|" + ev.id)() < 0.5 ? "yes" : "no";
  }

  // Testlauf: Ausgänge nach den KI-Wahrscheinlichkeiten auswürfeln
  function simulateOutcomes(events, seed) {
    const rng = rngFrom(seed);
    const out = {};
    for (const ev of events) out[ev.id] = rng() < clampProb(ev.prob) / 100 ? "yes" : "no";
    return out;
  }

  // ---- Wertung ---------------------------------------------------------------------------
  // tips: { spielerId: { ereignisId: "yes"|"no" } }, outcomes: { ereignisId: "yes"|"no"|"void" }
  function scoreRound(events, tips, outcomes) {
    const res = {};
    for (const pid of Object.keys(tips)) {
      const s = { points: 0, hits: 0, misses: 0, pending: 0, voided: 0, untipped: 0 };
      for (const ev of events) {
        const tip = tips[pid][ev.id], out = outcomes[ev.id];
        if (out === "void") { s.voided++; continue; }
        if (!tip) { s.untipped++; continue; }
        if (!out) { s.pending++; continue; }
        if (tip === out) { s.hits++; s.points += points(ev.prob, tip); } else s.misses++;
      }
      res[pid] = s;
    }
    return res;
  }
  // Rangliste; bei Punktgleichheit teilen sich Spieler den Platz (1, 1, 3 …)
  function rank(rows) {
    const sorted = rows.slice().sort((a, b) => b.points - a.points || String(a.name).localeCompare(String(b.name)));
    let last = null, lastRank = 0;
    return sorted.map((r, i) => {
      const rk = last !== null && r.points === last ? lastRank : i + 1;
      last = r.points; lastRank = rk;
      return { ...r, rank: rk };
    });
  }

  // ---- Prüfung eines KI-Ereignisses (letzte Sicherung nach der KI-Selbstprüfung) -------------
  const TABOO = new RegExp(
    "\\b(stirbt|sterben|verstirbt|todesfall|todesopfer|tote[nr]?|get[öo]tet|ermordet|mord|anschlag|anschl[äa]ge|attentat|amoklauf|" +
      "terror\\w*|erdbeben|tsunami|flugzeugabsturz|absturz|erkrankt|krebsdiagnose|" +
      "dies (before|by|in|on|this|within)|passes away|dead|deaths?|killed|murder\\w*|assassinat\\w*|shooting|bombing|earthquake|plane crash|diagnosed)\\b",
    "i"
  );
  function validateEvent(raw, p) {
    if (!raw || typeof raw !== "object") return { ok: false, reason: "kein Objekt" };
    const statement = String(raw.statement || "").trim();
    if (statement.length < 15 || statement.length > 260) return { ok: false, reason: "Aussage fehlt oder hat falsche Länge" };
    if (statement.endsWith("?") === false && /^(wer|was|wie viele|wann|who|what|how many|when)\b/i.test(statement))
      return { ok: false, reason: "keine Ja/Nein-Aussage" };
    if (TABOO.test(statement)) return { ok: false, reason: "Tabuthema" };
    const deadline = parseYmd(raw.deadline);
    if (!deadline) return { ok: false, reason: "Stichtag fehlt" };
    if (ymd(deadline) < p.firstEventDay || ymd(deadline) > p.lastEventDay) return { ok: false, reason: "Stichtag außerhalb der Runde" };
    const prob = Number(raw.probability);
    if (!Number.isFinite(prob)) return { ok: false, reason: "Wahrscheinlichkeit fehlt" };
    return {
      ok: true,
      event: {
        statement,
        deadline: ymd(deadline),
        prob: clampProb(prob),
        rationale: String(raw.rationale || "").trim().slice(0, 400),
        criterion: String(raw.criterion || "").trim().slice(0, 300),
        search: String(raw.search || "").trim().slice(0, 80),
        source: Number.isInteger(raw.source) ? raw.source : null,
      },
    };
  }

  // ---- Auflösung: wann wird gesucht, wann annulliert -----------------------------------------
  const isDue = (ev, now) => now >= addDays(parseYmd(ev.deadline), 1);
  const isExpired = (ev, now) => now >= addDays(parseYmd(ev.deadline), 1 + GRACE_DAYS);

  return {
    CATEGORIES, ALL_SUBS, categoryOf, MODES, MODE_IDS, PROB_MIN, PROB_MAX, GRACE_DAYS, BOTS,
    GAME_TZ, wallClock, ymd, parseYmd, addDays, startOfDay, isoWeek, period, periodById, nextPeriod, openPeriod, tipWindowOpen,
    clampProb, points, rngFrom, shuffle, drawEvents, botTip, simulateOutcomes, scoreRound, rank,
    validateEvent, isDue, isExpired,
  };
});
