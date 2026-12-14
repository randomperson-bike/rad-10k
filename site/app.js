"use strict";

/* =====================================================================
   10.000-km-Dashboard – liest data.json und rendert alles im Browser.
   ===================================================================== */

const DAY_MS = 86400000;
const MONTHS = ["Jan", "Feb", "Mär", "Apr", "Mai", "Jun", "Jul", "Aug", "Sep", "Okt", "Nov", "Dez"];
const MONTHS_LONG = ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli",
  "August", "September", "Oktober", "November", "Dezember"];
const WEEKDAYS = ["So", "Mo", "Di", "Mi", "Do", "Fr", "Sa"];
const SVG_NS = "http://www.w3.org/2000/svg";
const STALE_AFTER_H = 3;          // Job läuft stündlich
const RELOAD_EVERY_MS = 30 * 60e3;

const nf0 = new Intl.NumberFormat("de-DE", { maximumFractionDigits: 0 });
const nf1 = new Intl.NumberFormat("de-DE", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const fmt0 = (v) => nf0.format(Math.round(v));
const fmt1 = (v) => nf1.format(v);
const signed = (v) => (Math.round(v) >= 0 ? "+" : "−") + fmt0(Math.abs(v));
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const sum = (arr, f) => arr.reduce((s, x) => s + f(x), 0);
const $ = (sel) => document.querySelector(sel);

/* ---------- Tage als ganze Zahlen (UTC-basiert, Sommerzeit spielt keine Rolle) ---------- */
const dayNumber = (y, m, d) => Math.round(Date.UTC(y, m, d) / DAY_MS);
const isoToDay = (iso) => {
  const [y, m, d] = iso.split("-").map(Number);
  return dayNumber(y, m - 1, d);
};
const dayDate = (n) => new Date(n * DAY_MS);
const weekStartOf = (n) => n - ((dayDate(n).getUTCDay() + 6) % 7);   // Montag
function fmtDay(n, { short = false, weekday = false } = {}) {
  const d = dayDate(n);
  const text = short
    ? `${d.getUTCDate()}. ${MONTHS[d.getUTCMonth()]}`
    : `${d.getUTCDate()}. ${MONTHS_LONG[d.getUTCMonth()]}`;
  return weekday ? `${WEEKDAYS[d.getUTCDay()]}, ${text}` : text;
}
const fmtDuration = (min) => `${Math.floor(min / 60)}:${String(min % 60).padStart(2, "0")} h`;

/* ---------- DOM-Helfer (Text immer über textContent) ---------- */
function h(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === "class") node.className = v;
    else if (k === "style") node.style.cssText = v;
    else node.setAttribute(k, v);
  }
  for (const c of children.flat()) {
    if (c != null && c !== false) node.append(c instanceof Node ? c : String(c));
  }
  return node;
}
function s(tag, attrs = {}, text) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null) node.setAttribute(k, v);
  if (text != null) node.textContent = text;
  return node;
}
const key = (cls) => h("span", { class: `key ${cls}`, "aria-hidden": "true" });

function niceScale(maxValue, ticks = 5) {
  const raw = Math.max(maxValue, 1) / ticks;
  const p = 10 ** Math.floor(Math.log10(raw));
  const f = raw / p;
  const step = (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * p;
  return { step, max: Math.ceil(Math.max(maxValue, 1) / step) * step };
}

/* =====================================================================
   Kennzahlen berechnen
   ===================================================================== */
function buildModel(data, now) {
  const year = data.year;
  const goal = data.goal_km;
  const start = dayNumber(year, 0, 1);
  const end = dayNumber(year + 1, 0, 1);
  const days = end - start;
  const today = dayNumber(now.getFullYear(), now.getMonth(), now.getDate());
  const dayFraction = (now.getHours() * 3600 + now.getMinutes() * 60 + now.getSeconds()) / 86400;
  const elapsed = clamp((today - start + dayFraction) / days, 0, 1);
  const phase = today < start ? "upcoming" : today >= end ? "finished" : "running";
  const lastIdx = phase === "running" ? today - start : phase === "finished" ? days - 1 : -1;

  const withDay = (r) => ({ ...r, day: isoToDay(r.date) });
  const rides = data.rides.map(withDay)
    .filter((r) => r.day >= start && r.day < end)
    .sort((a, b) => a.day - b.day);
  const prevRides = (data.prev_year || []).map(withDay);

  // Kumuliert, je Tagesende
  const cum = new Array(days).fill(0);
  for (const r of rides) cum[r.day - start] += r.km;
  for (let i = 1; i < days; i++) cum[i] += cum[i - 1];
  const total = days ? cum[days - 1] : 0;
  const indoor = sum(rides.filter((r) => r.indoor), (r) => r.km);

  const prevStart = dayNumber(year - 1, 0, 1);
  const prevDays = start - prevStart;
  const prevCum = new Array(prevDays).fill(0);
  for (const r of prevRides) {
    const i = r.day - prevStart;
    if (i >= 0 && i < prevDays) prevCum[i] += r.km;
  }
  for (let i = 1; i < prevDays; i++) prevCum[i] += prevCum[i - 1];
  const hasPrev = prevRides.length > 0;
  const prevTotal = hasPrev ? prevCum[prevDays - 1] : 0;

  const perDayPlan = goal / days;
  const planNow = goal * elapsed;
  const delta = total - planNow;
  const remaining = Math.max(goal - total, 0);
  const daysLeft = phase === "upcoming" ? days : Math.max(end - today, 0);   // inkl. heute
  const neededPerDay = daysLeft > 0 ? remaining / daysLeft : 0;
  const elapsedDays = elapsed * days;
  const avgPerDay = elapsedDays > 0 ? total / elapsedDays : 0;
  const projection = phase === "finished" ? total : elapsed >= 0.03 ? total / elapsed : null;

  // Wochen (Mo–So), auch über den Jahreswechsel
  const weekTarget = perDayPlan * 7;
  const weekKm = new Map();
  for (const r of [...prevRides, ...rides]) {
    const w = weekStartOf(r.day);
    weekKm.set(w, (weekKm.get(w) || 0) + r.km);
  }
  const thisWeek = weekStartOf(today);
  const thisWeekKm = weekKm.get(thisWeek) || 0;
  let streak = 0;
  for (let w = thisWeek - 7; (weekKm.get(w) || 0) >= weekTarget; w -= 7) streak++;
  if (thisWeekKm >= weekTarget) streak++;

  // Monate
  let running = 0;
  const months = MONTHS_LONG.map((name, m) => {
    const ms = dayNumber(year, m, 1);
    const me = dayNumber(year, m + 1, 1);
    const inMonth = rides.filter((r) => r.day >= ms && r.day < me);
    const out = sum(inMonth.filter((r) => !r.indoor), (r) => r.km);
    const inn = sum(inMonth.filter((r) => r.indoor), (r) => r.km);
    running += out + inn;
    return {
      name, short: MONTHS[m], out, inn, total: out + inn, cum: running,
      plan: goal * (me - ms) / days, planCum: goal * (me - start) / days,
      started: today >= ms, current: today >= ms && today < me,
    };
  });

  // Meilensteine
  const step = niceScale(goal, 10).step;
  const milestones = [];
  for (let k = step; k <= goal + 1e-9; k += step) {
    const i = cum.findIndex((v) => v >= k - 1e-9);
    milestones.push({ km: k, day: i >= 0 && i <= Math.max(lastIdx, -1) ? start + i : null });
  }
  if (milestones.length && milestones[milestones.length - 1].km < goal) {
    const i = cum.findIndex((v) => v >= goal - 1e-9);
    milestones.push({ km: goal, day: i >= 0 ? start + i : null });
  }

  const longest = rides.reduce((best, r) => (!best || r.km > best.km ? r : best), null);

  return {
    year, goal, start, end, days, today, elapsed, phase, lastIdx,
    rides, cum, total, indoor, outdoor: total - indoor,
    prevCum, prevDays, prevTotal, hasPrev,
    perDayPlan, planNow, delta, remaining, daysLeft, neededPerDay, avgPerDay, projection,
    weekTarget, thisWeekKm, streak, months, milestones, longest,
    hours: sum(rides, (r) => r.min) / 60,
    elevation: sum(rides, (r) => r.hm),
    recent: rides.slice(-6).reverse(),
  };
}

/* =====================================================================
   Kopf, Hinweise, Hero, Kacheln
   ===================================================================== */
function renderHeader(M, data) {
  $("#title").textContent = `${fmt0(M.goal)} km in ${M.year}`;
  document.title = `${fmt0(M.total)} / ${fmt0(M.goal)} km`;
  const at = new Date(data.generated_at);
  const time = at.toLocaleString("de-DE", { day: "numeric", month: "numeric", hour: "2-digit", minute: "2-digit" });
  $("#updated").textContent = `Stand ${time} Uhr`;
}

function renderNotices(data) {
  const box = $("#notices");
  box.replaceChildren();
  if (data.source === "demo") {
    box.append(h("p", { class: "notice" }, h("span", { class: "icon", "aria-hidden": "true" }, "i"),
      h("span", {}, h("strong", {}, "Demodaten. "),
        "Echte Werte erscheinen, sobald Strava eingerichtet ist (siehe README).")));
    return;
  }
  const ageH = (Date.now() - new Date(data.generated_at)) / 3600e3;
  if (ageH > STALE_AFTER_H) {
    box.append(h("p", { class: "notice warn" }, h("span", { class: "icon", "aria-hidden": "true" }, "!"),
      h("span", {}, h("strong", {}, `Daten sind ${fmt0(ageH)} Stunden alt. `),
        "Prüfe auf GitHub unter Actions, ob der Lauf „Dashboard aktualisieren“ fehlschlägt.")));
  }
}

function renderHero(M) {
  $("#hero-label").textContent = `Gefahren ${M.year}`;
  $("#total").textContent = fmt0(M.total);
  const pct = M.goal ? (M.total / M.goal) * 100 : 0;
  $("#hero-sub").textContent = `von ${fmt0(M.goal)} km · ${fmt1(pct)} %`;

  requestAnimationFrame(() => { $("#meter-fill").style.width = `${clamp(pct, 0, 100)}%`; });
  const planPct = M.elapsed * 100;
  const marker = $("#meter-plan");
  const markerLabel = $("#meter-plan-label");
  marker.hidden = M.phase !== "running";
  marker.style.left = `${planPct}%`;
  markerLabel.textContent = `Plan heute ${fmt0(M.planNow)} km`;
  markerLabel.style.transform = planPct < 18 ? "translateX(-8px)" : planPct > 82 ? "translateX(calc(-100% + 8px))" : "translateX(-50%)";
  $("#meter").setAttribute("aria-label",
    `${fmt1(pct)} % des Jahresziels erreicht, Plan für heute ${fmt1(planPct)} %`);

  const status = $("#status");
  const parts = (cls, icon, strong, soft) => {
    status.className = `status ${cls}`;
    status.replaceChildren(
      h("span", { class: "icon", "aria-hidden": "true" }, icon),
      h("span", {}, strong),
      soft ? h("span", { class: "soft" }, soft) : null,
    );
  };
  if (M.total >= M.goal) {
    parts("good", "✓", "Ziel erreicht!", M.phase === "running" ? `${fmt0(M.total - M.goal)} km obendrauf` : null);
  } else if (M.phase === "upcoming") {
    parts("", "●", `Start am 1. Januar ${M.year}`, `noch ${fmt0(M.start - M.today)} Tage`);
  } else if (M.phase === "finished") {
    parts("serious", "▼", `Ziel um ${fmt0(M.goal - M.total)} km verfehlt`, null);
  } else {
    const daysEq = Math.round(Math.abs(M.delta) / M.perDayPlan);
    const dayText = daysEq === 1 ? "1 Tag" : `${daysEq} Tage`;
    if (M.delta >= 0) parts("good", "▲", `${fmt0(M.delta)} km vor Plan`, `≈ ${dayText} Vorsprung`);
    else parts("serious", "▼", `${fmt0(-M.delta)} km hinter Plan`, `≈ ${dayText} Rückstand`);
  }
}

function tile(label, value, unit, foot, extra) {
  return h("article", { class: "card tile" },
    h("p", { class: "label" }, label),
    h("p", { class: "value" }, value, unit ? h("small", {}, ` ${unit}`) : null),
    extra || null,
    h("p", { class: "foot" }, foot));
}

function renderTiles(M) {
  const tiles = [];
  if (M.remaining <= 0) {
    tiles.push(tile("Nötig pro Tag", "0", "km", h("span", { class: "ok-mark" }, "✓ Ziel erreicht")));
  } else {
    tiles.push(tile("Nötig pro Tag", fmt1(M.neededPerDay), "km",
      `${fmt0(M.neededPerDay * 7)} km pro Woche · Plan ${fmt1(M.perDayPlan)} km/Tag`));
  }

  const weekPct = clamp((M.thisWeekKm / M.weekTarget) * 100, 0, 100);
  const weekLeft = M.weekTarget - M.thisWeekKm;
  tiles.push(tile("Diese Woche", fmt0(M.thisWeekKm), `/ ${fmt0(M.weekTarget)} km`,
    weekLeft > 0 ? `noch ${fmt0(weekLeft)} km bis Sonntag` : h("span", { class: "ok-mark" }, "✓ Wochenziel erreicht"),
    h("div", { class: "mini-meter", role: "img", "aria-label": `${fmt0(weekPct)} % des Wochenziels` },
      h("div", { style: `width:${weekPct}%` }))));

  tiles.push(tile(M.phase === "finished" ? "Ergebnis 31.12." : "Hochrechnung 31.12.",
    M.projection == null ? "–" : fmt0(M.projection), M.projection == null ? null : "km",
    M.projection == null ? "nach den ersten Wochen verfügbar" : `bei bisher ${fmt1(M.avgPerDay)} km pro Tag`));

  tiles.push(tile("Wochen-Serie", String(M.streak), M.streak === 1 ? "Woche" : "Wochen",
    `in Folge mit mindestens ${fmt0(M.weekTarget)} km`));

  $("#tiles").replaceChildren(...tiles);
}

/* =====================================================================
   Tooltip
   ===================================================================== */
const tooltip = {
  show(x, y, title, rows, note) {
    const el = $("#tooltip");
    el.replaceChildren(
      h("div", { class: "tt-title" }, title),
      ...rows.map((r) => h("div", { class: "tt-row" }, key(`line ${r.key || "none"}`),
        h("strong", {}, r.value), h("span", { class: "tt-name" }, r.name))),
      note ? h("div", { class: "tt-note" }, note) : null,
    );
    el.hidden = false;
    const w = el.offsetWidth;
    const ht = el.offsetHeight;
    let left = x + 16;
    if (left + w > innerWidth - 8) left = x - w - 16;
    el.style.left = `${clamp(left, 8, innerWidth - w - 8)}px`;
    el.style.top = `${clamp(y - ht / 2, 8, innerHeight - ht - 8)}px`;
  },
  hide() { $("#tooltip").hidden = true; },
};

/* Gemeinsame Zeiger- und Tastatursteuerung für beide Charts */
function attachHover(svg, { W, count, indexAt, show, hide, initial }) {
  let idx = null;
  const go = (i) => { idx = clamp(i, 0, count - 1); show(idx); };
  const fromPointer = (e) => {
    const r = svg.getBoundingClientRect();
    const i = indexAt((e.clientX - r.left) * (W / r.width));
    if (i == null) { idx = null; hide(); } else go(i);
  };
  svg.addEventListener("pointermove", fromPointer);
  svg.addEventListener("pointerdown", fromPointer);
  svg.addEventListener("pointerleave", () => { idx = null; hide(); });
  svg.addEventListener("focus", () => go(initial()));
  svg.addEventListener("blur", () => { idx = null; hide(); });
  svg.addEventListener("keydown", (e) => {
    if (idx == null) return;
    const step = e.shiftKey ? 4 : 1;
    if (e.key === "ArrowLeft") { go(idx - step); e.preventDefault(); }
    if (e.key === "ArrowRight") { go(idx + step); e.preventDefault(); }
    if (e.key === "Escape") { idx = null; hide(); }
  });
}

/* =====================================================================
   Chart 1: kumulierte Kilometer – Ist, Plan, Vorjahr
   ===================================================================== */
function renderCumulative(M) {
  const host = $("#chart-cum");
  const W = Math.max(host.clientWidth, 280);
  const H = W < 520 ? 250 : 310;
  const m = { top: 26, right: 14, bottom: 26, left: 46 };
  const pw = W - m.left - m.right;
  const ph = H - m.top - m.bottom;
  const { max: yMax, step } = niceScale(Math.max(M.goal, M.prevTotal, M.total) * 1.04);
  const xAt = (i, days = M.days) => m.left + ((i + 1) / days) * pw;   // Ende von Tag i
  const yAt = (v) => m.top + ph - (v / yMax) * ph;
  const path = (values, xf) => `M${m.left},${yAt(0)}` +
    values.map((v, i) => `L${xf(i).toFixed(1)},${yAt(v).toFixed(1)}`).join("");

  const svg = s("svg", {
    viewBox: `0 0 ${W} ${H}`, width: W, height: H, class: "chart-svg", tabindex: 0, role: "img",
    "aria-label": `Kumulierte Kilometer ${M.year}: ${fmt0(M.total)} km gefahren, Plan bis heute ${fmt0(M.planNow)} km. Pfeiltasten wechseln den Tag.`,
  });

  for (let v = 0; v <= yMax + 1e-6; v += step) {
    svg.append(s("line", { x1: m.left, x2: W - m.right, y1: yAt(v), y2: yAt(v), class: v === 0 ? "axis" : "grid" }));
    svg.append(s("text", { x: m.left - 8, y: yAt(v), class: "tick", "text-anchor": "end", "dominant-baseline": "middle" }, fmt0(v)));
  }
  const every = pw / 12 < 34 ? 2 : 1;
  for (let mo = 0; mo < 12; mo += every) {
    const a = dayNumber(M.year, mo, 1) - M.start;
    const b = dayNumber(M.year, mo + 1, 1) - M.start;
    svg.append(s("text", { x: m.left + ((a + b) / 2 / M.days) * pw, y: H - 6, class: "tick", "text-anchor": "middle" }, MONTHS[mo]));
  }

  // Plan und Ziel
  svg.append(s("line", { x1: m.left, y1: yAt(0), x2: W - m.right, y2: yAt(M.goal), class: "plan-line" }));
  const goalText = `Ziel ${fmt0(M.goal)} km`;
  const goalBox = { x1: W - m.right - goalText.length * 6.8, x2: W - m.right, y1: yAt(M.goal) - 21, y2: yAt(M.goal) - 5 };
  const goalLabel = s("text", { x: W - m.right, y: yAt(M.goal) - 9, class: "label", "text-anchor": "end" }, goalText);
  svg.append(goalLabel);

  if (M.hasPrev) svg.append(s("path", { d: path(M.prevCum, (i) => xAt(i, M.prevDays)), class: "line prev" }));

  if (M.lastIdx >= 0) {
    const d = path(M.cum.slice(0, M.lastIdx + 1), (i) => xAt(i));
    const ex = xAt(M.lastIdx);
    const ey = yAt(M.cum[M.lastIdx]);
    svg.append(s("path", { d: `${d}L${ex},${yAt(0)}Z`, class: "area cur" }));
    svg.append(s("path", { d, class: "line cur" }));
    svg.append(s("circle", { cx: ex, cy: ey, r: 4.5, class: "dot cur" }));
    const text = `${fmt0(M.cum[M.lastIdx])} km`;
    const tw = text.length * 7.6;
    const roomRight = ex + 14 + tw < W - m.right;
    const lx = roomRight ? ex + 10 : ex - 10;
    const ly = roomRight ? ey + (M.delta >= 0 ? -6 : 16) : ey - 12;
    svg.append(s("text", { x: lx, y: ly, class: "label strong", "text-anchor": roomRight ? "start" : "end" }, text));
    // Ist-Wert ist die Hauptaussage: Ziel-Beschriftung weicht, wenn beide kollidieren
    const box = { x1: roomRight ? lx : lx - tw, x2: roomRight ? lx + tw : lx, y1: ly - 13, y2: ly + 4 };
    const overlap = box.x1 < goalBox.x2 && box.x2 > goalBox.x1 && box.y1 < goalBox.y2 && box.y2 > goalBox.y1;
    if (overlap) goalLabel.remove();
  }

  // Hover-Ebene
  const cross = s("line", { y1: m.top, y2: m.top + ph, class: "crosshair" });
  const dots = { prev: s("circle", { r: 4, class: "dot prev" }), plan: s("circle", { r: 4, class: "dot plan" }), cur: s("circle", { r: 4.5, class: "dot cur" }) };
  const hoverGroup = s("g", { display: "none" });
  hoverGroup.append(cross, dots.plan, dots.prev, dots.cur);
  svg.append(hoverGroup);

  attachHover(svg, {
    W, count: M.days,
    initial: () => Math.max(M.lastIdx, 0),
    indexAt: (px) => (px < m.left - 6 || px > W - m.right + 6 ? null : Math.round(((px - m.left) / pw) * M.days - 1)),
    hide: () => { hoverGroup.setAttribute("display", "none"); tooltip.hide(); },
    show: (i) => {
      const x = xAt(i);
      const plan = (M.goal * (i + 1)) / M.days;
      const cur = i <= M.lastIdx ? M.cum[i] : null;
      const prev = M.hasPrev ? M.prevCum[Math.min(i, M.prevDays - 1)] : null;
      cross.setAttribute("x1", x); cross.setAttribute("x2", x);
      const place = (dot, v) => {
        dot.setAttribute("visibility", v == null ? "hidden" : "visible");
        if (v != null) { dot.setAttribute("cx", x); dot.setAttribute("cy", yAt(v)); }
      };
      place(dots.cur, cur); place(dots.plan, plan); place(dots.prev, prev);
      hoverGroup.removeAttribute("display");

      const rows = [];
      if (cur != null) rows.push({ key: "cur", value: `${fmt0(cur)} km`, name: String(M.year) });
      rows.push({ key: "plan", value: `${fmt0(plan)} km`, name: "Plan" });
      if (prev != null) rows.push({ key: "prev", value: `${fmt0(prev)} km`, name: String(M.year - 1) });
      const note = cur != null ? `${signed(cur - plan)} km zum Plan` : null;
      const r = svg.getBoundingClientRect();
      const scale = r.width / W;
      tooltip.show(r.left + x * scale, r.top + (m.top + ph * 0.35) * scale, fmtDay(M.start + i, { weekday: true }), rows, note);
    },
  });

  host.replaceChildren(svg);
  const legend = [h("span", { class: "legend-item" }, key("line cur"), String(M.year)),
    h("span", { class: "legend-item" }, key("line plan"), "Plan")];
  if (M.hasPrev) legend.push(h("span", { class: "legend-item" }, key("line prev"), String(M.year - 1)));
  $("#legend-cum").replaceChildren(...legend);
}

/* =====================================================================
   Chart 2: Monate – draußen und indoor gestapelt, Monatsplan als Strich
   ===================================================================== */
function barPath(x, y, w, ht, r) {
  r = Math.min(r, w / 2, ht);
  if (r <= 0) return `M${x},${y}h${w}v${ht}h${-w}Z`;
  return `M${x},${y + ht}V${y + r}A${r},${r} 0 0 1 ${x + r},${y}H${x + w - r}A${r},${r} 0 0 1 ${x + w},${y + r}V${y + ht}Z`;
}

function renderMonthly(M) {
  const host = $("#chart-month");
  const W = Math.max(host.clientWidth, 280);
  const H = W < 520 ? 220 : 260;
  const m = { top: 22, right: 8, bottom: 26, left: 46 };
  const pw = W - m.left - m.right;
  const ph = H - m.top - m.bottom;
  const { max: yMax, step } = niceScale(Math.max(...M.months.map((mo) => Math.max(mo.total, mo.plan))) * 1.1, 4);
  const yAt = (v) => m.top + ph - (v / yMax) * ph;
  const band = pw / 12;
  const bw = Math.min(24, band * 0.62);
  const GAP = 2;

  const svg = s("svg", {
    viewBox: `0 0 ${W} ${H}`, width: W, height: H, class: "chart-svg", tabindex: 0, role: "img",
    "aria-label": "Kilometer pro Monat, draußen und indoor, mit Monatsplan. Pfeiltasten wechseln den Monat.",
  });
  for (let v = 0; v <= yMax + 1e-6; v += step) {
    svg.append(s("line", { x1: m.left, x2: W - m.right, y1: yAt(v), y2: yAt(v), class: v === 0 ? "axis" : "grid" }));
    svg.append(s("text", { x: m.left - 8, y: yAt(v), class: "tick", "text-anchor": "end", "dominant-baseline": "middle" }, fmt0(v)));
  }

  const bars = M.months.map((mo, i) => {
    const cx = m.left + band * (i + 0.5);
    const x0 = cx - bw / 2;
    const g = s("g", { class: "bar" });
    const base = yAt(0);
    const hOut = (mo.out / yMax) * ph;
    const hIn = (mo.inn / yMax) * ph;
    const segs = [];
    if (hOut > 0.5) segs.push({ y: base - hOut, ht: hOut, cls: "out" });
    if (hIn > 0.5) segs.push({ y: base - hOut - hIn, ht: hIn, cls: "in" });
    segs.forEach((sg, k) => {
      const ht = k > 0 ? sg.ht - GAP : sg.ht;          // Lücke zum Segment darunter
      if (ht > 0.5) g.append(s("path", { d: barPath(x0, sg.y, bw, ht, k === segs.length - 1 ? 4 : 0), class: `seg ${sg.cls}` }));
    });
    const ext = clamp((band - bw) / 2 - 3, 0, 4);   // Planstriche benachbarter Monate berühren sich nicht
    g.append(s("line", {
      x1: x0 - ext, x2: x0 + bw + ext, y1: yAt(mo.plan), y2: yAt(mo.plan),
      class: mo.started ? "plan-tick" : "plan-tick future",
    }));
    if (mo.current && mo.total > 0) {
      g.append(s("text", { x: cx, y: Math.min(yAt(mo.total), yAt(mo.plan)) - 8, class: "label strong", "text-anchor": "middle" }, fmt0(mo.total)));
    }
    svg.append(g);
    svg.append(s("text", { x: cx, y: H - 6, class: "tick", "text-anchor": "middle" }, band >= 30 ? mo.short : mo.short[0]));
    return g;
  });

  attachHover(svg, {
    W, count: 12,
    initial: () => Math.max(M.months.findIndex((mo) => mo.current), 0),
    indexAt: (px) => (px < m.left || px > W - m.right ? null : clamp(Math.floor((px - m.left) / band), 0, 11)),
    hide: () => { svg.classList.remove("hovering"); bars.forEach((b) => b.classList.remove("active")); tooltip.hide(); },
    show: (i) => {
      const mo = M.months[i];
      svg.classList.add("hovering");
      bars.forEach((b, k) => b.classList.toggle("active", k === i));
      const r = svg.getBoundingClientRect();
      const scale = r.width / W;
      const rows = mo.started
        ? [{ value: `${fmt0(mo.total)} km`, name: "gesamt" },
          { key: "out", value: `${fmt0(mo.out)} km`, name: "draußen" },
          { key: "in", value: `${fmt0(mo.inn)} km`, name: "indoor" },
          { key: "plan", value: `${fmt0(mo.plan)} km`, name: "Monatsplan" }]
        : [{ key: "plan", value: `${fmt0(mo.plan)} km`, name: "Monatsplan" }];
      const note = mo.started && !mo.current ? `${signed(mo.total - mo.plan)} km zum Monatsplan` : null;
      tooltip.show(r.left + (m.left + band * (i + 0.5)) * scale,
        r.top + Math.min(yAt(mo.total), yAt(mo.plan)) * scale, `${mo.name} ${M.year}`, rows, note);
    },
  });

  host.replaceChildren(svg);
  $("#legend-month").replaceChildren(
    h("span", { class: "legend-item" }, key("rect out"), "draußen"),
    h("span", { class: "legend-item" }, key("rect in"), "indoor"),
    h("span", { class: "legend-item" }, key("tick plan"), "Monatsplan"),
  );
}

function renderMonthTable(M) {
  const head = h("tr", {}, ["Monat", "draußen", "indoor", "gesamt", "Plan", "kumuliert", "Plan kumuliert"]
    .map((t, i) => h("th", { class: i ? "num" : null, scope: "col" }, t)));
  const rows = M.months.map((mo) => h("tr", {},
    h("td", {}, mo.name),
    ...(mo.started
      ? [mo.out, mo.inn, mo.total, mo.plan, mo.cum, mo.planCum].map((v) => h("td", { class: "num" }, fmt0(v)))
      : [h("td", { class: "num" }, "–"), h("td", { class: "num" }, "–"), h("td", { class: "num" }, "–"),
        h("td", { class: "num" }, fmt0(mo.plan)), h("td", { class: "num" }, "–"), h("td", { class: "num" }, fmt0(mo.planCum))])));
  const foot = h("tr", {}, h("td", {}, "Summe"),
    ...[M.outdoor, M.indoor, M.total, M.goal].map((v) => h("td", { class: "num" }, fmt0(v))),
    h("td", {}), h("td", {}));
  $("#table-month").replaceChildren(h("thead", {}, head), h("tbody", {}, rows), h("tfoot", {}, foot));
}

/* =====================================================================
   Indoor/draußen, Meilensteine, letzte Fahrten, Fußzeile
   ===================================================================== */
function renderSplit(M) {
  const box = $("#split");
  if (M.total <= 0) {
    box.replaceChildren(h("p", { class: "meta", style: "margin-top:12px" }, "Noch keine Fahrten in diesem Jahr."));
    return;
  }
  const parts = [
    { cls: "out", name: "draußen", km: M.outdoor },
    { cls: "in", name: "indoor (Zwift)", km: M.indoor },
  ];
  const pctOf = (v) => (v / M.total) * 100;
  const bar = h("div", { class: "seg-bar", role: "img",
    "aria-label": parts.map((p) => `${p.name} ${fmt0(p.km)} km, ${fmt0(pctOf(p.km))} %`).join("; ") },
  parts.filter((p) => p.km > 0).map((p) => h("span", { class: `key ${p.cls}`, style: `flex:${p.km} 1 0` })));
  const legend = h("ul", { class: "split-legend" }, parts.map((p) => h("li", {},
    key(`rect ${p.cls}`), h("span", {}, p.name), h("span", { class: "num" }, `${fmt0(p.km)} km`),
    h("span", { class: "pct" }, `${fmt0(pctOf(p.km))} %`))));

  const L = M.longest;
  const stats = h("dl", { class: "stats" },
    h("div", {}, h("dt", {}, "Fahrten"), h("dd", {}, fmt0(M.rides.length))),
    h("div", {}, h("dt", {}, "Fahrzeit"), h("dd", {}, fmt0(M.hours), h("small", {}, " h"))),
    h("div", {}, h("dt", {}, "Höhenmeter"), h("dd", {}, fmt0(M.elevation))),
    h("div", {}, h("dt", {}, "Längste Fahrt"),
      h("dd", {}, L ? fmt0(L.km) : "–", L ? h("small", {}, ` km · ${fmtDay(L.day, { short: true })}`) : null)));
  box.replaceChildren(bar, legend, stats);
}

function renderMilestones(M) {
  const nextIdx = M.milestones.findIndex((ms) => ms.day == null);
  $("#milestones").replaceChildren(...M.milestones.map((ms, i) => {
    const cls = ms.day != null ? "done" : i === nextIdx ? "next" : "todo";
    const sub = ms.day != null ? fmtDay(ms.day, { short: true })
      : i === nextIdx ? `noch ${fmt0(ms.km - M.total)} km` : "";
    return h("li", { class: cls }, h("strong", {}, `${fmt0(ms.km)} km`), h("small", {}, sub || " "));
  }));
}

function renderRecent(M) {
  const table = $("#recent");
  if (!M.recent.length) {
    table.replaceChildren(h("tbody", {}, h("tr", {}, h("td", {}, "Noch keine Fahrten."))));
    return;
  }
  table.replaceChildren(
    h("thead", {}, h("tr", {}, h("th", { scope: "col" }, "Datum"), h("th", { scope: "col" }, "Art"),
      h("th", { class: "num", scope: "col" }, "km"), h("th", { class: "num", scope: "col" }, "Zeit"),
      h("th", { class: "num", scope: "col" }, "Hm"))),
    h("tbody", {}, M.recent.map((r) => h("tr", {},
      h("td", {}, fmtDay(r.day, { short: true, weekday: true })),
      h("td", {}, h("span", { class: "type" }, key(`rect ${r.indoor ? "in" : "out"}`), r.indoor ? "indoor" : "draußen")),
      h("td", { class: "num" }, fmt1(r.km)),
      h("td", { class: "num" }, r.min ? fmtDuration(r.min) : "–"),
      h("td", { class: "num" }, fmt0(r.hm))))));
}

function renderFooter(data) {
  const src = data.source === "demo" ? "Demodaten" : "Strava";
  const dup = data.duplicates_ignored ? ` · ${data.duplicates_ignored} doppelte Aufzeichnungen nicht gezählt` : "";
  $("#footer").textContent = `Quelle: ${src}${dup}`;
}

/* =====================================================================
   Laden & Aktualisieren
   ===================================================================== */
const state = { data: null, model: null, loadedAt: 0, width: 0 };

function renderCharts() {
  if (!state.model) return;
  renderCumulative(state.model);
  renderMonthly(state.model);
}

function renderAll() {
  const data = state.data;
  const M = buildModel(data, new Date());
  state.model = M;
  renderHeader(M, data);
  renderNotices(data);
  renderHero(M);
  renderTiles(M);
  renderCharts();
  renderMonthTable(M);
  renderSplit(M);
  renderMilestones(M);
  renderRecent(M);
  renderFooter(data);
}

async function load() {
  try {
    const res = await fetch(`data.json?t=${Date.now()}`, { cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    state.data = await res.json();
    state.loadedAt = Date.now();
    renderAll();
  } catch (err) {
    console.error(err);
    $("#updated").textContent = "";
    $("#notices").replaceChildren(h("p", { class: "notice warn" }, h("span", { class: "icon", "aria-hidden": "true" }, "!"),
      h("span", {}, h("strong", {}, "Keine Daten gefunden. "),
        "Lokal zuerst „python scripts/demo_data.py“ oder „python scripts/fetch_strava.py“ ausführen.")));
  }
}

new ResizeObserver(() => {
  const w = $("#chart-cum").clientWidth;
  if (w && w !== state.width) {
    state.width = w;
    tooltip.hide();
    renderCharts();
  }
}).observe($("#chart-cum"));

document.addEventListener("visibilitychange", () => {
  if (!document.hidden && Date.now() - state.loadedAt > 10 * 60e3) load();
});
setInterval(() => { if (!document.hidden) load(); }, RELOAD_EVERY_MS);
window.addEventListener("scroll", () => tooltip.hide(), { passive: true });

load();
