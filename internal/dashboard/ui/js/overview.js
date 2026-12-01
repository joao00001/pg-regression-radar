// What the Overview board's panels decide, apart from drawing it, so it runs under
// `node --test`: which part of the time axis is shown, how deploys are laid in lanes,
// the added database time per deploy, and one query followed across deploys.
// The panels only draw what this returns; none of it reads the DOM.

import { tone, labelUnits } from './model.js';
import { parts } from './time.js';

export const TONES = ['regressed', 'acted', 'watching', 'quiet', 'ok'];
const rank = (t) => TONES.indexOf(t);
export const atOf = (d) => Date.parse(d.at);

// ---- the part of the time axis on screen ---------------------------------------------------

// The board's range, or the part of it the person zoomed to. `range` is { from, to } in ms.
export function domainOf(range, zoom) {
  const lo = range.from, hi = range.to;
  if (zoom && Number.isFinite(zoom.from) && Number.isFinite(zoom.to) && zoom.to > zoom.from) {
    return { from: Math.max(lo, zoom.from), to: Math.min(hi, zoom.to) };
  }
  return { from: lo, to: hi };
}

// A dragged stretch of the axis becomes a zoom: ordered, kept inside what is shown, and
// null when it is too short to mean anything (a click, not a drag).
export const MIN_ZOOM_MS = 2 * 60e3;
export function zoomFromDrag(a, b, domain, minMs = MIN_ZOOM_MS) {
  const from = Math.max(domain.from, Math.min(a, b)), to = Math.min(domain.to, Math.max(a, b));
  return to - from >= minMs ? { from, to } : null;
}

// Zoom in (factor < 1) or out (factor > 1) around a point of the axis, never past
// the board's range. Zooming out to the whole range clears the zoom (null).
export function zoomBy(domain, range, factor, around = (domain.from + domain.to) / 2, minMs = MIN_ZOOM_MS) {
  const span = Math.max(minMs, (domain.to - domain.from) * factor);
  if (span >= range.to - range.from) return null;
  const frac = (around - domain.from) / (domain.to - domain.from || 1);
  let from = around - frac * span;
  from = Math.min(Math.max(from, range.from), range.to - span);
  return { from, to: from + span };
}

// The part of what was read that falls in the zoom.
export function inZoom(deploys, zoom) {
  if (!zoom) return deploys;
  return (deploys || []).filter((d) => { const t = atOf(d); return t >= zoom.from && t <= zoom.to; });
}

// ---- ticks ---------------------------------------------------------------------------------

const STEPS = [60e3, 5 * 60e3, 10 * 60e3, 15 * 60e3, 30 * 60e3, 3600e3, 2 * 3600e3, 3 * 3600e3, 6 * 3600e3, 12 * 3600e3, 86400e3, 2 * 86400e3, 7 * 86400e3, 14 * 86400e3];

// How far the zone shown is from UTC at ms, so ticks fall on that zone's hours and days.
function wallOffset(ms) {
  const p = parts(ms);
  return Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi) - (ms - (ms % 60e3));
}

// Round times inside the domain, about `want` of them, on the zone's own boundaries.
export function timeTicks(domain, want = 6) {
  const span = domain.to - domain.from;
  if (!(span > 0)) return [];
  const step = STEPS.reduce((best, s) => (Math.abs(span / s - want) < Math.abs(span / best - want) ? s : best));
  const off = wallOffset(domain.from);
  const out = [];
  for (let t = Math.ceil((domain.from + off) / step) * step - off; t <= domain.to; t += step) out.push({ at: t, step });
  return out;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const p2 = (n) => String(n).padStart(2, '0');
// A tick's label: the clock for steps under a day, the date for longer ones.
export function tickLabel(t) {
  const p = parts(t.at);
  return t.step >= 86400e3 ? `${p.d} ${MONTHS[p.mo - 1]}` : `${p2(p.h)}:${p2(p.mi)}`;
}

// ---- lanes ---------------------------------------------------------------------------------

export const GROUPS = ['app', 'namespace', 'all'];
const laneKey = (d, by) => (by === 'all' ? 'all deploys' : by === 'namespace' ? d.namespace : `${d.namespace}/${d.app}`);
const laneName = (d, by) => (by === 'all' ? 'All deploys' : by === 'namespace' ? d.namespace : d.app);

// Deploys inside the domain, one lane per app (or namespace, or none). The lanes with the
// worst state come first and, among equals, the one that deployed most recently, so
// what needs a look is at the top. `more` counts the lanes left out by `limit`.
export function lanes(deploys, domain, { by = 'app', limit = 12 } = {}) {
  const map = new Map();
  for (const d of deploys || []) {
    const t = atOf(d);
    if (!(t >= domain.from && t <= domain.to)) continue;
    const key = laneKey(d, by);
    if (!map.has(key)) map.set(key, { key, name: laneName(d, by), namespace: by === 'app' ? d.namespace : '', deploys: [] });
    map.get(key).deploys.push(d);
  }
  const all = [...map.values()];
  for (const l of all) {
    l.deploys.sort((a, b) => atOf(a) - atOf(b));
    l.worst = l.deploys.reduce((w, d) => (rank(tone(d)) < rank(w) ? tone(d) : w), 'ok');
    l.last = atOf(l.deploys[l.deploys.length - 1]);
  }
  all.sort((a, b) => rank(a.worst) - rank(b.worst) || b.last - a.last || a.key.localeCompare(b.key));
  return { lanes: all.slice(0, limit), more: Math.max(0, all.length - limit), total: all.length };
}

// ---- added database time -------------------------------------------------------------------

// The supported added database time of a deploy, from its latest judgement; null until
// there is one. It is a share of the database's time, so 0.04 is four percent.
export function impactOf(d) {
  const v = d && d.latest ? d.latest.impact : null;
  return Number.isFinite(v) && v >= 0 ? v : null;
}

// One bar per judged deploy in the domain, oldest first, and how many were left out
// because they have not been judged yet.
export function impactBars(deploys, domain) {
  const bars = [];
  let unjudged = 0;
  for (const d of deploys || []) {
    const t = atOf(d);
    if (!(t >= domain.from && t <= domain.to)) continue;
    const impact = impactOf(d);
    if (impact === null) { unjudged++; continue; }
    bars.push({ id: d.id, at: t, impact, tone: tone(d), deploy: d });
  }
  bars.sort((a, b) => a.at - b.at);
  return { bars, unjudged, max: bars.reduce((m, b) => Math.max(m, b.impact), 0) };
}

// Deploys per slice of the domain, split by state: the same data as the timeline
// with the time axis cut into n equal slices instead of one marker each.
export function buckets(deploys, domain, n = 24) {
  const w = (domain.to - domain.from) / n;
  const out = Array.from({ length: n }, (_, i) => ({ from: domain.from + i * w, to: domain.from + (i + 1) * w, counts: Object.fromEntries(TONES.map((t) => [t, 0])), total: 0 }));
  if (!(w > 0)) return out;
  for (const d of deploys || []) {
    const t = atOf(d);
    if (!(t >= domain.from && t <= domain.to)) continue;
    const b = out[Math.min(n - 1, Math.floor((t - domain.from) / w))];
    b.counts[tone(d)]++;
    b.total++;
  }
  return out;
}

// ---- one query across deploys --------------------------------------------------------------

const lastEval = (c) => (c && c.history && c.history.length ? c.history[c.history.length - 1] : null);

// The queries that appear in the judgements of the deploys in the domain, the ones seen in
// the most deploys first (a query seen once has no history to show), then the ones flagged
// most often, then the one that moved furthest. Names are those of the evidence table.
export function queryChoices(cases, domain) {
  const list = [...(cases instanceof Map ? cases.values() : cases || [])].filter((c) => { const t = atOf(c); return t >= domain.from && t <= domain.to; });
  const names = labelUnits(...list.map((c) => (lastEval(c) || {}).units));
  const by = new Map();
  for (const c of list) {
    for (const u of (lastEval(c) || {}).units || []) {
      if (!by.has(u.key)) by.set(u.key, { key: u.key, label: names.get(u.key), deploys: 0, flagged: 0, worst: 0 });
      const q = by.get(u.key);
      q.deploys++;
      if (u.rejected) q.flagged++;
      if (Number.isFinite(u.ratio) && u.ratio > 0) q.worst = Math.max(q.worst, u.ratio, 1 / u.ratio);
    }
  }
  return [...by.values()].sort((a, b) => b.deploys - a.deploys || b.flagged - a.flagged || b.worst - a.worst || a.label.localeCompare(b.label));
}

// What one query did in each deploy that judged it, oldest first, newest `limit` of them.
export function queryRuns(cases, key, domain, limit = 8) {
  const list = [...(cases instanceof Map ? cases.values() : cases || [])];
  const runs = [];
  for (const c of list) {
    const t = atOf(c);
    if (!(t >= domain.from && t <= domain.to)) continue;
    const u = ((lastEval(c) || {}).units || []).find((x) => x.key === key);
    if (!u) continue;
    runs.push({
      id: c.id, at: t, app: c.app, namespace: c.namespace, tone: tone(c), flagged: !!u.rejected,
      ratio: Number.isFinite(u.ratio) && u.ratio > 0 ? u.ratio : null,
      low: Number.isFinite(u.ratioLow) && u.ratioLow > 0 ? u.ratioLow : null,
      high: Number.isFinite(u.ratioHigh) && u.ratioHigh > 0 ? u.ratioHigh : null,
    });
  }
  runs.sort((a, b) => a.at - b.at);
  return runs.slice(-limit);
}

// The latency stretches of those runs: one polyline per deploy, with where the deploy is.
// `get(id, key)` is the board's series cache: { series, state }. Deploys whose series is
// still loading or was never recorded are counted, so the chart can say so.
export function latencyStretches(runs, key, get) {
  const stretches = [];
  let loading = 0, missing = 0;
  for (const r of runs) {
    const { series, state } = get(r.id, key);
    if (state === 'loading') { loading++; continue; }
    if (!series || !series.treatment || !series.treatment.length) { missing++; continue; }
    const points = series.treatment.map((p) => ({ at: Date.parse(p.at), ms: p.meanMs, n: p.n })).filter((p) => Number.isFinite(p.at) && Number.isFinite(p.ms));
    if (!points.length) { missing++; continue; }
    stretches.push({ run: r, deployAt: Date.parse(series.deployAt) || r.at, points });
  }
  return { stretches, loading, missing };
}
