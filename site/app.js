"use strict";

/* =====================================================================
   Einmal um die Welt – liest data.json (Fahrten) und route.js (Route)
   und rendert alles im Browser.
   ===================================================================== */

const DAY_MS = 86400000;
const MONTHS = ["Jan", "Feb", "Mär", "Apr", "Mai", "Jun", "Jul", "Aug", "Sep", "Okt", "Nov", "Dez"];
const MONTHS_LONG = ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli",
  "August", "September", "Oktober", "November", "Dezember"];
const WEEKDAYS = ["So", "Mo", "Di", "Mi", "Do", "Fr", "Sa"];
const SVG_NS = "http://www.w3.org/2000/svg";
const WORLD_URL = "https://cdn.jsdelivr.net/npm/world-atlas@2/countries-110m.json";
const STALE_AFTER_H = 3;          // Job läuft stündlich
const RELOAD_EVERY_MS = 30 * 60e3;
const PACE_WINDOW_DAYS = 90;      // Tempo für die Ankunfts-Hochrechnung

const nf0 = new Intl.NumberFormat("de-DE", { maximumFractionDigits: 0 });
const nf1 = new Intl.NumberFormat("de-DE", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const fmt0 = (v) => nf0.format(Math.round(v));
const fmt1 = (v) => nf1.format(v);
const signed = (v) => (Math.round(v) >= 0 ? "+" : "−") + fmt0(Math.abs(v));
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const sum = (arr, f) => arr.reduce((acc, x) => acc + f(x), 0);
const $ = (sel) => document.querySelector(sel);
const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

/* ---------- Tage als ganze Zahlen (UTC-basiert, Sommerzeit spielt keine Rolle) ---------- */
const dayNumber = (y, m, d) => Math.round(Date.UTC(y, m, d) / DAY_MS);
const isoToDay = (iso) => {
  const [y, m, d] = iso.split("-").map(Number);
  return dayNumber(y, m - 1, d);
};
const dayDate = (n) => new Date(n * DAY_MS);
const weekStartOf = (n) => n - ((dayDate(n).getUTCDay() + 6) % 7);   // Montag
function fmtDay(n, { short = false, weekday = false, year = false } = {}) {
  const d = dayDate(n);
  let text = `${d.getUTCDate()}. ${(short ? MONTHS : MONTHS_LONG)[d.getUTCMonth()]}`;
  if (year) text += ` ${d.getUTCFullYear()}`;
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
   Route: Großkreis-Etappen, Position auf der Route
   ===================================================================== */
const R_EARTH = 6371;
const rad = (d) => (d * Math.PI) / 180;
const deg = (r) => (r * 180) / Math.PI;

function haversineKm(a, b) {
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R_EARTH * Math.asin(Math.sqrt(x));
}
function toVec(p) {
  const la = rad(p.lat);
  const lo = rad(p.lng);
  return [Math.cos(la) * Math.cos(lo), Math.cos(la) * Math.sin(lo), Math.sin(la)];
}
/* Punkt bei Anteil f (0..1) auf dem Großkreis von a nach b */
function slerp(a, b, f) {
  const d = haversineKm(a, b) / R_EARTH;
  if (d < 1e-9) return { lat: a.lat, lng: a.lng };
  const va = toVec(a);
  const vb = toVec(b);
  const A = Math.sin((1 - f) * d) / Math.sin(d);
  const B = Math.sin(f * d) / Math.sin(d);
  const v = [0, 1, 2].map((i) => A * va[i] + B * vb[i]);
  return { lat: deg(Math.atan2(v[2], Math.hypot(v[0], v[1]))), lng: deg(Math.atan2(v[1], v[0])) };
}

function buildRoute(points) {
  const stations = points.map((p) => ({ ...p, at: 0 }));
  const legs = [];
  let cum = 0;
  for (let i = 1; i < stations.length; i++) {
    const from = stations[i - 1];
    const to = stations[i];
    const km = haversineKm(from, to);
    legs.push({ from, to, km, start: cum, end: cum + km, sea: to.sea || null, region: to.region });
    cum += km;
    to.at = cum;
  }
  const regions = [];
  for (const leg of legs) {
    const last = regions[regions.length - 1];
    if (last && last.name === leg.region) last.end = leg.end;
    else regions.push({ name: leg.region, start: leg.start, end: leg.end });
  }
  return { stations, legs, regions, total: cum };
}

function locate(route, km) {
  const k = clamp(km, 0, route.total);
  let i = route.legs.findIndex((l) => k < l.end);
  if (i < 0) i = route.legs.length - 1;
  const leg = route.legs[i];
  const f = clamp((k - leg.start) / leg.km, 0, 1);
  return { leg, index: i, f, pos: slerp(leg.from, leg.to, f), toNext: leg.end - k };
}

/* Punkte entlang der Route zwischen zwei Kilometerständen, für die Linien auf dem Globus */
function routePoints(route, fromKm, toKm, stepKm = 40) {
  const pts = [];
  for (const leg of route.legs) {
    if (leg.end <= fromKm || leg.start >= toKm) continue;
    const a = Math.max(fromKm, leg.start);
    const b = Math.min(toKm, leg.end);
    const n = Math.max(1, Math.ceil((b - a) / stepKm));
    for (let j = 0; j <= n; j++) {
      const p = slerp(leg.from, leg.to, (a + ((b - a) * j) / n - leg.start) / leg.km);
      pts.push([p.lat, p.lng]);
    }
  }
  return pts;
}

/* =====================================================================
   Kennzahlen berechnen
   ===================================================================== */
function buildModel(data, route, now) {
  const start = isoToDay(data.start_date);
  const today = dayNumber(now.getFullYear(), now.getMonth(), now.getDate());
  const dayFraction = (now.getHours() * 3600 + now.getMinutes() * 60 + now.getSeconds()) / 86400;
  const elapsedDays = Math.max(0, today - start + dayFraction);

  const rides = data.rides.map((r) => ({ ...r, day: isoToDay(r.date) }))
    .filter((r) => r.day >= start)
    .sort((a, b) => a.day - b.day);
  let run = 0;
  for (const r of rides) { run += r.km; r.cum = run; }
  const total = run;
  const indoor = sum(rides.filter((r) => r.indoor), (r) => r.km);
  const phase = today < start ? "upcoming" : total >= route.total ? "arrived" : "running";
  const where = locate(route, total);
  const dayReaching = (km) => {
    const r = rides.find((x) => x.cum >= km - 1e-6);
    return r ? r.day : null;
  };

  const stations = route.stations.map((st, i) => {
    const reached = i === 0 ? phase !== "upcoming" : total >= st.at - 1e-6;
    return { ...st, index: i, reached, day: reached ? (i === 0 ? start : dayReaching(st.at)) : null };
  });
  const nextIdx = stations.findIndex((st) => !st.reached);   // -1 = angekommen

  // Tempo und Ankunft
  const paceDays = Math.min(PACE_WINDOW_DAYS, elapsedDays);
  const paceKm = sum(rides.filter((r) => r.day > today - PACE_WINDOW_DAYS), (r) => r.km);
  const pace = elapsedDays >= 14 && paceKm > 0 ? paceKm / paceDays : null;
  const remaining = Math.max(route.total - total, 0);
  const arrivalDay = phase === "arrived" ? dayReaching(route.total)
    : pace ? today + Math.ceil(remaining / pace) : null;
  const avgPerDay = elapsedDays >= 1 ? total / elapsedDays : 0;

  // Wochen (Mo–So) und Monat
  const weekKm = new Map();
  for (const r of rides) {
    const w = weekStartOf(r.day);
    weekKm.set(w, (weekKm.get(w) || 0) + r.km);
  }
  const thisWeek = weekStartOf(today);
  const thisWeekKm = weekKm.get(thisWeek) || 0;
  let streak = 0;
  for (let w = thisWeekKm > 0 ? thisWeek : thisWeek - 7; (weekKm.get(w) || 0) > 0; w -= 7) streak++;

  const monthIndex = (day) => { const d = dayDate(day); return d.getUTCFullYear() * 12 + d.getUTCMonth(); };
  const curMonth = monthIndex(today);
  const startMonth = monthIndex(start);
  const monthKm = sum(rides.filter((r) => monthIndex(r.day) === curMonth), (r) => r.km);
  const first = phase === "upcoming" ? startMonth : Math.max(startMonth, curMonth - 11);
  const last = Math.max(first + 5, phase === "upcoming" ? first : curMonth);
  const months = [];
  for (let idx = first; idx <= last; idx++) {
    const inMonth = rides.filter((r) => monthIndex(r.day) === idx);
    const out = sum(inMonth.filter((r) => !r.indoor), (r) => r.km);
    const inn = sum(inMonth.filter((r) => r.indoor), (r) => r.km);
    months.push({
      y: Math.floor(idx / 12), m: idx % 12, out, inn, total: out + inn,
      current: idx === curMonth, future: idx > curMonth,
    });
  }

  return {
    start, today, elapsedDays, phase, rides, total, indoor, outdoor: total - indoor,
    where, stations, nextIdx, pace, paceDays, remaining, arrivalDay, avgPerDay,
    avgPerWeek: elapsedDays >= 7 ? avgPerDay * 7 : null,
    avgPerMonth: elapsedDays >= 28 ? avgPerDay * 30.44 : null,
    thisWeekKm, monthKm, curMonthIdx: curMonth % 12, streak, months,
    longest: rides.reduce((best, r) => (!best || r.km > best.km ? r : best), null),
    hours: sum(rides, (r) => r.min) / 60,
    elevation: sum(rides, (r) => r.hm),
    recent: rides.slice(-6).reverse(),
  };
}

/* =====================================================================
   Kopf, Hinweise, Hero, Etappen-Leiste
   ===================================================================== */
function renderHeader(M, route, data) {
  document.title = `${fmt0(M.total)} / ${fmt0(route.total)} km · Um die Welt`;
  const at = new Date(data.generated_at);
  const time = at.toLocaleString("de-DE", { day: "numeric", month: "numeric", hour: "2-digit", minute: "2-digit" });
  $("#updated").textContent = `Stand ${time} Uhr`;
}

function renderNotices(data) {
  const box = $("#notices");
  box.replaceChildren();
  const notice = (cls, icon, strong, text) => h("p", { class: `notice ${cls}` },
    h("span", { class: "icon", "aria-hidden": "true" }, icon), h("span", {}, h("strong", {}, strong), text));
  if (data.source === "demo") {
    box.append(notice("", "i", "Demodaten. ", "Echte Werte erscheinen, sobald Strava eingerichtet ist (siehe README)."));
    return;
  }
  const ageH = (Date.now() - new Date(data.generated_at)) / 3600e3;
  if (ageH > STALE_AFTER_H) {
    box.append(notice("warn", "!", `Daten sind ${fmt0(ageH)} Stunden alt. `,
      "Prüfe auf GitHub unter Actions, ob der Lauf „Dashboard aktualisieren“ fehlschlägt."));
  }
}

function renderHero(M, route) {
  $("#hero-label").textContent = M.phase === "upcoming"
    ? `Start am ${fmtDay(M.start, { year: true })} in München`
    : `Gefahren seit ${fmtDay(M.start, { year: true })}`;
  $("#total").textContent = fmt0(M.total);
  const pct = Math.min((M.total / route.total) * 100, 100);
  $("#hero-sub").textContent = `von ${fmt0(route.total)} km · ${fmt1(pct)} % der Weltumrundung`;

  const status = $("#status");
  const where = $("#where");
  const setStatus = (cls, icon, text) => {
    status.className = `status ${cls}`;
    status.replaceChildren(h("span", { class: "icon", "aria-hidden": "true" }, icon), h("span", {}, text));
  };
  const leg = M.where.leg;
  if (M.phase === "upcoming") {
    const days = M.start - M.today;
    setStatus("", "●", days === 1 ? "Morgen geht es los" : `Noch ${days} Tage bis zum Start`);
    where.textContent = `Erste Etappe: München → ${route.stations[1].name}, ${fmt0(route.legs[0].km)} km`;
  } else if (M.phase === "arrived") {
    setStatus("good", "✓", "Zurück in München!");
    where.textContent = `Weltumrundung geschafft am ${fmtDay(M.arrivalDay, { year: true })}`
      + (M.total > route.total ? ` · ${fmt0(M.total - route.total)} km Zugabe` : "");
  } else {
    setStatus("", leg.sea ? "🌊" : "🚴", leg.sea ? leg.sea : `Unterwegs nach ${leg.to.name}`);
    where.textContent = `Noch ${fmt0(M.where.toNext)} km bis ${leg.to.name} · zuletzt in ${leg.from.name}`;
  }
}

function renderRouteBar(M, route) {
  const box = $("#route-bar");
  const share = clamp(M.total / route.total, 0, 1);
  const track = h("div", { class: "route-track", role: "img",
    "aria-label": `${fmt1(share * 100)} % der Route geschafft` },
  route.regions.map((rg) => {
    const fill = clamp((M.total - rg.start) / (rg.end - rg.start), 0, 1);
    return h("div", { class: "route-seg", style: `flex:${rg.end - rg.start} 1 0` },
      h("div", { class: "route-fill", style: `width:${fill * 100}%` }));
  }));
  const marker = h("span", { class: "route-bike", style: `left:clamp(11px, ${share * 100}%, calc(100% - 11px))`, "aria-hidden": "true" }, "🚴");
  const labels = h("div", { class: "route-labels", "aria-hidden": "true" },
    route.regions.map((rg) => h("span", { style: `flex:${rg.end - rg.start} 1 0` }, rg.name)));
  box.replaceChildren(h("div", { class: "route-wrap" }, track, marker), labels);
  // Abschnittsnamen, die nicht in ihr Segment passen, werden ausgeblendet statt abgeschnitten
  requestAnimationFrame(() => labels.querySelectorAll("span").forEach((sp) => {
    sp.classList.toggle("hide", sp.scrollWidth > sp.clientWidth + 1);
  }));
}

/* =====================================================================
   3D-Globus (globe.gl)
   ===================================================================== */
const G = { globe: null, land: null, failed: false, centered: false };

function initGlobe() {
  if (G.globe || G.failed) return G.globe;
  const host = $("#globe");
  try {
    if (typeof Globe !== "function") throw new Error("globe.gl wurde nicht geladen");
    let g = new Globe(host, { animateIn: false });
    if (typeof g === "function" && !host.querySelector("canvas")) g = g(host);   // ältere globe.gl-Versionen
    g.backgroundColor("rgba(0,0,0,0)")
      .showAtmosphere(true)
      .atmosphereAltitude(0.16)
      .width(host.clientWidth)
      .height(host.clientHeight);
    const controls = g.controls();
    controls.enableZoom = false;      // Mausrad scrollt die Seite, nicht den Globus
    controls.enablePan = false;
    controls.autoRotate = false;
    controls.rotateSpeed = 0.5;
    g.renderer().domElement.style.touchAction = "pan-y";   // senkrecht wischen scrollt die Seite
    G.globe = g;
    new ResizeObserver(() => g.width(host.clientWidth).height(host.clientHeight)).observe(host);
    loadLand();
  } catch (err) {
    console.error(err);
    G.failed = true;
    host.replaceChildren(h("p", { class: "globe-fallback" },
      "Der 3D-Globus konnte nicht geladen werden. Alle Zahlen stehen auf dieser Seite."));
    $("#recenter").hidden = true;
  }
  return G.globe;
}

/* Entfernt entartete Flächen (z. B. ein Ring aus vier gleichen Punkten bei Nordkorea),
   an denen die Hexagon-Berechnung von globe.gl sonst mit einem Fehler abbricht. */
function cleanGeometry(feature) {
  const solid = (ring) => new Set(ring.map((p) => p.join(","))).size >= 3;
  const g = feature.geometry;
  if (!g) return null;
  let polys = g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates : [];
  polys = polys.filter((rings) => rings.length && solid(rings[0])).map((rings) => rings.filter(solid));
  if (!polys.length) return null;
  return { ...feature, geometry: { type: "MultiPolygon", coordinates: polys } };
}

async function loadLand() {
  try {
    const topo = await (await fetch(WORLD_URL)).json();
    G.land = topojson.feature(topo, topo.objects.countries).features.map(cleanGeometry).filter(Boolean);
    applyGlobeTheme();
  } catch (err) {
    console.warn("Landkarte konnte nicht geladen werden", err);
  }
}

function applyGlobeTheme() {
  const g = G.globe;
  if (!g) return;
  const mat = g.globeMaterial();
  mat.color.set(css("--globe-sea"));
  if (mat.emissive) mat.emissive.set(css("--globe-sea"));
  if ("emissiveIntensity" in mat) mat.emissiveIntensity = 0.35;
  if ("shininess" in mat) mat.shininess = 0;
  g.atmosphereColor(css("--globe-atmo"));
  if (G.land) {
    const land = css("--globe-land");
    g.hexPolygonsData(G.land)
      .hexPolygonResolution(3)
      .hexPolygonMargin(0.38)
      .hexPolygonAltitude(0.004)
      .hexPolygonColor(() => land);
    if (typeof g.hexPolygonUseDots === "function") g.hexPolygonUseDots(true);
  }
  if (state.model) renderGlobeData(state.model, ROUTE);
}

function renderGlobeData(M, route) {
  const g = G.globe;
  if (!g) return;
  const done = Math.min(M.total, route.total);
  const accent = css("--series-1");
  const paths = [];
  if (done < route.total) paths.push({ pts: routePoints(route, done, route.total), color: css("--route-rest"), stroke: 0.35 });
  if (done > 0) paths.push({ pts: routePoints(route, 0, done), color: accent, stroke: 0.9 });
  g.pathsData(paths)
    .pathPoints("pts").pathPointLat((p) => p[0]).pathPointLng((p) => p[1]).pathPointAlt(0.01)
    .pathColor("color").pathStroke("stroke").pathTransitionDuration(0);

  const lastIdx = M.stations.length - 1;
  const muted = css("--route-station");
  g.pointsData(M.stations.slice(0, lastIdx).map((st) => ({
    lat: st.lat, lng: st.lng,
    color: st.reached ? accent : muted,
    r: st.index === M.nextIdx ? 0.5 : 0.3,
  })))
    .pointLat("lat").pointLng("lng").pointColor("color").pointRadius("r")
    .pointAltitude(0.011).pointResolution(16).pointsTransitionDuration(0);

  // globe.gl setzt transform auf das äußere Element; der Versatz sitzt deshalb im inneren span
  const mark = (cls, text) => h("div", { class: "globe-mark" }, h("span", { class: cls }, text));
  const home = route.stations[0];
  const markers = [{ lat: home.lat, lng: home.lng, alt: 0.012, el: mark("globe-label home", "München") }];
  if (M.nextIdx > 0 && M.nextIdx < lastIdx) {
    const nx = M.stations[M.nextIdx];
    markers.push({ lat: nx.lat, lng: nx.lng, alt: 0.012, el: mark("globe-label next", nx.name) });
  }
  const pos = M.where.pos;
  markers.push({ lat: pos.lat, lng: pos.lng, alt: 0.02, el: mark("globe-bike", "🚴") });
  g.htmlElementsData(markers).htmlLat("lat").htmlLng("lng").htmlAltitude("alt").htmlElement("el");

  if (!G.centered) { centerOnBike(0); G.centered = true; }
}

function centerOnBike(ms = 1200) {
  if (!G.globe || !state.model) return;
  const pos = state.model.where.pos;
  G.globe.pointOfView({ lat: clamp(pos.lat - 10, -60, 60), lng: pos.lng, altitude: 1.9 }, ms);
}

/* =====================================================================
   Kacheln und Stationen
   ===================================================================== */
function tile(label, value, unit, foot, extra) {
  return h("article", { class: "card tile" },
    h("p", { class: "label" }, label),
    h("p", { class: "value" }, value, unit ? h("small", {}, ` ${unit}`) : null),
    extra || null,
    h("p", { class: "foot" }, foot));
}

function renderTiles(M) {
  const tiles = [];
  const weekShare = M.avgPerWeek ? clamp((M.thisWeekKm / M.avgPerWeek) * 100, 0, 100) : 0;
  tiles.push(tile("Diese Woche", fmt0(M.thisWeekKm), "km",
    M.avgPerWeek
      ? (M.thisWeekKm >= M.avgPerWeek ? h("span", { class: "ok-mark" }, `✓ über deinem Schnitt von ${fmt0(M.avgPerWeek)} km`)
        : `Ø ${fmt0(M.avgPerWeek)} km pro Woche`)
      : "Woche läuft von Montag bis Sonntag",
    M.avgPerWeek ? h("div", { class: "mini-meter", role: "img", "aria-label": `${fmt0(weekShare)} % des Wochenschnitts` },
      h("div", { style: `width:${weekShare}%` })) : null));

  tiles.push(tile(`Im ${MONTHS_LONG[M.curMonthIdx]}`, fmt0(M.monthKm), "km",
    M.avgPerMonth ? `Ø ${fmt0(M.avgPerMonth)} km pro Monat` : "Schnitt nach dem ersten Monat"));

  let arrival = "–";
  let arrivalFoot = M.phase === "upcoming" ? "Hochrechnung ab der dritten Woche" : "nach den ersten zwei Wochen verfügbar";
  if (M.arrivalDay != null) {
    const d = dayDate(M.arrivalDay);
    arrival = `${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
    arrivalFoot = M.phase === "arrived" ? `angekommen am ${fmtDay(M.arrivalDay, { year: true })}`
      : `bei ${fmt1(M.pace)} km pro Tag (letzte ${fmt0(M.paceDays)} Tage)`;
  }
  tiles.push(tile(M.phase === "arrived" ? "Angekommen" : "Ankunft in München", arrival, null, arrivalFoot));

  tiles.push(tile("Wochen-Serie", String(M.streak), M.streak === 1 ? "Woche" : "Wochen",
    "in Folge mit mindestens einer Fahrt"));
  $("#tiles").replaceChildren(...tiles);
}

const stationsView = { all: false };

function renderStations(M, route) {
  const lastIdx = M.stations.length - 1;
  let from = 0;
  let to = Math.min(lastIdx, 4);
  if (M.phase === "running") { from = Math.max(0, M.nextIdx - 2); to = Math.min(lastIdx, M.nextIdx + 3); }
  if (M.phase === "arrived") { from = lastIdx - 3; to = lastIdx; }
  if (stationsView.all) { from = 0; to = lastIdx; }

  const items = [];
  for (let i = from; i <= to; i++) {
    const st = M.stations[i];
    const leg = i > 0 ? route.legs[i - 1] : null;
    if (i === M.nextIdx && M.phase === "running") {
      const done = M.total - leg.start;
      items.push(h("li", { class: "current" },
        h("span", { class: "dot", "aria-hidden": "true" }, "🚴"),
        h("div", { class: "st-main" },
          h("strong", {}, "Du bist hier"),
          h("div", { class: "mini-meter" }, h("div", { style: `width:${(done / leg.km) * 100}%` })),
          h("small", {}, `${fmt0(done)} von ${fmt0(leg.km)} km dieser Etappe`))));
    }
    const label = i === 0 ? `${st.name} · Start` : i === lastIdx ? `${st.name} · Ziel` : st.name;
    const otherYear = (day) => dayDate(day).getUTCFullYear() !== dayDate(M.today).getUTCFullYear();
    const right = i === 0 && !st.reached ? `Start ${fmtDay(M.start, { short: true, year: otherYear(M.start) })}`
      : st.reached ? (st.day != null ? fmtDay(st.day, { short: true, year: otherYear(st.day) }) : "")
        : `noch ${fmt0(st.at - M.total)} km`;
    items.push(h("li", { class: st.reached ? "done" : i === M.nextIdx ? "next" : "todo" },
      h("span", { class: "dot", "aria-hidden": "true" }),
      h("div", { class: "st-main" },
        h("strong", {}, label),
        leg && leg.sea ? h("small", { class: "sea" }, `🌊 ${leg.sea}`) : null),
      h("div", { class: "st-side" },
        h("span", {}, right),
        h("small", {}, `km ${fmt0(st.at)}`))));
  }
  $("#stations").replaceChildren(...items);
  const reached = M.stations.filter((st, i) => st.reached && i > 0).length;
  $("#stations-meta").textContent = `${reached} von ${lastIdx} erreicht`;
  $("#stations-toggle").textContent = stationsView.all ? "Weniger anzeigen" : "Ganze Route anzeigen";
}

/* =====================================================================
   Tooltip und Monatsdiagramm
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
    if (e.key === "ArrowLeft") { go(idx - 1); e.preventDefault(); }
    if (e.key === "ArrowRight") { go(idx + 1); e.preventDefault(); }
    if (e.key === "Escape") { idx = null; hide(); }
  });
}

function barPath(x, y, w, ht, r) {
  r = Math.min(r, w / 2, ht);
  if (r <= 0) return `M${x},${y}h${w}v${ht}h${-w}Z`;
  return `M${x},${y + ht}V${y + r}A${r},${r} 0 0 1 ${x + r},${y}H${x + w - r}A${r},${r} 0 0 1 ${x + w},${y + r}V${y + ht}Z`;
}

function renderMonthly(M) {
  const host = $("#chart-month");
  if (!M.rides.length) {
    host.replaceChildren(h("p", { class: "empty" }, "Sobald die ersten Fahrten da sind, erscheinen hier die Monatskilometer."));
    $("#legend-month").replaceChildren();
    return;
  }
  const W = Math.max(host.clientWidth, 280);
  const H = W < 520 ? 220 : 260;
  const m = { top: 22, right: 8, bottom: 26, left: 46 };
  const pw = W - m.left - m.right;
  const ph = H - m.top - m.bottom;
  const n = M.months.length;
  const avg = M.avgPerMonth;
  const { max: yMax, step } = niceScale(Math.max(...M.months.map((mo) => mo.total), avg || 0) * 1.1, 4);
  const yAt = (v) => m.top + ph - (v / yMax) * ph;
  const band = pw / n;
  const bw = Math.min(24, band * 0.62);
  const GAP = 2;

  const svg = s("svg", {
    viewBox: `0 0 ${W} ${H}`, width: W, height: H, class: "chart-svg", tabindex: 0, role: "img",
    "aria-label": "Kilometer pro Monat, draußen und indoor. Pfeiltasten wechseln den Monat.",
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
    if (mo.current && mo.total > 0) {
      g.append(s("text", { x: cx, y: yAt(mo.total) - 8, class: "label strong", "text-anchor": "middle" }, fmt0(mo.total)));
    }
    svg.append(g);
    const lbl = band >= 30 ? MONTHS[mo.m] : MONTHS[mo.m][0];
    svg.append(s("text", { x: cx, y: H - 6, class: "tick", "text-anchor": "middle" }, lbl));
    return g;
  });

  if (avg) {
    svg.append(s("line", { x1: m.left, x2: W - m.right, y1: yAt(avg), y2: yAt(avg), class: "avg-line" }));
    svg.append(s("text", { x: W - m.right, y: yAt(avg) - 6, class: "label", "text-anchor": "end" }, `Ø ${fmt0(avg)}`));
  }

  attachHover(svg, {
    W, count: n,
    initial: () => Math.max(M.months.findIndex((mo) => mo.current), 0),
    indexAt: (px) => (px < m.left || px > W - m.right ? null : clamp(Math.floor((px - m.left) / band), 0, n - 1)),
    hide: () => { svg.classList.remove("hovering"); bars.forEach((b) => b.classList.remove("active")); tooltip.hide(); },
    show: (i) => {
      const mo = M.months[i];
      svg.classList.add("hovering");
      bars.forEach((b, k) => b.classList.toggle("active", k === i));
      const r = svg.getBoundingClientRect();
      const scale = r.width / W;
      const rows = mo.future ? [] : [
        { value: `${fmt0(mo.total)} km`, name: "gesamt" },
        { key: "out", value: `${fmt0(mo.out)} km`, name: "draußen" },
        { key: "in", value: `${fmt0(mo.inn)} km`, name: "indoor" },
      ];
      const note = mo.future ? "noch nicht gefahren"
        : avg && !mo.current ? `${signed(mo.total - avg)} km zum Durchschnitt` : null;
      tooltip.show(r.left + (m.left + band * (i + 0.5)) * scale,
        r.top + yAt(Math.max(mo.total, avg || 0)) * scale, `${MONTHS_LONG[mo.m]} ${mo.y}`, rows, note);
    },
  });

  host.replaceChildren(svg);
  const legend = [
    h("span", { class: "legend-item" }, key("rect out"), "draußen"),
    h("span", { class: "legend-item" }, key("rect in"), "indoor"),
  ];
  if (avg) legend.push(h("span", { class: "legend-item" }, key("tick plan"), "Ø pro Monat"));
  $("#legend-month").replaceChildren(...legend);
}

function renderMonthTable(M) {
  const head = h("tr", {}, ["Monat", "draußen", "indoor", "gesamt"]
    .map((t, i) => h("th", { class: i ? "num" : null, scope: "col" }, t)));
  const rows = M.months.filter((mo) => !mo.future).map((mo) => h("tr", {},
    h("td", {}, `${MONTHS_LONG[mo.m]} ${mo.y}`),
    ...[mo.out, mo.inn, mo.total].map((v) => h("td", { class: "num" }, fmt0(v)))));
  const foot = h("tr", {}, h("td", {}, "Seit Start"),
    ...[M.outdoor, M.indoor, M.total].map((v) => h("td", { class: "num" }, fmt0(v))));
  $("#table-month").replaceChildren(h("thead", {}, head), h("tbody", {}, rows), h("tfoot", {}, foot));
}

/* =====================================================================
   Indoor/draußen, letzte Fahrten, Fußzeile
   ===================================================================== */
function renderSplit(M) {
  const box = $("#split");
  if (M.total <= 0) {
    box.replaceChildren(h("p", { class: "empty" }, "Noch keine Fahrten seit dem Start."));
    return;
  }
  const parts = [
    { cls: "out", name: "draußen", km: M.outdoor },
    { cls: "in", name: "indoor (Rolle)", km: M.indoor },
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

function renderRecent(M) {
  const table = $("#recent");
  if (!M.recent.length) {
    table.replaceChildren(h("tbody", {}, h("tr", {}, h("td", {}, "Noch keine Fahrten seit dem Start."))));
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

function renderFooter(data, route) {
  const src = data.source === "demo" ? "Demodaten" : "Strava";
  const dup = data.duplicates_ignored ? ` · ${data.duplicates_ignored} doppelte Aufzeichnungen nicht gezählt` : "";
  $("#footer").textContent = `Quelle: ${src}${dup} · Route: ${route.legs.length} Etappen, Überfahrten zählen mit`;
}

/* =====================================================================
   Laden & Aktualisieren
   ===================================================================== */
const ROUTE = buildRoute(window.ROUTE_POINTS);
const state = { data: null, model: null, loadedAt: 0, width: 0 };

function renderAll() {
  const data = state.data;
  const M = buildModel(data, ROUTE, new Date());
  state.model = M;
  renderHeader(M, ROUTE, data);
  renderNotices(data);
  renderHero(M, ROUTE);
  renderRouteBar(M, ROUTE);
  renderTiles(M);
  renderStations(M, ROUTE);
  renderSplit(M);
  renderMonthly(M);
  renderMonthTable(M);
  renderRecent(M);
  renderFooter(data, ROUTE);
  if (initGlobe()) renderGlobeData(M, ROUTE);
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

$("#recenter").addEventListener("click", () => centerOnBike());
$("#stations-toggle").addEventListener("click", () => {
  stationsView.all = !stationsView.all;
  if (state.model) renderStations(state.model, ROUTE);
});
new ResizeObserver(() => {
  const w = $("#chart-month").clientWidth;
  if (w && w !== state.width) {
    state.width = w;
    tooltip.hide();
    if (state.model) { renderMonthly(state.model); renderRouteBar(state.model, ROUTE); }
  }
}).observe($("#chart-month"));
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", applyGlobeTheme);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && Date.now() - state.loadedAt > 10 * 60e3) load();
});
setInterval(() => { if (!document.hidden) load(); }, RELOAD_EVERY_MS);
window.addEventListener("scroll", () => tooltip.hide(), { passive: true });

load();
