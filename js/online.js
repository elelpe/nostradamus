// Nostradamus – Spielseite der Online-Fassung: Konto mit persönlichem Code, Gruppen, Einladungen, Tipps, Ranglisten.
// Hier läuft keine KI. Weissagungen und Ergebnisse kommen fertig aus der Datenbank.
(() => {
  "use strict";
  const C = Core;
  const KEY = "nostradamus.online.v1";
  const app = document.getElementById("app");
  const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

  // ---- auf diesem Gerät gemerkt: Code, Menüsprache, zuletzt geöffnete Gruppe ------------------------
  let L = { code: "", uiLang: "de", groupId: "" };
  try { Object.assign(L, JSON.parse(localStorage.getItem(KEY)) || {}); } catch {}
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(L)); } catch {} };

  let me = null; // { id, name, groups }
  let G = null;  // Stand der geöffneten Gruppe
  const ui = { tab: "tips", mode: "week", open: new Set(), rankRound: {}, screen: "", signin: false, newCode: false, showCode: false,
    confirm: "", error: "", flash: "", busy: false, invite: "", newG: null, editG: null, loadError: false, focus: null, moreOpen: false, tipError: null };

  // ---- Ansicht und Modus stehen in der Adresse (#rank/month), damit Zurück-Taste und Lesezeichen funktionieren.
  // Einladungslinks (#join-…) bleiben davon unberührt; boot() wertet sie vorher aus.
  const TABS = ["tips", "rank", "group"];
  let onMain = false; // true, solange die Spielansicht mit Reitern gezeigt wird
  function readHash() {
    const [tab, mode] = location.hash.slice(1).split("/");
    if (TABS.includes(tab)) ui.tab = tab;
    if (C.MODE_IDS.includes(mode)) ui.mode = mode;
  }
  function writeHash(push) {
    if (!onMain) return;
    const h = "#" + ui.tab + "/" + ui.mode;
    if (location.hash === h) return;
    try { history[push ? "pushState" : "replaceState"](null, "", h); } catch {}
  }

  // ---- kleine Helfer ---------------------------------------------------------------------------------
  const t = (k, v) => I18N.t(L.uiLang, k, v);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const safeUrl = (u) => (/^https:\/\//i.test(String(u || "")) ? String(u) : "");
  const host = (u) => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch { return ""; } };
  const num = (n) => new Intl.NumberFormat(L.uiLang).format(n);
  const locale = () => (L.uiLang === "en" ? "en-GB" : "de-DE");
  const now = () => C.wallClock(); // deutsche Zeit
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
  function leftText(untilMs) {
    const ms = Math.max(0, untilMs - Date.now());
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
  function newCode() {
    const b = crypto.getRandomValues(new Uint8Array(16));
    return Array.from(b, (x) => ALPHABET[x % 32]).join("");
  }
  const showCode = (c) => c.replace(/(.{4})(?=.)/g, "$1-");
  const cleanCode = (s) => String(s || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  const inviteLink = (code) => location.origin + location.pathname + "#join-" + code;
  const countLine = (m, n) => t(n === 1 ? "countLine1" : "countLine", { mode: t(m), n });
  const newDraft = () => ({ name: "", lang: L.uiLang, subs: C.ALL_SUBS.slice(), bots: false,
    counts: { week: C.MODES.week.defaultCount, month: C.MODES.month.defaultCount, year: C.MODES.year.defaultCount } });

  // ---- Daten der Gruppe aufbereiten --------------------------------------------------------------------
  const isLeader = () => G && G.group.leader === G.me;
  const players = () => [
    ...G.members.map((m) => ({ id: m.id, name: m.name, me: m.id === G.me, leader: m.leader })),
    ...(G.group.bots ? C.BOTS.map((b) => ({ id: b.id, name: b.name, bot: b })) : []),
  ];
  const botNote = (b) => t(b.strategy === "favorite" ? "botFavorite" : b.strategy === "outsider" ? "botOutsider" : "botCoin");
  const outcomesOf = (r) => Object.fromEntries(Object.entries(r.outcomes).map(([id, o]) => [id, o.o]));
  const phase = (r) => (r.open ? "open" : r.events.every((e) => r.outcomes[e.id]) ? "done" : "running");
  const roundsOf = (mode) => G.rounds.filter((r) => r.mode === mode);
  function prepare(state) {
    for (const r of state.rounds) {
      r.tips = r.tips || {};
      if (state.group.bots && !r.open) for (const b of C.BOTS) r.tips[b.id] = Object.fromEntries(r.events.map((e) => [e.id, C.botTip(b, e)]));
    }
    return state;
  }
  // Punkte einer gewerteten Runde je Spieler; Testgegner werden aus den Ereignissen nachgerechnet
  function scoreRows(sc) {
    const events = (sc.ev || []).map(([id, prob]) => ({ id, prob }));
    const outcomes = Object.fromEntries((sc.ev || []).filter((e) => e[2]).map(([id, , o]) => [id, o]));
    return players().map((pl) => {
      if (pl.bot) {
        const s = C.scoreRound(events, { b: Object.fromEntries(events.map((e) => [e.id, C.botTip(pl.bot, e)])) }, outcomes).b;
        return { ...pl, points: s.points, hits: s.hits };
      }
      const row = sc.rows[pl.id] || [0, 0];
      return { ...pl, points: row[0], hits: row[1] };
    });
  }

  // ---- Laden ---------------------------------------------------------------------------------------------
  const errText = (e) => { const k = "err_" + (e && e.code ? e.code : "net"), s = t(k); return s === k ? t("err_server") : s; };
  const loadFail = (e) => (e && e.code === "net" ? "net" : "server");
  async function loadMe() {
    try {
      me = await Api.rpc("nd_me", { p_code: L.code });
      ui.loadError = false;
    } catch (e) {
      if (e.code === "ND_AUTH") { L.code = ""; L.groupId = ""; save(); ui.error = errText(e); } else ui.loadError = loadFail(e);
      me = null;
    }
  }
  async function loadGroup(id, round) {
    try {
      const st = prepare(await Api.rpc("nd_group_state", { p_code: L.code, p_group: id, ...(round ? { p_round: round } : {}) }));
      const changed = !G || G.group.id !== st.group.id;
      G = st;
      if (changed || !ui.editG) ui.editG = JSON.parse(JSON.stringify(st.group));
      L.groupId = id; save();
      ui.loadError = false;
      lastLoad = Date.now();
    } catch (e) {
      if (e.code === "ND_NOT_MEMBER") { G = null; L.groupId = ""; save(); await loadMe(); }
      else if (e.code === "ND_AUTH") { L.code = ""; L.groupId = ""; save(); me = null; G = null; ui.error = errText(e); } // Code gilt nicht mehr: zurück zur Anmeldung
      else ui.loadError = loadFail(e);
    }
  }
  let lastLoad = 0;
  let tipChain = Promise.resolve(), tipsInFlight = 0; // Tipps gehen der Reihe nach zur Datenbank
  async function boot() {
    const m = /^#join-([A-Za-z0-9]{8})$/.exec(location.hash);
    if (m) { ui.invite = m[1].toUpperCase(); history.replaceState(null, "", location.pathname + location.search); }
    else readHash();
    render();
    if (!Api.ready() || !L.code) return;
    await loadMe();
    if (me) await enter();
    render();
  }
  // nach Anmeldung: offene Einladung annehmen, dann die zuletzt geöffnete Gruppe laden
  async function enter() {
    if (ui.invite) {
      try { const g = await Api.rpc("nd_join_group", { p_code: L.code, p_invite: ui.invite }); L.groupId = g.id; me = await Api.rpc("nd_me", { p_code: L.code }); }
      catch (e) { ui.error = errText(e); }
      ui.invite = "";
    }
    if (me.groups.length) await loadGroup((me.groups.find((g) => g.id === L.groupId) || me.groups[0]).id);
  }
  async function refresh() {
    if (!me || !G || ui.busy || tipsInFlight || document.hidden) return;
    const round = [...ui.open].map((k) => k.replace(/^round#/, "")).find((id) => /^(week|month|year):/.test(id) && !G.rounds.some((r) => r.id === id));
    await loadGroup(G.group.id, round);
    render();
  }

  // ---- Ansichten -----------------------------------------------------------------------------------------
  const langButtons = (cls) => `
    <div class="lang ${cls || ""}" role="group" aria-label="${esc(t("menuLang"))}">
      ${["de", "en"].map((l) => `<button data-act="uilang" data-lang="${l}" data-fk="ui-${l}" aria-pressed="${L.uiLang === l}">${l.toUpperCase()}</button>`).join("")}
    </div>`;
  const skip = () => `<a class="skip" href="#main" data-act="skip">${esc(t("skip"))}</a>`;
  const header = () => `${skip()}<header class="top"><h1 class="wordmark">Nostradamus</h1>${langButtons()}</header>`;
  const errorLine = () => (ui.error ? `<p class="error" role="alert">${esc(ui.error)}</p>` : "");
  const modeTabs = () => `
    <div class="modes" role="tablist" aria-label="${esc(t("modesLabel"))}">
      ${C.MODE_IDS.map((m) => `<button role="tab" id="tab-${m}" aria-controls="mode-panel" tabindex="${ui.mode === m ? 0 : -1}" data-act="mode" data-mode="${m}" data-fk="mode-${m}" aria-selected="${ui.mode === m}">${esc(t(m))}</button>`).join("")}
    </div>`;
  // Am Seitenende: direkt zu den Tipps der anderen Runden, ohne nach oben zu scrollen
  const modeJump = () => `
    <nav class="mode-jump" aria-label="${esc(t("jumpLabel"))}">
      <span>${esc(t("jumpLabel"))}</span>
      ${C.MODE_IDS.filter((m) => m !== ui.mode).map((m) => `<button class="ghost" data-act="mode-jump" data-mode="${m}" data-fk="jump-${m}">${esc(t(m))}</button>`).join("")}
    </nav>`;
  const panel = (html) => `<div role="tabpanel" id="mode-panel" aria-labelledby="tab-${ui.mode}">${html}</div>`;

  function plain(text, extra) {
    return `${skip()}<main id="main" tabindex="-1" class="wrap welcome"><div class="welcome-moon">${moon(38, 150)}</div><h1 class="wordmark big">Nostradamus</h1><p class="lead">${esc(text)}</p>${extra || ""}</main>`;
  }

  function welcome() {
    const form = ui.signin
      ? `<form data-form="signin" class="stack">
          <label for="code">${esc(t("codeLabel"))}</label>
          <input id="code" name="code" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="XXXX-XXXX-XXXX-XXXX" required>
          ${errorLine()}
          <button class="primary" type="submit">${esc(t("signIn"))}</button>
          <button class="link" type="button" data-act="signin-toggle">${esc(t("back"))}</button>
        </form>`
      : `<form data-form="register" class="stack">
          <label for="name">${esc(t("yourName"))}</label>
          <input id="name" name="name" maxlength="24" autocomplete="given-name" spellcheck="false" required${ui.error ? ` aria-invalid="true"` : ""}>
          ${errorLine()}
          <button class="primary" type="submit">${esc(t("joinGame"))}</button>
          <button class="link" type="button" data-act="signin-toggle">${esc(t("haveCode"))}</button>
        </form>`;
    return `
      ${skip()}
      <main id="main" tabindex="-1" class="wrap welcome">
        <div class="welcome-moon">${moon(38, 150)}</div>
        <h1 class="wordmark big">Nostradamus</h1>
        <p class="lead">${esc(t(ui.invite && !ui.signin ? "invited" : "tagline"))}</p>
        ${form}
        ${langButtons("center")}
      </main>`;
  }

  const codeBox = (text, key) => `
    <p class="codebox"><code>${esc(text)}</code>
      <button class="link" type="button" data-act="copy" data-text="${esc(text)}" data-key="${key}" data-fk="copy-${key}">${esc(ui.flash === key ? t("copied") : ui.flash === key + "!" ? t("copyManual") : t("copy_" + key))}</button></p>`;

  function codeScreen() {
    return `${header()}
      <main id="main" tabindex="-1" class="wrap">
        <h2 class="page-title">${esc(t("codeTitle"))}</h2>
        ${codeBox(showCode(L.code), "code")}
        <p class="hint">${esc(t("codeHint"))}</p>
        <button class="primary wide" data-act="code-done" data-fk="code-done">${esc(t("codeDone"))}</button>
      </main>`;
  }

  function groupForm(g, which) {
    const cats = C.CATEGORIES.map((c) => {
      const on = c.subs.filter((s) => g.subs.includes(s)).length;
      return `
        <fieldset class="cat">
          <legend>${esc(t("cat_" + c.id))}
            <button type="button" class="link" data-act="cat-toggle" data-cat="${c.id}" data-fk="${which}-cat-${c.id}">${esc(t(on === c.subs.length ? "none" : "all"))}</button>
          </legend>
          <div class="chips">
            ${c.subs.map((s) => `<label class="chip"><input type="checkbox" data-field="sub" value="${s}" data-fk="${which}-sub-${s}" ${g.subs.includes(s) ? "checked" : ""}><span>${esc(t(s))}</span></label>`).join("")}
          </div>
        </fieldset>`;
    }).join("");
    const counts = C.MODE_IDS.map((m) => `
      <label class="count">
        <span data-count="${m}">${esc(countLine(m, g.counts[m]))}</span>
        <input type="range" min="1" max="${C.MODES[m].maxEvents}" value="${g.counts[m]}" data-field="count" data-mode="${m}" data-fk="${which}-count-${m}">
      </label>`).join("");
    const more = `
        <fieldset class="plain">
          <legend>${esc(t("eventLang"))}</legend>
          <div class="chips">
            ${["de", "en"].map((l) => `<label class="chip"><input type="radio" name="${which}-glang" data-field="glang" value="${l}" data-fk="${which}-glang-${l}" ${g.lang === l ? "checked" : ""}><span>${esc(t(l === "de" ? "langDe" : "langEn"))}</span></label>`).join("")}
          </div>
        </fieldset>
        <h3>${esc(t("topics"))}</h3>
        <p class="hint">${esc(t("topicsHint"))}</p>
        ${cats}
        <h3>${esc(t("counts"))}</h3>
        ${counts}
        <label class="chip check"><input type="checkbox" data-field="bots" data-fk="${which}-bots" ${g.bots ? "checked" : ""}><span>${esc(t("bots"))}</span></label>
        <p class="hint">${esc(t("botsHint"))}</p>`;
    return `
      <div class="stack" data-draft="${which}">
        <label for="${which}-gname">${esc(t("groupName"))}</label>
        <input id="${which}-gname" name="${which}-gname" autocomplete="off" data-field="gname" data-fk="${which}-gname" maxlength="30" value="${esc(g.name)}" placeholder="${esc(t("groupDefault"))}…">
        ${which === "new"
          ? `<p class="hint">${esc(t("createHint"))}</p>
             <details class="more" data-more ${ui.moreOpen ? "open" : ""}><summary data-fk="new-more">${esc(t("moreSettings"))}</summary><div class="stack">${more}</div></details>`
          : more}
      </div>`;
  }

  function home() {
    if (!ui.newG) ui.newG = newDraft();
    return `${header()}
      <main id="main" tabindex="-1" class="wrap">
        <h2 class="page-title">${esc(t("homeTitle"))}</h2>
        <p class="hint">${esc(t("homeHint"))}</p>
        ${errorLine()}
        <section class="round">
          <header class="round-head"><h2>${esc(t("createGroup"))}</h2></header>
          ${groupForm(ui.newG, "new")}
          <button class="primary wide" data-act="create" data-fk="create">${esc(t("createGroup"))}</button>
        </section>
        <section class="round">
          <header class="round-head"><h2>${esc(t("joinGroup"))}</h2></header>
          <form data-form="join" class="stack">
            <label for="invite">${esc(t("inviteCode"))}</label>
            <input id="invite" name="invite" maxlength="12" autocomplete="off" autocapitalize="characters" spellcheck="false" required>
            <button class="ghost" type="submit">${esc(t("joinBtn"))}</button>
          </form>
        </section>
        ${me.groups.length ? `<button class="link" data-act="home-back" data-fk="home-back">${esc(t("back"))}</button>` : ""}
      </main>`;
  }

  function prophecy(r, ev, i, ph) {
    const info = r.outcomes[ev.id], out = info ? info.o : null;
    const my = (r.tips[G.me] || {})[ev.id];
    const openKey = r.id + "#" + ev.id, isOpen = ui.open.has(openKey);
    let action;
    if (ph === "open") {
      action = `<div class="choice">
        ${["yes", "no"].map((side) => `
          <button class="pick ${side}" data-act="tip" data-round="${esc(r.id)}" data-ev="${esc(ev.id)}" data-side="${side}" data-fk="tip-${esc(ev.id)}-${side}" aria-pressed="${my === side}">
            <span class="pick-side">${esc(t(side))}</span><span class="pick-pts">${esc(t("pts", { p: num(C.points(ev.prob, side)) }))}</span>
          </button>`).join("")}
      </div>${ui.tipError && ui.tipError.ev === ev.id ? `<p class="error" role="alert">${esc(ui.tipError.text)}</p>` : ""}`;
    } else {
      const names = (side) => players().filter((pl) => r.tips[pl.id] && r.tips[pl.id][ev.id] === side).map((pl) => (pl.me ? `<strong>${esc(t("you"))}</strong>` : `<bdi>${esc(pl.name)}</bdi>`)).join(", ") || esc(t("nobody"));
      let verdict, cls = "pending";
      if (out === "yes" || out === "no") { verdict = t(out === "yes" ? "outYes" : "outNo"); cls = out; }
      else if (out === "void") { verdict = t(r.outcomes[ev.id] && safeUrl(r.outcomes[ev.id].url) ? "outVoidEarly" : "outVoid"); cls = "void"; } // mit Beleg annulliert: stand vor Tippschluss fest
      else verdict = C.isDue(ev, now()) ? t("outSearching") : t("outOpen", { day: fmtDay(ev.deadline) });
      let mine = "";
      if (out === "yes" || out === "no") mine = !my ? t("notTipped") : my === out ? t("gained", { p: num(C.points(ev.prob, my)) }) : t("missed");
      const link = info && safeUrl(info.url) ? `<p class="evidence">${esc(t("evidence"))} <a href="${esc(safeUrl(info.url))}" target="_blank" rel="noopener noreferrer">${esc(info.title || host(info.url))}</a>${info.why ? ` ${esc(info.why)}` : ""}</p>` : "";
      action = `
        <p class="verdict ${cls}">${esc(verdict)}${mine ? ` <span class="mine ${my && my === out ? "hit" : ""}">${esc(mine)}</span>` : ""}</p>
        ${link}
        <p class="tips"><span>${esc(t("tipsYes"))} ${names("yes")}</span><span>${esc(t("tipsNo"))} ${names("no")}</span></p>`;
    }
    const src = safeUrl(ev.sourceUrl) ? `<p>${esc(t("source"))} <a href="${esc(safeUrl(ev.sourceUrl))}" target="_blank" rel="noopener noreferrer">${esc(host(ev.sourceUrl))}${ev.sourceTitle ? ": " + esc(ev.sourceTitle) : ""}</a></p>` : "";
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
    const mine = r.tips[G.me] || {};
    let status;
    if (ph === "open") {
      const tipped = r.events.filter((e) => mine[e.id]).length;
      status = `<p class="status">${esc(t("tipUntil", { day: fmtDay(C.addDays(C.parseYmd(p.tipClose), -1), true), left: leftText(Date.parse(r.tipClose)) }))}</p><p class="status strong">${esc(t("tipped", { n: tipped, total: r.events.length }))}</p>`;
    } else {
      const outs = outcomesOf(r), open = r.events.filter((e) => !outs[e.id]).length;
      const score = C.scoreRound(r.events, { me: mine }, outs).me;
      status = `<p class="status">${esc(open ? t("running", { open, total: r.events.length }) : t("done"))}</p><p class="status strong">${esc(t("yourPoints", { p: num(score.points) }))}</p>`;
    }
    return `
      <section class="round">
        <header class="round-head">
          <h2>${esc(roundTitle(p))}</h2>
          <p class="dates">${esc(t("range", { from: fmtDay(p.start), to: fmtDay(p.lastEventDay) }))}</p>
          ${status}
        </header>
        ${ph === "open" && !G.rounds.some((x) => Object.keys(x.tips[G.me] || {}).length) ? `<p class="banner">${esc(t("firstTipHint"))}</p>` : ""}
        <ol class="prophecies">${r.events.map((ev, i) => prophecy(r, ev, i, ph)).join("")}</ol>
      </section>`;
  }

  function tipsView() {
    const list = roundsOf(ui.mode);
    const current = list.filter((r) => r.open);
    const running = list.filter((r) => !r.open && phase(r) === "running");
    const closed = list.filter((r) => !r.open && phase(r) !== "running");
    // ältere Runden stehen nur in der Wertung; ihre Einzelheiten werden bei Bedarf nachgeladen
    const older = G.scores.filter((s) => s.mode === ui.mode && !list.some((r) => r.id === s.id));
    const collapsed = (id) => {
      const key = "round#" + id;
      return `<p class="collapsed"><span>${esc(roundTitle(C.periodById(id)))}</span> <button class="link" data-act="why" data-key="${esc(key)}" data-fk="${esc(key)}">${esc(t("show"))}</button></p>`;
    };
    return modeTabs() + panel(`
      ${errorLine()}
      ${current.length ? current.map(roundBlock).join("") : `<section class="round"><p class="status">${esc(t(running.length ? "nextSoon" : "noRound"))}</p>${running.length ? "" : `<p class="status">${esc(t("emptyInvite"))}</p><button class="ghost" data-act="tab" data-tab="group" data-fk="empty-invite">${esc(t("inviteCta"))}</button>`}</section>`}
      ${running.map(roundBlock).join("")}
      ${closed.length || older.length ? `<h2 class="earlier">${esc(t("earlier"))}</h2>` : ""}
      ${closed.map((r) => {
        const key = "round#" + r.id;
        return ui.open.has(key)
          ? roundBlock(r) + `<button class="link" data-act="why" data-key="${esc(key)}" data-fk="${esc(key)}">${esc(t("hide"))}</button>`
          : collapsed(r.id);
      }).join("")}
      ${older.map((s) => collapsed(s.id)).join("")}
      ${modeJump()}`);
  }

  function table(rows) {
    return `
      <table class="rank">
        <thead><tr><th>${esc(t("colRank"))}</th><th>${esc(t("colName"))}</th><th class="n">${esc(t("colHits"))}</th><th class="n">${esc(t("colPoints"))}</th></tr></thead>
        <tbody>
          ${C.rank(rows).map((x) => `
            <tr class="${x.me ? "me" : ""}">
              <td class="place">${x.rank}.</td>
              <td><bdi>${esc(x.name)}</bdi>${x.bot ? `<small>${esc(botNote(x.bot))}</small>` : ""}</td>
              <td class="n">${x.hits}</td>
              <td class="n pts">${num(x.points)}</td>
            </tr>`).join("")}
        </tbody>
      </table>`;
  }

  function rankView() {
    const scored = G.scores.filter((s) => s.mode === ui.mode);
    if (!scored.length) return modeTabs() + panel(`<section class="round"><p class="status">${esc(t("rankEmpty"))}</p></section>`);
    const sel = scored.find((s) => s.id === ui.rankRound[ui.mode]) || scored[0];
    const p = C.periodById(sel.id);
    const sameYear = scored.filter((s) => C.periodById(s.id).year === p.year);
    const total = players().map((pl) => ({ ...pl, points: 0, hits: 0 }));
    for (const s of sameYear) for (const row of scoreRows(s)) { const x = total.find((y) => y.id === row.id); x.points += row.points; x.hits += row.hits; }
    const winners = sameYear.filter((s) => s.done).map((s) => {
      const top = C.rank(scoreRows(s)).filter((x) => x.rank === 1);
      return `<li>${esc(t("winnerLine", { round: roundTitle(C.periodById(s.id), true), name: top.map((x) => x.name).join(", "), p: num(top[0].points) }))}</li>`;
    }).join("");
    return modeTabs() + panel(`
      <section class="round">
        <header class="round-head">
          <h2>${esc(roundTitle(p))}</h2>
          ${scored.length > 1 ? `<label class="picker">${esc(t("rankRound"))} <select data-field="rankround" data-fk="rankround">${scored.map((s) => `<option value="${esc(s.id)}" ${s.id === sel.id ? "selected" : ""}>${esc(roundTitle(C.periodById(s.id), true))}</option>`).join("")}</select></label>` : ""}
        </header>
        ${table(scoreRows(sel))}
      </section>
      ${ui.mode === "year" ? "" : `<section class="round"><header class="round-head"><h2>${esc(t("yearTotal", { year: p.year }))}</h2><p class="dates">${esc(t("yearTotalHint_" + ui.mode, { year: p.year }))}</p></header>${table(total)}</section>`}
      <section class="round"><header class="round-head"><h2>${esc(t("winners"))}</h2></header>${winners ? `<ul class="winners">${winners}</ul>` : `<p class="status">${esc(t("noWinners"))}</p>`}</section>`);
  }

  function groupView() {
    const g = G.group;
    // Fehler einer bestätigten Aktion erscheint direkt bei der Rückfrage
    const errAt = (key) => (ui.confirm === key ? errorLine() : "");
    const cancelBtn = `<button class="ghost" data-act="confirm-no" data-fk="confirm-no">${esc(t("cancel"))}</button>`;
    const removeBox = (pl) => ui.confirm === "remove:" + pl.id
      ? `<div class="ask"><p class="error" role="alert">${esc(t("removeConfirm", { name: pl.name }))}</p>${errAt("remove:" + pl.id)}<button class="ghost danger" data-act="remove-yes" data-player="${esc(pl.id)}" data-fk="remove-yes">${esc(t("removeYes"))}</button> ${cancelBtn}</div>`
      : "";
    const removeBtn = (pl) => isLeader() && !pl.me && !pl.bot && ui.confirm !== "remove:" + pl.id
      ? `<button class="link" type="button" data-act="remove" data-player="${esc(pl.id)}" data-fk="remove:${esc(pl.id)}" aria-label="${esc(t("removeAria", { name: pl.name }))}">${esc(t("remove"))}</button>`
      : "";
    const settings = isLeader()
      ? `<p class="dates">${esc(t("appliesNext"))}</p>${groupForm(ui.editG, "edit")}
         ${ui.confirm ? "" : errorLine()}${ui.flash === "saved" ? `<p class="hint" role="status">${esc(t("saved"))}</p>` : ""}
         <button class="primary wide" data-act="save-group" data-fk="save-group">${esc(t("save"))}</button>`
      : `<p class="hint">${esc(t("settingsRead"))}</p>
         <p>${esc(t("langLine", { lang: t(g.lang === "de" ? "langDe" : "langEn") }))}</p>
         <p>${esc(t("topicsList", { list: C.ALL_SUBS.filter((s) => g.subs.includes(s)).map((s) => t(s)).join(", ") }))}</p>
         <p>${C.MODE_IDS.map((m) => esc(countLine(m, g.counts[m]))).join("<br>")}</p>`;
    return `
      <section class="round">
        <header class="round-head"><h2>${esc(g.name)}</h2></header>
        <h3>${esc(t("inviteTitle"))}</h3>
        ${codeBox(inviteLink(g.invite), "link")}
        ${codeBox(g.invite, "invite")}
        <p class="hint">${esc(t("inviteHint"))}</p>
        ${!isLeader() ? "" : ui.confirm === "newinvite"
          ? `<p class="error" role="alert">${esc(t("newInviteConfirm"))}</p>${errAt("newinvite")}<button class="ghost danger" data-act="newinvite-yes" data-fk="newinvite-yes">${esc(t("newInviteYes"))}</button> ${cancelBtn}`
          : `<p><button class="ghost" data-act="newinvite" data-fk="newinvite">${esc(t("newInvite"))}</button></p>${ui.flash === "newinvite" ? `<p class="hint" role="status">${esc(t("newInviteDone"))}</p>` : ""}`}
      </section>
      <section class="round">
        <header class="round-head"><h2>${esc(t("players"))}</h2></header>
        <ul class="people">
          ${players().map((pl) => `<li><bdi>${pl.me ? `<strong>${esc(pl.name)}</strong>` : esc(pl.name)}</bdi>${pl.leader ? `<small>${esc(t("leader"))}</small>` : ""}${pl.bot ? `<small>${esc(botNote(pl.bot))}</small>` : ""}${removeBtn(pl)}${removeBox(pl)}</li>`).join("")}
        </ul>
      </section>
      <section class="round">
        <header class="round-head"><h2>${esc(t("settings"))}</h2></header>
        ${settings}
      </section>
      <section class="round">
        <header class="round-head"><h2>${esc(t("account"))}</h2></header>
        <p>${esc(t("accountName", { name: me.name }))}</p>
        ${ui.showCode ? codeBox(showCode(L.code), "code") + `<p class="hint">${esc(t("codeHint"))}</p>` : ""}
        <p><button class="ghost" data-act="show-code" data-fk="show-code">${esc(t(ui.showCode ? "hideCode" : "showCode"))}</button></p>
        <p><button class="ghost" data-act="home" data-fk="home">${esc(t("moreGroups"))}</button></p>
        ${ui.confirm === "leave"
          ? `<p class="error" role="alert">${esc(t("leaveConfirm"))}</p>${errAt("leave")}<button class="ghost danger" data-act="leave-yes" data-fk="leave-yes">${esc(t("leaveYes"))}</button> <button class="ghost" data-act="confirm-no" data-fk="confirm-no">${esc(t("cancel"))}</button>`
          : `<p><button class="ghost" data-act="leave" data-fk="leave">${esc(t("leave"))}</button></p>`}
        ${ui.confirm === "signout"
          ? `<p class="error" role="alert">${esc(t("signOutHint"))}</p><button class="ghost danger" data-act="signout-yes" data-fk="signout-yes">${esc(t("signOutYes"))}</button> <button class="ghost" data-act="confirm-no" data-fk="confirm-no">${esc(t("cancel"))}</button>`
          : `<p><button class="ghost" data-act="signout" data-fk="signout">${esc(t("signOut"))}</button></p>`}
        <p class="hint">${esc(t("aboutAi"))}</p>
      </section>`;
  }

  function main() {
    onMain = true;
    const tabs = [["tips", "navTips"], ["rank", "navRank"], ["group", "navGroup"]];
    const switcher = me.groups.length > 1
      ? `<label class="picker switch">${esc(t("switchGroup"))} <select data-field="group" data-fk="group">${me.groups.map((g) => `<option value="${esc(g.id)}" ${g.id === G.group.id ? "selected" : ""}>${esc(g.name)}</option>`).join("")}</select></label>`
      : ui.tab === "group" ? "" : `<p class="groupname">${esc(G.group.name)}</p>`;
    return `
      ${header()}
      <main id="main" tabindex="-1" class="wrap">${ui.loadError ? `<p class="hint" role="status">${esc(t("stale"))}</p>` : ""}${switcher}${ui.tab === "tips" ? tipsView() : ui.tab === "rank" ? rankView() : groupView()}</main>
      <nav class="bottom">
        ${tabs.map(([id, label]) => `<button data-act="tab" data-tab="${id}" data-fk="tab-${id}" aria-current="${ui.tab === id ? "page" : "false"}">${esc(t(label))}</button>`).join("")}
      </nav>`;
  }

  function screen() {
    if (!Api.ready()) return plain(t("notReady"));
    if (!L.code) return welcome();
    if (!me) return plain(ui.loadError ? t("err_" + ui.loadError) : t("loading"), ui.loadError ? `<button class="ghost" data-act="reload" data-fk="reload">${esc(t("retry"))}</button>` : "");
    if (ui.newCode) return codeScreen();
    if (ui.screen === "home" || !me.groups.length) return home();
    if (!G) return plain(ui.loadError ? t("err_" + ui.loadError) : t("loading"), ui.loadError ? `<button class="ghost" data-act="reload" data-fk="reload">${esc(t("retry"))}</button>` : "");
    return main();
  }

  let pending = false;
  function render() {
    const active = document.activeElement;
    const editing = active && app.contains(active) && ((active.tagName === "INPUT" && (active.type === "text" || active.type === "range")) || active.tagName === "SELECT");
    if (editing && !render.force) {
      pending = true; // nicht mitten in einer Eingabe oder offenen Auswahl neu zeichnen
      return;
    }
    pending = false; render.force = false;
    const fk = ui.focus || (active && active.dataset ? active.dataset.fk : null);
    ui.focus = null;
    document.documentElement.lang = L.uiLang;
    onMain = false;
    app.innerHTML = screen();
    if (fk) { const el = app.querySelector(`[data-fk="${CSS.escape(fk)}"]`); if (el) el.focus({ preventScroll: true }); }
    writeHash(false);
  }
  const redraw = () => { render.force = true; render(); };

  // ---- Bedienung -------------------------------------------------------------------------------------------
  async function run(fn) {
    if (ui.busy) return;
    ui.busy = true; ui.error = "";
    app.setAttribute("aria-busy", "true");
    try { await fn(); } catch (e) { ui.error = errText(e); }
    ui.busy = false;
    app.removeAttribute("aria-busy");
    redraw();
  }
  const draftOf = (el) => { const box = el.closest("[data-draft]"); return box ? (box.dataset.draft === "new" ? ui.newG : ui.editG) : null; };
  const groupArgs = (g) => ({ p_name: g.name.trim() || t("groupDefault"), p_lang: g.lang, p_subs: g.subs, p_counts: g.counts, p_bots: !!g.bots });

  const actions = {
    uilang(d) { L.uiLang = d.lang; save(); },
    tab(d) { ui.tab = d.tab; ui.error = ""; ui.tipError = null; ui.confirm = ""; ui.flash = ""; writeHash(true); window.scrollTo(0, 0); },
    mode(d) { ui.mode = d.mode; writeHash(true); },
    "mode-jump"(d) { ui.mode = d.mode; writeHash(true); window.scrollTo(0, 0); },
    "signin-toggle"() { ui.signin = !ui.signin; ui.error = ""; },
    "code-done"() { ui.newCode = false; window.scrollTo(0, 0); },
    "show-code"() { ui.showCode = !ui.showCode; },
    home() { ui.screen = "home"; ui.error = ""; window.scrollTo(0, 0); },
    "home-back"() { ui.screen = ""; ui.error = ""; },
    leave() { ui.confirm = "leave"; ui.error = ""; ui.focus = "confirm-no"; },
    newinvite() { ui.confirm = "newinvite"; ui.error = ""; ui.flash = ""; ui.focus = "confirm-no"; },
    remove(d) { ui.confirm = "remove:" + d.player; ui.error = ""; ui.flash = ""; ui.focus = "confirm-no"; },
    signout() { ui.confirm = "signout"; ui.focus = "confirm-no"; },
    "confirm-no"() { ui.focus = ui.confirm; ui.confirm = ""; },
    "signout-yes"() { L.code = ""; L.groupId = ""; save(); me = null; G = null; ui.confirm = ""; ui.showCode = false; ui.tab = "tips"; },
    reload() { boot(); },
    why(d) {
      if (ui.open.has(d.key)) { ui.open.delete(d.key); return; }
      ui.open.add(d.key);
      const id = d.key.startsWith("round#") ? d.key.slice(6) : "";
      if (id && !G.rounds.some((r) => r.id === id)) run(() => loadGroup(G.group.id, id));
    },
    copy(d) {
      const done = () => { ui.flash = d.key; redraw(); setTimeout(() => { if (ui.flash === d.key) { ui.flash = ""; render(); } }, 2000); };
      // Kopieren nicht erlaubt oder nicht möglich: den Text markieren, damit man ihn von Hand kopieren kann
      const manual = () => {
        ui.flash = d.key + "!"; redraw();
        const btn = app.querySelector(`[data-act="copy"][data-key="${CSS.escape(d.key)}"]`), code = btn && btn.closest(".codebox").querySelector("code");
        if (code) getSelection().selectAllChildren(code);
      };
      let p;
      try { p = navigator.clipboard.writeText(d.text); } catch { p = Promise.reject(); }
      p.then(done, manual);
    },
    "cat-toggle"(d, el) {
      const g = draftOf(el), cat = C.CATEGORIES.find((c) => c.id === d.cat);
      const allOn = cat.subs.every((s) => g.subs.includes(s));
      g.subs = allOn ? g.subs.filter((s) => !cat.subs.includes(s)) : [...new Set([...g.subs, ...cat.subs])];
    },
    tip(d) {
      const r = G.rounds.find((x) => x.id === d.round);
      if (!r || !r.open) return;
      const mine = r.tips[G.me] || (r.tips[G.me] = {});
      const before = mine[d.ev], side = before === d.side ? null : d.side;
      if (side) mine[d.ev] = side; else delete mine[d.ev];
      ui.error = ""; ui.tipError = null;
      const gid = G.group.id, code = L.code;
      tipsInFlight++;
      // nacheinander senden: bei schnellem Umentscheiden gilt in der Datenbank der zuletzt gewählte Tipp
      tipChain = tipChain.then(() => Api.rpc("nd_set_tip", { p_code: code, p_group: gid, p_event: d.ev, p_side: side })).catch(async (e) => {
        if ((mine[d.ev] || null) === side) { if (before) mine[d.ev] = before; else delete mine[d.ev]; } // Tipp kam nicht an: zurücknehmen
        ui.tipError = { ev: d.ev, text: errText(e) };
        if (e.code !== "net" && G && G.group.id === gid) await loadGroup(gid);
        redraw();
      }).finally(() => { tipsInFlight--; });
    },
    create() {
      run(async () => {
        const g = await Api.rpc("nd_create_group", { p_code: L.code, ...groupArgs(ui.newG) });
        me = await Api.rpc("nd_me", { p_code: L.code });
        ui.newG = null; ui.screen = ""; ui.tab = "group"; G = null;
        await loadGroup(g.id);
        window.scrollTo(0, 0);
      });
    },
    "save-group"() {
      run(async () => {
        await Api.rpc("nd_update_group", { p_code: L.code, p_group: G.group.id, ...groupArgs(ui.editG) });
        me = await Api.rpc("nd_me", { p_code: L.code });
        ui.editG = null;
        await loadGroup(G.group.id);
        ui.flash = "saved";
      });
    },
    "newinvite-yes"() {
      run(async () => {
        await Api.rpc("nd_new_invite", { p_code: L.code, p_group: G.group.id });
        await loadGroup(G.group.id);
        ui.confirm = ""; ui.flash = "newinvite"; ui.focus = "newinvite";
      });
    },
    "remove-yes"(d) {
      run(async () => {
        await Api.rpc("nd_remove_member", { p_code: L.code, p_group: G.group.id, p_player: d.player });
        await loadGroup(G.group.id);
        ui.confirm = ""; ui.flash = "newinvite"; ui.focus = "newinvite";
      });
    },
    "leave-yes"() {
      run(async () => {
        await Api.rpc("nd_leave_group", { p_code: L.code, p_group: G.group.id });
        ui.confirm = ""; ui.tab = "tips"; G = null; L.groupId = ""; save();
        await loadMe();
        if (me && me.groups.length) await loadGroup(me.groups[0].id);
      });
    },
  };

  app.addEventListener("click", (e) => {
    const el = e.target.closest("[data-act]");
    if (el && el.dataset.act === "skip") { e.preventDefault(); const m = document.getElementById("main"); if (m) m.focus(); return; }
    if (!el || !actions[el.dataset.act]) return;
    actions[el.dataset.act](el.dataset, el);
    redraw();
  });
  // Reiter Woche/Monat/Jahr: Pfeiltasten, Pos1 und Ende wechseln den Reiter
  app.addEventListener("keydown", (e) => {
    if (!e.target.closest || !e.target.closest('[role="tab"]')) return;
    const i = C.MODE_IDS.indexOf(ui.mode), n = C.MODE_IDS.length;
    const next = { ArrowRight: (i + 1) % n, ArrowLeft: (i + n - 1) % n, Home: 0, End: n - 1 }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    actions.mode({ mode: C.MODE_IDS[next] });
    redraw();
    const tab = document.getElementById("tab-" + ui.mode);
    if (tab) tab.focus();
  });
  app.addEventListener("submit", (e) => {
    e.preventDefault();
    const form = e.target.dataset.form, data = new FormData(e.target);
    if (document.activeElement) document.activeElement.blur();
    if (form === "register") {
      const name = String(data.get("name") || "").trim();
      if (!name) { ui.error = t("needName"); redraw(); const f = document.getElementById("name"); if (f) f.focus(); return; }
      run(async () => {
        const code = newCode();
        await Api.rpc("nd_register", { p_name: name, p_code: code });
        L.code = code; save();
        ui.newCode = true;
        await loadMe();
        if (me) await enter();
      });
    } else if (form === "signin") {
      const code = cleanCode(data.get("code"));
      run(async () => {
        me = await Api.rpc("nd_me", { p_code: code });
        L.code = code; save();
        ui.signin = false;
        await enter();
      });
    } else if (form === "join") {
      run(async () => {
        const g = await Api.rpc("nd_join_group", { p_code: L.code, p_invite: cleanCode(data.get("invite")) });
        me = await Api.rpc("nd_me", { p_code: L.code });
        ui.screen = ""; ui.tab = "tips"; G = null;
        await loadGroup(g.id);
        window.scrollTo(0, 0);
      });
    }
  });
  app.addEventListener("input", (e) => {
    const el = e.target, f = el.dataset.field, g = draftOf(el);
    if (!f || !g) return;
    if (f === "gname") g.name = el.value;
    if (f === "count") {
      g.counts[el.dataset.mode] = Math.min(C.MODES[el.dataset.mode].maxEvents, Math.max(1, +el.value));
      const out = el.closest("label").querySelector("[data-count]");
      if (out) out.textContent = countLine(el.dataset.mode, g.counts[el.dataset.mode]);
    }
  });
  app.addEventListener("change", (e) => {
    const el = e.target, f = el.dataset.field, g = draftOf(el);
    if (!f) return;
    if (f === "sub" && g) g.subs = el.checked ? [...new Set([...g.subs, el.value])] : g.subs.filter((s) => s !== el.value);
    if (f === "glang" && g) g.lang = el.value;
    if (f === "bots" && g) g.bots = el.checked;
    if (f === "rankround") ui.rankRound[ui.mode] = el.value;
    if (f === "group") { ui.editG = null; ui.open.clear(); ui.rankRound = {}; ui.error = ""; run(() => loadGroup(el.value)); return; }
    if (f !== "gname" && f !== "count") redraw();
  });
  app.addEventListener("focusout", () => { if (pending) setTimeout(render, 0); });
  app.addEventListener("toggle", (e) => { if (e.target.matches && e.target.matches("[data-more]")) ui.moreOpen = e.target.open; }, true);

  // jede Minute den Countdown auffrischen; alle fünf Minuten und beim Zurückkehren neue Daten holen
  setInterval(() => { if (Date.now() - lastLoad > 5 * 60 * 1000) refresh(); else if (G && !ui.busy) render(); }, 60 * 1000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden && Date.now() - lastLoad > 60 * 1000) refresh(); });

  window.addEventListener("popstate", () => { readHash(); redraw(); });
  // Verbindung weg: sofort sagen, dass der Stand veraltet sein kann; Verbindung wieder da: neu laden
  window.addEventListener("offline", () => { if (G) { ui.loadError = "net"; render(); } });
  window.addEventListener("online", () => { if (!me && L.code) boot(); else refresh(); });

  boot();
})();
