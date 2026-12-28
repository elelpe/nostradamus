// Nostradamus – Spieloberfläche und Ablauf (Prototyp: ein Spieler, drei Testgegner, Spielstand im Browser)
(() => {
  "use strict";
  const C = Core;
  const KEY = "nostradamus.v1";
  const PROVIDER = "anthropic"; // Claude
  const app = document.getElementById("app");

  // Zum Testen: ?now=JJJJ-MM-TT tut so, als wäre dieser Tag; ?nofill lässt den Pool der nicht gewählten Themen leer
  const params = new URLSearchParams(location.search);
  const fakeDay = C.parseYmd(params.get("now") || "");
  const noFill = params.has("nofill");
  const now = () => {
    const n = C.wallClock(); // deutsche Zeit
    return fakeDay ? new Date(fakeDay.getFullYear(), fakeDay.getMonth(), fakeDay.getDate(), n.getHours(), n.getMinutes()) : n;
  };

  // ---- Spielstand --------------------------------------------------------------------------------
  const fresh = () => ({ v: 1, player: null, uiLang: "de", group: null, pool: {}, rounds: {}, archive: [] });
  function load() {
    try { const s = JSON.parse(localStorage.getItem(KEY)); if (s && s.v === 1) return s; } catch {}
    return fresh();
  }
  let S = load();
  function save() {
    try { localStorage.setItem(KEY, JSON.stringify(S)); }
    catch { S.archive = []; try { localStorage.setItem(KEY, JSON.stringify(S)); } catch {} }
  }
  const newGroup = () => ({
    name: "", lang: S.uiLang, subs: C.ALL_SUBS.slice(), ready: false, seed: "g" + Math.random().toString(36).slice(2, 10),
    counts: { week: C.MODES.week.defaultCount, month: C.MODES.month.defaultCount, year: C.MODES.year.defaultCount },
  });

  const ui = { tab: "tips", mode: "week", open: new Set(), live: null, progress: {}, errors: {}, rankRound: {}, confirmReset: false, confirmRedraw: false, nameError: false, focus: null, setupError: "" };
  const fails = {};

  // ---- Ansicht und Modus stehen in der Adresse (#rank/month), damit Zurück-Taste und Lesezeichen funktionieren
  const TABS = ["tips", "rank", "group"];
  function readHash() {
    const [tab, mode] = location.hash.slice(1).split("/");
    if (TABS.includes(tab)) ui.tab = tab;
    if (C.MODE_IDS.includes(mode)) ui.mode = mode;
  }
  function writeHash(push) {
    if (!S.player || !S.group || !S.group.ready) return;
    const h = "#" + ui.tab + "/" + ui.mode;
    if (location.hash === h) return;
    try { history[push ? "pushState" : "replaceState"](null, "", h); } catch {}
  }

  // ---- kleine Helfer -----------------------------------------------------------------------------
  const t = (k, v) => I18N.t(S.uiLang, k, v);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const safeUrl = (u) => (/^https?:\/\//i.test(String(u || "")) ? String(u) : "");
  const num = (n) => new Intl.NumberFormat(S.uiLang).format(n);
  const locale = () => (S.uiLang === "en" ? "en-GB" : "de-DE");
  function fmtDay(day, weekday) {
    const d = typeof day === "string" ? C.parseYmd(day) : day;
    const opt = { day: "numeric", month: "long" };
    if (d.getFullYear() !== now().getFullYear()) opt.year = "numeric";
    if (weekday) opt.weekday = "long";
    return new Intl.DateTimeFormat(locale(), opt).format(d);
  }
  const monthName = (m) => new Intl.DateTimeFormat(locale(), { month: "long" }).format(new Date(2027, m - 1, 1));
  function roman(n) {
    const map = [[40, "XL"], [10, "X"], [9, "IX"], [5, "V"], [4, "IV"], [1, "I"]];
    let s = "";
    for (const [v, r] of map) while (n >= v) { s += r; n -= v; }
    return s;
  }
  function roundTitle(p, short) {
    if (p.mode === "week") return t(short ? "shortWeek" : "roundWeek", { n: p.num });
    if (p.mode === "month") return t("roundMonth", { month: monthName(p.num), year: p.year });
    return short ? String(p.num) : t("roundYear", { n: p.num });
  }
  function leftText(until) {
    const ms = Math.max(0, until - now());
    const d = Math.floor(ms / 864e5), h = Math.floor((ms % 864e5) / 36e5), m = Math.floor((ms % 36e5) / 6e4);
    if (d >= 1) return t(d === 1 ? "left_d" : "left_dd", { d, h });
    if (h >= 1) return t("left_h", { h, m });
    return t("left_m", { m: Math.max(1, m) });
  }
  // Mondphase: der helle Anteil ist die Wahrscheinlichkeit für „Ja“
  function moon(prob, size) {
    const r = 20, f = prob / 100, rx = (r * Math.abs(1 - 2 * f)).toFixed(2);
    const d = `M0,-${r} A${r},${r} 0 0,1 0,${r} A${rx},${r} 0 0,${f < 0.5 ? 0 : 1} 0,-${r}Z`;
    return `<svg class="moon" viewBox="-22 -22 44 44" width="${size}" height="${size}" aria-hidden="true"><circle r="${r}" class="moon-dark"/><path d="${d}" class="moon-lit"/><circle r="${r}" class="moon-rim"/></svg>`;
  }

  const players = () => [{ id: "me", name: S.player.name, me: true }, ...C.BOTS.map((b) => ({ id: b.id, name: b.name, bot: b }))];
  const botNote = (b) => t(b.strategy === "favorite" ? "botFavorite" : b.strategy === "outsider" ? "botOutsider" : "botCoin");
  const outcomesOf = (r) => (r.sim ? r.sim.outcomes : Object.fromEntries(Object.entries(r.outcomes).map(([id, o]) => [id, o.o])));
  function phase(r) {
    if (r.sim) return "done";
    if (C.tipWindowOpen(C.periodById(r.id), now())) return "open";
    return r.events.every((e) => r.outcomes[e.id]) ? "done" : "running";
  }
  const roundsOf = (mode) => Object.values(S.rounds).filter((r) => r.mode === mode).sort((a, b) => C.periodById(b.id).start.localeCompare(C.periodById(a.id).start));

  // ---- Orakel: Pool füllen, ziehen, auflösen -------------------------------------------------------
  const ask = (prompt, system) => AI.ask(prompt, { system, provider: PROVIDER, max_tokens: 6000 });

  async function parallel(items, limit, fn) {
    const queue = items.slice();
    await Promise.all(Array.from({ length: Math.min(limit, queue.length) }, async () => { while (queue.length) await fn(queue.shift()); }));
  }

  function archive(headlines, sub) {
    const known = new Set(S.archive.map((a) => a.sub + "|" + a.t));
    for (const h of headlines) {
      const k = sub + "|" + h.title;
      if (!known.has(k)) { known.add(k); S.archive.push({ t: h.title, u: h.url, d: h.date, s: h.src, sub }); }
    }
    const oldest = C.ymd(C.addDays(now(), -60));
    S.archive = S.archive.filter((a) => !a.d || a.d >= oldest).slice(-2000);
  }

  async function fillPool(p, subs, mode, background) {
    const lang = S.group.lang, key = p.id + "|" + lang;
    const pool = (S.pool[key] = S.pool[key] || { subs: {} });
    const todo = subs.filter((s) => !pool.subs[s] && (fails[key + s] || 0) < 2);
    if (!todo.length) return;
    ui.progress[mode] = { done: subs.length - todo.length, total: subs.length, background: !!background };
    render();
    await parallel(todo, 5, async (sub) => {
      try {
        const n = now();
        const headlines = await Feeds.forSub(sub, n);
        archive(headlines, sub);
        const { events, stats } = await Oracle.generateSub({ ask, lang, period: p, sub, headlines, count: C.MODES[mode].perSub, now: n });
        if (stats.checkFailed) throw new Error(stats.checkFailed);
        pool.subs[sub] = { events, at: Date.now() };
        save();
      } catch (e) {
        fails[key + sub] = (fails[key + sub] || 0) + 1;
        ui.errors.ai = String(e.message || e); console.warn("Orakel:", e);
      }
      if (ui.progress[mode]) ui.progress[mode].done++;
      render();
    });
    delete ui.progress[mode];
  }
  const poolEvents = (roundId, lang) => Object.values((S.pool[roundId + "|" + lang] || { subs: {} }).subs).flatMap((x) => x.events);

  async function ensureRound(mode) {
    const p = C.openPeriod(mode, now()), g = S.group;
    const have = S.rounds[p.id];
    if (have && !(have.demo && ui.live)) return;
    let pool, demo = false;
    if (ui.live) {
      delete ui.errors[mode];
      await fillPool(p, g.subs, mode, false);
      pool = poolEvents(p.id, g.lang).filter((e) => g.subs.includes(e.sub));
      if (!pool.length) { ui.errors[mode] = true; return; }
    } else {
      demo = true;
      pool = Demo.events(p, g.lang);
      if (pool.some((e) => g.subs.includes(e.sub))) pool = pool.filter((e) => g.subs.includes(e.sub));
    }
    const subs = [...new Set(pool.map((e) => e.sub))];
    const ids = C.drawEvents(pool, subs, g.counts[mode], g.seed + p.id);
    const events = ids.map((id) => pool.find((e) => e.id === id)).sort((a, b) => a.deadline.localeCompare(b.deadline));
    const tips = { me: {} };
    for (const b of C.BOTS) tips[b.id] = Object.fromEntries(events.map((e) => [e.id, C.botTip(b, e)]));
    S.rounds[p.id] = { id: p.id, mode, lang: g.lang, demo, events, tips, outcomes: {}, tries: {}, sim: null, drawnAt: Date.now() };
    save();
    render();
  }

  async function resolveDue() {
    const n = now(), today = C.ymd(n), jobs = [];
    for (const r of Object.values(S.rounds)) {
      const p = C.periodById(r.id);
      if (C.tipWindowOpen(p, n)) continue;
      for (const ev of r.events) {
        if (r.outcomes[ev.id] || !C.isDue(ev, n)) continue;
        if (r.demo) { if (C.isExpired(ev, n)) r.outcomes[ev.id] = { o: "void" }; continue; }
        if (ui.live && r.tries[ev.id] !== today) jobs.push({ r, ev, p });
      }
    }
    await parallel(jobs, 3, async ({ r, ev, p }) => {
      try {
        const evidence = await Oracle.gatherEvidence({ event: ev, period: p, feeds: Feeds, archive: S.archive, now: n });
        const res = await Oracle.resolveEvent({ ask, event: ev, evidence, now: n, lang: r.lang });
        r.tries[ev.id] = today;
        if (res.outcome !== "unknown") r.outcomes[ev.id] = { o: res.outcome, title: res.evidence.title, url: res.evidence.url, src: res.evidence.src, why: res.explanation };
        else if (C.isExpired(ev, n)) r.outcomes[ev.id] = { o: "void" }; // ohne Beleg keine Punkte
      } catch (e) { ui.errors.ai = String(e.message || e); console.warn("Orakel:", e); }
      save();
      render();
    });
    save();
  }

  function prune() {
    const limit = C.ymd(C.addDays(now(), -7));
    for (const key of Object.keys(S.pool)) if (C.periodById(key.split("|")[0]).end < limit) delete S.pool[key];
    save();
  }

  let busy = false, again = false, lastRun = 0;
  async function engine() {
    if (!S.player || !S.group || !S.group.ready) return;
    if (busy) { again = true; return; }
    busy = true; lastRun = Date.now();
    try {
      ui.live = await AI.available(PROVIDER);
      delete ui.errors.ai;
      if (ui.live && ui.refill) {
        // nach „Erneut versuchen“: fehlende Themen nachholen; noch ungetippte offene Runden neu ziehen
        ui.refill = false;
        for (const mode of C.MODE_IDS) {
          const p = C.openPeriod(mode, now()), r = S.rounds[p.id];
          if (!r || r.demo) continue;
          await fillPool(p, S.group.subs, mode, false);
          const have = new Set(r.events.map((e) => e.sub));
          const more = poolEvents(p.id, S.group.lang).some((e) => S.group.subs.includes(e.sub) && !have.has(e.sub));
          if (more && !Object.keys(r.tips.me).length) delete S.rounds[p.id];
        }
      }
      for (const mode of C.MODE_IDS) await ensureRound(mode);
      await resolveDue();
      if (ui.live && !noFill) for (const mode of C.MODE_IDS) await fillPool(C.openPeriod(mode, now()), C.ALL_SUBS, mode, true);
      prune();
    } catch (e) {
      console.error(e);
      ui.errors.ai = String(e.message || e); console.warn("Orakel:", e);
    } finally {
      busy = false;
      render();
      if (again) { again = false; engine(); }
    }
  }

  // ---- Ansichten -----------------------------------------------------------------------------------
  const skip = () => `<a class="skip" href="#main" data-act="skip">${esc(t("skip"))}</a>`;
  const header = () => `
    ${skip()}
    <header class="top">
      <h1 class="wordmark">Nostradamus</h1>
      <div class="lang" role="group" aria-label="${esc(t("menuLang"))}">
        ${["de", "en"].map((l) => `<button data-act="uilang" data-lang="${l}" data-fk="ui-${l}" aria-pressed="${S.uiLang === l}">${l.toUpperCase()}</button>`).join("")}
      </div>
    </header>`;

  const modeTabs = () => `
    <div class="modes" role="tablist" aria-label="${esc(t("modesLabel"))}">
      ${C.MODE_IDS.map((m) => `<button role="tab" id="tab-${m}" aria-controls="mode-panel" tabindex="${ui.mode === m ? 0 : -1}" data-act="mode" data-mode="${m}" data-fk="mode-${m}" aria-selected="${ui.mode === m}">${esc(t(m))}</button>`).join("")}
    </div>`;
  const panel = (html) => `<div role="tabpanel" id="mode-panel" aria-labelledby="tab-${ui.mode}">${html}</div>`;

  function welcome() {
    return `
      ${skip()}
      <main id="main" tabindex="-1" class="wrap welcome">
        <div class="welcome-moon">${moon(38, 150)}</div>
        <h1 class="wordmark big">Nostradamus</h1>
        <p class="lead">${esc(t("tagline"))}</p>
        <form data-form="welcome" class="stack">
          <label for="name">${esc(t("yourName"))}</label>
          <input id="name" name="name" maxlength="24" autocomplete="given-name" spellcheck="false" required${ui.nameError ? ` aria-invalid="true" aria-describedby="name-err"` : ""}>
          ${ui.nameError ? `<p class="error" id="name-err" role="alert">${esc(t("needName"))}</p>` : ""}
          <button class="primary" type="submit">${esc(t("next"))}</button>
        </form>
        <div class="lang center" role="group" aria-label="${esc(t("menuLang"))}">
          ${["de", "en"].map((l) => `<button data-act="uilang" data-lang="${l}" aria-pressed="${S.uiLang === l}">${l.toUpperCase()}</button>`).join("")}
        </div>
      </main>`;
  }

  function groupForm() {
    const g = S.group;
    const cats = C.CATEGORIES.map((c) => {
      const on = c.subs.filter((s) => g.subs.includes(s)).length;
      return `
        <fieldset class="cat">
          <legend>${esc(t("cat_" + c.id))}
            <button type="button" class="link" data-act="cat-toggle" data-cat="${c.id}" data-fk="cat-${c.id}">${esc(t(on === c.subs.length ? "none" : "all"))}</button>
          </legend>
          <div class="chips">
            ${c.subs.map((s) => `<label class="chip"><input type="checkbox" data-field="sub" value="${s}" data-fk="sub-${s}" ${g.subs.includes(s) ? "checked" : ""}><span>${esc(t(s))}</span></label>`).join("")}
          </div>
        </fieldset>`;
    }).join("");
    const counts = C.MODE_IDS.map((m) => `
      <label class="count">
        <span id="count-${m}">${esc(t("countLine", { mode: t(m), n: g.counts[m] }))}</span>
        <input type="range" min="1" max="${C.MODES[m].maxEvents}" value="${g.counts[m]}" data-field="count" data-mode="${m}" data-fk="count-${m}">
      </label>`).join("");
    return `
      <label for="gname">${esc(t("groupName"))}</label>
      <input id="gname" name="gname" autocomplete="off" data-field="gname" data-fk="gname" maxlength="30" value="${esc(g.name)}" placeholder="${esc(t("groupDefault"))}…">
      <fieldset class="plain">
        <legend>${esc(t("eventLang"))}</legend>
        <div class="chips">
          ${["de", "en"].map((l) => `<label class="chip"><input type="radio" name="glang" data-field="glang" value="${l}" data-fk="glang-${l}" ${g.lang === l ? "checked" : ""}><span>${esc(t(l === "de" ? "langDe" : "langEn"))}</span></label>`).join("")}
        </div>
      </fieldset>
      <h3>${esc(t("topics"))}</h3>
      <p class="hint">${esc(t("topicsHint"))}</p>
      ${cats}
      <h3>${esc(t("counts"))}</h3>
      ${counts}`;
  }

  function setup() {
    return `
      ${header()}
      <main id="main" tabindex="-1" class="wrap">
        <h2 class="page-title">${esc(t("setupTitle"))}</h2>
        <div class="stack">${groupForm()}</div>
        ${ui.setupError ? `<p class="error" role="alert">${esc(ui.setupError)}</p>` : ""}
        <button class="primary wide" data-act="start" data-fk="start">${esc(t("ask"))}</button>
      </main>`;
  }

  function prophecy(r, ev, i, ph) {
    const out = outcomesOf(r)[ev.id], info = r.sim ? null : r.outcomes[ev.id];
    const my = r.tips.me[ev.id];
    const openKey = r.id + "#" + ev.id, isOpen = ui.open.has(openKey);
    let action;
    if (ph === "open") {
      action = `<div class="choice">
        ${["yes", "no"].map((side) => `
          <button class="pick ${side}" data-act="tip" data-round="${esc(r.id)}" data-ev="${esc(ev.id)}" data-side="${side}" data-fk="tip-${esc(ev.id)}-${side}" aria-pressed="${my === side}">
            <span class="pick-side">${esc(t(side))}</span><span class="pick-pts">${esc(t("pts", { p: num(C.points(ev.prob, side)) }))}</span>
          </button>`).join("")}
      </div>`;
    } else {
      const names = (side) => players().filter((pl) => r.tips[pl.id] && r.tips[pl.id][ev.id] === side).map((pl) => (pl.me ? `<strong>${esc(t("you"))}</strong>` : esc(pl.name))).join(", ") || esc(t("nobody"));
      let verdict, cls = "pending";
      if (out === "yes" || out === "no") { verdict = t(out === "yes" ? "outYes" : "outNo"); cls = out; }
      else if (out === "void") { verdict = t("outVoid"); cls = "void"; }
      else verdict = C.isDue(ev, now()) ? t("outSearching") : t("outOpen", { day: fmtDay(ev.deadline) });
      let mine = "";
      if (out === "yes" || out === "no") mine = !my ? t("notTipped") : my === out ? t("gained", { p: num(C.points(ev.prob, my)) }) : t("missed");
      const link = info && safeUrl(info.url) ? `<p class="evidence">${esc(t("evidence"))} <a href="${esc(safeUrl(info.url))}" target="_blank" rel="noopener noreferrer">${esc(info.src)}: ${esc(info.title)}</a></p>` : "";
      action = `
        <p class="verdict ${cls}">${esc(verdict)}${r.sim && out ? ` <span class="tag">${esc(t("testMark"))}</span>` : ""}${mine ? ` <span class="mine ${my && my === out ? "hit" : ""}">${esc(mine)}</span>` : ""}</p>
        ${link}
        <p class="tips"><span>${esc(t("tipsYes"))} ${names("yes")}</span><span>${esc(t("tipsNo"))} ${names("no")}</span></p>`;
    }
    const src = safeUrl(ev.sourceUrl) ? `<p>${esc(t("source"))} <a href="${esc(safeUrl(ev.sourceUrl))}" target="_blank" rel="noopener noreferrer">${esc(ev.sourceName)}: ${esc(ev.sourceTitle)}</a></p>` : "";
    return `
      <li class="prophecy">
        <span class="p-num">${roman(i + 1)}</span>
        <div class="p-body">
          <p class="p-text">${esc(ev.statement)}</p>
          <p class="p-meta">${esc(t("by", { sub: t(ev.sub), day: fmtDay(ev.deadline) }))}</p>
          ${action}
          <button class="link" data-act="why" data-key="${esc(openKey)}" data-fk="why-${esc(ev.id)}" aria-expanded="${isOpen}">${esc(t("why", { p: ev.prob }))}</button>
          ${isOpen ? `<div class="reason"><p>${esc(ev.rationale)}</p>${ev.criterion ? `<p>${esc(t("criterion"))} ${esc(ev.criterion)}</p>` : ""}${src}</div>` : ""}
        </div>
        <div class="p-moon" title="${ev.prob}&nbsp;%">${moon(ev.prob, 46)}<span>${ev.prob}&nbsp;%</span></div>
      </li>`;
  }

  function roundBlock(r) {
    const p = C.periodById(r.id), ph = phase(r);
    const tipped = r.events.filter((e) => r.tips.me[e.id]).length;
    let status;
    if (ph === "open") status = `<p class="status">${esc(t("tipUntil", { day: fmtDay(C.addDays(C.parseYmd(p.tipClose), -1), true), left: leftText(C.parseYmd(p.tipClose)) }))}</p><p class="status strong">${esc(t("tipped", { n: tipped, total: r.events.length }))}</p>`;
    else {
      const outs = outcomesOf(r), open = r.events.filter((e) => !outs[e.id]).length;
      const score = C.scoreRound(r.events, { me: r.tips.me }, outs).me;
      status = `<p class="status">${esc(open ? t("running", { open, total: r.events.length }) : t("done"))}</p><p class="status strong">${esc(t("yourPoints", { p: num(score.points) }))}</p>`;
    }
    return `
      <section class="round">
        <header class="round-head">
          <h2>${esc(roundTitle(p))}</h2>
          <p class="dates">${esc(t("range", { from: fmtDay(p.start), to: fmtDay(p.lastEventDay) }))}</p>
          ${status}
        </header>
        ${r.demo ? `<p class="banner">${esc(t("demoBanner"))}</p>` : ""}
        ${r.sim ? `<p class="banner test">${esc(t("testBanner"))} <button class="link" data-act="sim-end" data-round="${esc(r.id)}" data-fk="simend-${esc(r.id)}">${esc(t("testEnd"))}</button></p>` : ""}
        <ol class="prophecies">${r.events.map((ev, i) => prophecy(r, ev, i, ph)).join("")}</ol>
        ${ph === "open" ? `<div class="testbox"><button class="ghost" data-act="sim" data-round="${esc(r.id)}" data-fk="sim-${esc(r.id)}">${esc(t("testRun"))}</button><p class="hint">${esc(t("testRunHint"))}</p></div>` : ""}
      </section>`;
  }

  function working(mode) {
    const pr = ui.progress[mode];
    if (ui.errors[mode]) return `<section class="round"><p class="error" role="alert">${esc(t("errNoEvents"))}</p><button class="ghost" data-act="retry" data-fk="retry">${esc(t("retry"))}</button></section>`;
    const total = pr ? pr.total : S.group.subs.length, done = pr ? pr.done : 0;
    return `
      <section class="round oracle" aria-live="polite">
        <div class="stars" aria-hidden="true">${Array.from({ length: total }, (_, i) => `<i class="${i < done ? "lit" : ""}" style="--x:${(i * 37 + 11) % 100}%;--y:${(i * 53 + 23) % 100}%"></i>`).join("")}</div>
        <h2>${esc(t("oracleWorking"))}</h2>
        <p class="status">${esc(pr ? t("oracleProgress", { done, total }) : t("oracleWaiting"))}</p>
      </section>`;
  }

  function tipsView() {
    const openId = C.openPeriod(ui.mode, now()).id;
    const list = roundsOf(ui.mode);
    const current = list.find((r) => r.id === openId);
    const earlier = list.filter((r) => r.id !== openId);
    const bg = Object.entries(ui.progress).find(([, p]) => p.background);
    return modeTabs() + panel(`
      ${ui.errors.ai ? `<p class="error" role="alert">${esc(t("errAi"))} <button class="link" data-act="retry" data-fk="retry-ai">${esc(t("retry"))}</button></p>` : ""}
      ${current ? roundBlock(current) : working(ui.mode)}
      ${earlier.length ? `<h2 class="earlier">${esc(t("earlier"))}</h2>` : ""}
      ${earlier.map((r) => {
        const key = "round#" + r.id, isOpen = ui.open.has(key) || phase(r) === "running";
        return isOpen ? roundBlock(r) + (phase(r) === "running" ? "" : `<button class="link" data-act="why" data-key="${esc(key)}" data-fk="${esc(key)}">${esc(t("hide"))}</button>`)
          : `<p class="collapsed"><span>${esc(roundTitle(C.periodById(r.id)))}</span> <button class="link" data-act="why" data-key="${esc(key)}" data-fk="${esc(key)}">${esc(t("show"))}</button></p>`;
      }).join("")}
      ${bg ? `<p class="hint bg">${esc(t("poolFilling", { done: bg[1].done, total: bg[1].total }))}</p>` : ""}`);
  }

  function table(rows) {
    return `
      <table class="rank">
        <thead><tr><th>${esc(t("colRank"))}</th><th>${esc(t("colName"))}</th><th class="n">${esc(t("colHits"))}</th><th class="n">${esc(t("colPoints"))}</th></tr></thead>
        <tbody>
          ${C.rank(rows).map((x) => `
            <tr class="${x.me ? "me" : ""}">
              <td class="place">${x.rank}.</td>
              <td>${esc(x.name)}${x.bot ? `<small>${esc(botNote(x.bot))}</small>` : ""}</td>
              <td class="n">${x.hits}</td>
              <td class="n pts">${num(x.points)}</td>
            </tr>`).join("")}
        </tbody>
      </table>`;
  }
  const roundRows = (r) => {
    const sc = C.scoreRound(r.events, r.tips, outcomesOf(r));
    return players().map((pl) => ({ ...pl, points: sc[pl.id] ? sc[pl.id].points : 0, hits: sc[pl.id] ? sc[pl.id].hits : 0 }));
  };

  function rankView() {
    const scored = roundsOf(ui.mode).filter((r) => phase(r) !== "open");
    if (!scored.length) {
      const openR = S.rounds[C.openPeriod(ui.mode, now()).id];
      return modeTabs() + panel(`<section class="round"><p class="status">${esc(t("rankEmpty"))}</p>
        ${openR ? `<p class="status">${esc(t("rankTry"))}</p><button class="ghost" data-act="sim" data-round="${esc(openR.id)}" data-fk="sim-rank">${esc(t("testRun"))}</button>` : ""}</section>`);
    }
    const sel = scored.find((r) => r.id === ui.rankRound[ui.mode]) || scored[0];
    const p = C.periodById(sel.id);
    const sameYear = scored.filter((r) => C.periodById(r.id).year === p.year);
    const total = players().map((pl) => ({ ...pl, points: 0, hits: 0 }));
    for (const r of sameYear) for (const row of roundRows(r)) { const x = total.find((y) => y.id === row.id); x.points += row.points; x.hits += row.hits; }
    const finished = sameYear.filter((r) => phase(r) === "done");
    const winners = finished.map((r) => {
      const top = C.rank(roundRows(r)).filter((x) => x.rank === 1);
      return `<li>${esc(t("winnerLine", { round: roundTitle(C.periodById(r.id), true), name: top.map((x) => x.name).join(", "), p: num(top[0].points) }))}${r.sim ? ` <span class="tag">${esc(t("testMark"))}</span>` : ""}</li>`;
    }).join("");
    return modeTabs() + panel(`
      <section class="round">
        <header class="round-head">
          <h2>${esc(roundTitle(p))}${sel.sim ? ` <span class="tag">${esc(t("testMark"))}</span>` : ""}</h2>
          ${scored.length > 1 ? `<label class="picker">${esc(t("rankRound"))} <select data-field="rankround" data-fk="rankround">${scored.map((r) => `<option value="${esc(r.id)}" ${r.id === sel.id ? "selected" : ""}>${esc(roundTitle(C.periodById(r.id), true))}</option>`).join("")}</select></label>` : ""}
        </header>
        ${table(roundRows(sel))}
      </section>
      ${ui.mode === "year" ? "" : `<section class="round"><header class="round-head"><h2>${esc(t("yearTotal", { year: p.year }))}</h2><p class="dates">${esc(t("yearTotalHint", { year: p.year }))}</p></header>${table(total)}</section>`}
      <section class="round"><header class="round-head"><h2>${esc(t("winners"))}</h2></header>${winners ? `<ul class="winners">${winners}</ul>` : `<p class="status">${esc(t("noWinners"))}</p>`}</section>`);
  }

  function groupView() {
    return `
      <section class="round">
        <header class="round-head"><h2>${esc(S.group.name || t("groupDefault"))}</h2><p class="dates">${esc(t("appliesNext"))}</p></header>
        <div class="stack">${groupForm()}</div>
      </section>
      <section class="round">
        <header class="round-head"><h2>${esc(t("players"))}</h2></header>
        <ul class="people">
          <li><strong>${esc(S.player.name)}</strong><small>${esc(t("leader"))}</small></li>
          ${C.BOTS.map((b) => `<li>${esc(b.name)}<small>${esc(botNote(b))}</small></li>`).join("")}
        </ul>
      </section>
      <section class="round">
        <header class="round-head"><h2>${esc(t("tools"))}</h2></header>
        ${ui.confirmRedraw
          ? `<p class="error" role="alert">${esc(t("redrawConfirm"))}</p><button class="ghost danger" data-act="redraw-yes" data-fk="redraw-yes">${esc(t("redrawYes"))}</button> <button class="ghost" data-act="redraw-no" data-fk="redraw-no">${esc(t("cancel"))}</button>`
          : `<button class="ghost" data-act="redraw" data-fk="redraw">${esc(t("redraw"))}</button><p class="hint">${esc(t("redrawHint"))}</p>`}
        ${ui.confirmReset
          ? `<p class="error" role="alert">${esc(t("resetConfirm"))}</p><button class="ghost danger" data-act="reset-yes" data-fk="reset-yes">${esc(t("resetYes"))}</button> <button class="ghost" data-act="reset-no" data-fk="reset-no">${esc(t("cancel"))}</button>`
          : `<button class="ghost" data-act="reset" data-fk="reset">${esc(t("reset"))}</button><p class="hint">${esc(t("resetHint"))}</p>`}
        <p class="hint">${esc(ui.live === false ? t("aiOff") : ui.live ? t("aiOn") : "")} ${esc(t("sources"))}</p>
      </section>`;
  }

  function main() {
    const tabs = [["tips", "navTips"], ["rank", "navRank"], ["group", "navGroup"]];
    return `
      ${header()}
      <main id="main" tabindex="-1" class="wrap">${ui.tab === "tips" ? tipsView() : ui.tab === "rank" ? rankView() : groupView()}</main>
      <nav class="bottom">
        ${tabs.map(([id, label]) => `<button data-act="tab" data-tab="${id}" data-fk="tab-${id}" aria-current="${ui.tab === id ? "page" : "false"}">${esc(t(label))}</button>`).join("")}
      </nav>`;
  }

  // force: nach einer bewussten Bedienung immer neu zeichnen; sonst nie mitten in einer Eingabe oder offenen Auswahl
  function render(force) {
    const active = document.activeElement;
    const editing = active && ((active.tagName === "INPUT" && (active.type === "text" || active.type === "range")) || active.tagName === "SELECT");
    if (editing && !force) {
      pending = true;
      return;
    }
    pending = false;
    const fk = ui.focus || (active && active.dataset ? active.dataset.fk : null);
    ui.focus = null;
    document.documentElement.lang = S.uiLang;
    app.innerHTML = !S.player ? welcome() : !S.group || !S.group.ready ? setup() : main();
    if (fk) { const el = app.querySelector(`[data-fk="${CSS.escape(fk)}"]`); if (el) el.focus({ preventScroll: true }); }
    writeHash(false);
  }
  let pending = false;

  // ---- Bedienung -------------------------------------------------------------------------------------
  const actions = {
    uilang(d) { S.uiLang = d.lang; save(); },
    tab(d) { ui.tab = d.tab; writeHash(true); window.scrollTo(0, 0); },
    mode(d) { ui.mode = d.mode; writeHash(true); },
    why(d) { ui.open.has(d.key) ? ui.open.delete(d.key) : ui.open.add(d.key); },
    tip(d) {
      const r = S.rounds[d.round];
      if (!r || phase(r) !== "open") return;
      if (r.tips.me[d.ev] === d.side) delete r.tips.me[d.ev]; else r.tips.me[d.ev] = d.side;
      save();
    },
    sim(d) { const r = S.rounds[d.round]; if (r) { r.sim = { outcomes: C.simulateOutcomes(r.events, r.id + Date.now()) }; save(); ui.mode = r.mode; ui.tab = "tips"; window.scrollTo(0, 0); } },
    "sim-end"(d) { const r = S.rounds[d.round]; if (r) { r.sim = null; save(); } },
    "cat-toggle"(d) {
      const cat = C.CATEGORIES.find((c) => c.id === d.cat), g = S.group;
      const allOn = cat.subs.every((s) => g.subs.includes(s));
      g.subs = allOn ? g.subs.filter((s) => !cat.subs.includes(s)) : [...new Set([...g.subs, ...cat.subs])];
      save();
    },
    start() {
      if (!S.group.subs.length) { ui.setupError = t("needTopic"); return; }
      ui.setupError = ""; S.group.ready = true; save(); engine();
    },
    retry() { for (const k of Object.keys(fails)) delete fails[k]; ui.errors = {}; ui.refill = true; engine(); },
    redraw() { ui.confirmRedraw = true; ui.focus = "redraw-no"; },
    "redraw-no"() { ui.confirmRedraw = false; ui.focus = "redraw"; },
    "redraw-yes"() {
      ui.confirmRedraw = false;
      for (const mode of C.MODE_IDS) delete S.rounds[C.openPeriod(mode, now()).id];
      for (const k of Object.keys(fails)) delete fails[k];
      save(); ui.tab = "tips"; engine();
    },
    reset() { ui.confirmReset = true; ui.focus = "reset-no"; },
    "reset-no"() { ui.confirmReset = false; ui.focus = "reset"; },
    "reset-yes"() { localStorage.removeItem(KEY); S = fresh(); ui.confirmReset = false; ui.confirmRedraw = false; ui.tab = "tips"; ui.errors = {}; ui.open.clear(); },
  };

  app.addEventListener("click", (e) => {
    const el = e.target.closest("[data-act]");
    if (el && el.dataset.act === "skip") { e.preventDefault(); const m = document.getElementById("main"); if (m) m.focus(); return; }
    if (!el || !actions[el.dataset.act]) return;
    actions[el.dataset.act](el.dataset);
    render(true);
  });
  // Reiter Woche/Monat/Jahr: Pfeiltasten, Pos1 und Ende wechseln den Reiter
  app.addEventListener("keydown", (e) => {
    if (!e.target.closest || !e.target.closest('[role="tab"]')) return;
    const i = C.MODE_IDS.indexOf(ui.mode), n = C.MODE_IDS.length;
    const next = { ArrowRight: (i + 1) % n, ArrowLeft: (i + n - 1) % n, Home: 0, End: n - 1 }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    actions.mode({ mode: C.MODE_IDS[next] });
    render(true);
    const tab = document.getElementById("tab-" + ui.mode);
    if (tab) tab.focus();
  });
  app.addEventListener("submit", (e) => {
    e.preventDefault();
    const name = new FormData(e.target).get("name").toString().trim();
    if (!name) { ui.nameError = true; render(true); const f = document.getElementById("name"); if (f) f.focus(); return; }
    ui.nameError = false;
    S.player = { id: "me", name };
    S.group = newGroup();
    save();
    document.activeElement && document.activeElement.blur();
    render();
  });
  app.addEventListener("input", (e) => {
    const el = e.target, f = el.dataset.field, g = S.group;
    if (!f || !g) return;
    if (f === "gname") g.name = el.value.trim();
    if (f === "count") {
      g.counts[el.dataset.mode] = Math.min(C.MODES[el.dataset.mode].maxEvents, Math.max(1, +el.value));
      const out = document.getElementById("count-" + el.dataset.mode);
      if (out) out.textContent = t("countLine", { mode: t(el.dataset.mode), n: g.counts[el.dataset.mode] });
    }
    save();
  });
  app.addEventListener("change", (e) => {
    const el = e.target, f = el.dataset.field, g = S.group;
    if (!f) return;
    if (f === "sub") g.subs = el.checked ? [...new Set([...g.subs, el.value])] : g.subs.filter((s) => s !== el.value);
    if (f === "glang") g.lang = el.value;
    if (f === "rankround") ui.rankRound[ui.mode] = el.value;
    save();
    if (f !== "gname" && f !== "count") render(true); // Fokus bleibt auf dem bedienten Feld
  });
  app.addEventListener("focusout", () => { if (pending) setTimeout(render, 0); });

  // jede Minute: Countdown auffrischen; regelmäßig nach neuen Runden und fälligen Auflösungen sehen
  setInterval(() => {
    render();
    if (Date.now() - lastRun > 20 * 60 * 1000 || C.MODE_IDS.some((m) => S.group && S.group.ready && !S.rounds[C.openPeriod(m, now()).id] && !busy)) engine();
  }, 60 * 1000);

  window.addEventListener("popstate", () => { readHash(); render(true); });

  readHash();
  render();
  engine();
})();
