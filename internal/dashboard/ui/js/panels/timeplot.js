// What the panels with a time axis have in common: the axis and its ticks, the pointer
// that draws a cursor in every one of them, the drag that zooms, and the little tooltip.
// A panel hands over a `paint` that draws its data on the scale this makes.
import { h, s } from '../dom.js';
import { linear } from '../chartmath.js';
import * as R from '../range.js';
import { crosshair } from '../crosshair.js';
import { domainOf, zoomFromDrag, zoomBy, timeTicks, tickLabel } from '../overview.js';
import { tone, stateLabel, clock, percent, gradeOf } from '../model.js';

// The room left of the plot, the same in every panel so their time axes line up when stacked
// (the timeline puts its lane names there; the others put their value labels).
export const LEFT = 104;

// The range the board shows and the part of it on screen.
export function viewDomain(view) {
  const range = R.bounds(view.range, view.now);
  return { range, domain: domainOf(range, view.zoom) };
}

// A state as a shape as well as a colour. `r` is the radius; the colour comes from --t.
export function shape(t, cx, cy, r = 5) {
  const cls = `mk tone-${t}`;
  switch (t) {
    case 'regressed': return s('polygon', { class: cls, points: `${cx},${cy - r - 1} ${cx + r + 1},${cy + r} ${cx - r - 1},${cy + r}` });
    case 'acted': return s('rect', { class: cls, x: cx - r + 0.5, y: cy - r + 0.5, width: 2 * r - 1, height: 2 * r - 1 });
    case 'quiet': return s('polygon', { class: `${cls} hollow`, points: `${cx},${cy - r - 1} ${cx + r + 1},${cy} ${cx},${cy + r + 1} ${cx - r - 1},${cy}` });
    case 'watching': return s('circle', { class: `${cls} hollow`, cx, cy, r: r - 0.5 });
    default: return s('circle', { class: cls, cx, cy, r: r - 0.5 });
  }
}

// The stretch on screen as plain text, "08:10 – 09:48".
const span = (a, b) => `${clock(a)} \u2013 ${clock(b)}`;

// A small drawn + or −, so the buttons look the same everywhere instead of depending on a font.
const glyph = (plus) => s('svg', { viewBox: '0 0 10 10', width: 10, height: 10, 'aria-hidden': 'true', class: 'tp-glyph' },
  s('path', { d: plus ? 'M5 1v8M1 5h8' : 'M1 5h8', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.5, 'stroke-linecap': 'round' }));

// While a zoom is on: the stretch shown and a plain "Reset zoom". For the panel that owns the
// controls, also the zoom out / in buttons. The zoom is the board's, so any panel can clear it.
export function zoomControls(ctx, view, { buttons = false } = {}) {
  const { range, domain } = viewDomain(view);
  const kids = [];
  if (view.zoom) {
    kids.push(h('span', { class: 'tp-zoom' },
      h('span', { class: 'tp-range', title: `Showing ${span(domain.from, domain.to)} of the board's range`, text: span(domain.from, domain.to) }),
      h('button', { class: 'tp-reset', type: 'button', title: 'Back to the whole time range', onclick: () => ctx.actions.setZoom(null) }, 'Reset zoom')));
  }
  if (buttons) {
    kids.push(h('span', { class: 'tp-steps', role: 'group', 'aria-label': 'Zoom' },
      h('button', { class: 'tp-btn', type: 'button', 'aria-label': 'Zoom out', title: 'Zoom out', disabled: !view.zoom, onclick: () => ctx.actions.setZoom(zoomBy(domain, range, 2)) }, glyph(false)),
      h('button', { class: 'tp-btn', type: 'button', 'aria-label': 'Zoom in', title: 'Zoom in (or drag across the chart to pick a stretch)', onclick: () => ctx.actions.setZoom(zoomBy(domain, range, 0.5)) }, glyph(true))));
  }
  return h('span', { class: 'tp-ctl' }, kids);
}

// The text a deploy gets on hover, for any panel that draws deploys.
export function deployTip(d) {
  const t = tone(d), g = gradeOf(d), at = Date.parse(d.at);
  const impact = d.latest && Number.isFinite(d.latest.impact) ? ` · added DB time ${percent(d.latest.impact)}` : '';
  return h('div', null,
    h('strong', { text: `${d.app} · ${d.namespace}` }),
    h('span', { class: `state tone-${t}` }, stateLabel(d), g ? ` · grade ${g}` : '', impact),
    h('span', { class: 'tp-when', text: clock(at) }),
    d.sentence ? h('span', { class: 'tp-sentence', text: d.sentence }) : null);
}

// Makes the plot element of a panel. `show({ domain, label, height, left, paint })` draws it;
// it is drawn again by itself when the panel's width changes.
export function timePlot(ctx) {
  const el = h('div', { class: 'tplot' });
  const tip = h('div', { class: 'tip tp-tip', role: 'status', hidden: true });
  let last = null, width = 0;

  const draw = () => {
    if (!last) return;
    const { domain, label, height, paint } = last;
    const W = Math.max(300, el.clientWidth || 640);
    const left = last.left ?? (W < 520 ? 72 : LEFT);
    width = el.clientWidth;
    const H = height, top = 16, bottom = H - 24, x0 = left, x1 = W - 14;
    const X = linear(domain.from, domain.to, x0, x1);
    const svg = s('svg', { class: 'tp', width: W, height: H, viewBox: `0 0 ${W} ${H}`, role: 'group', 'aria-label': label });
    for (const t of timeTicks(domain, W < 560 ? 4 : 7)) {
      svg.append(s('line', { class: 'grid', x1: X(t.at), x2: X(t.at), y1: top, y2: bottom }),
        s('text', { class: 'tick', x: X(t.at), y: H - 8, 'text-anchor': 'middle', text: tickLabel(t) }));
    }
    const overlay = s('rect', { class: 'overlay', x: x0, y: top, width: Math.max(1, x1 - x0), height: bottom - top });
    svg.append(overlay);
    const geo = { W, H, x0, x1, top, bottom, X, domain, svg, showTip, hideTip };
    paint(geo);

    // The cursor, above the data, moved by the shared crosshair.
    const line = s('line', { class: 'cursor-line', y1: top, y2: bottom });
    const stamp = s('text', { class: 'cursor-time', y: top - 4, 'text-anchor': 'middle' });
    const cur = s('g', { class: 'cursor', 'aria-hidden': 'true' }, line, stamp);
    cur.style.display = 'none';
    svg.append(cur);
    const place = (t) => {
      if (!svg.isConnected) return false;
      if (t === null || t < domain.from || t > domain.to) { cur.style.display = 'none'; return true; }
      const x = X(t);
      line.setAttribute('x1', x); line.setAttribute('x2', x);
      stamp.setAttribute('x', Math.min(Math.max(x, x0 + 24), x1 - 24));
      stamp.textContent = clock(t);
      cur.style.display = '';
      return true;
    };
    const off = crosshair.subscribe((t) => { if (!place(t)) off(); });
    place(crosshair.get());

    // The pointer: a cursor everywhere, a drag on empty ground to zoom, a double click to undo.
    const toTime = (e) => {
      const r = svg.getBoundingClientRect();
      const x = (e.clientX - r.left) * (W / (r.width || W));
      return x < x0 || x > x1 ? null : domain.from + ((x - x0) / (x1 - x0)) * (domain.to - domain.from);
    };
    svg.addEventListener('pointermove', (e) => { if (!drag) crosshair.set(toTime(e)); });
    svg.addEventListener('pointerleave', () => { if (!drag) { crosshair.set(null); hideTip(); } });
    let drag = null;
    const brush = s('rect', { class: 'brush', y: top, height: bottom - top });
    brush.style.display = 'none';
    svg.append(brush);
    overlay.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || e.pointerType === 'touch') return; // a finger scrolls the page; the buttons zoom
      const t = toTime(e);
      if (t === null) return;
      drag = { from: t, to: t };
      overlay.setPointerCapture(e.pointerId);
      hideTip();
    });
    overlay.addEventListener('pointermove', (e) => {
      if (!drag) return;
      const t = toTime(e);
      if (t === null) return;
      drag.to = t;
      const a = X(Math.min(drag.from, drag.to)), b = X(Math.max(drag.from, drag.to));
      brush.setAttribute('x', a); brush.setAttribute('width', Math.max(1, b - a));
      brush.style.display = '';
    });
    const finish = (e, apply) => {
      if (!drag) return;
      const d = drag; drag = null;
      brush.style.display = 'none';
      try { overlay.releasePointerCapture(e.pointerId); } catch (_) { /* already released */ }
      const z = apply ? zoomFromDrag(d.from, d.to, domain) : null;
      if (z) ctx.actions.setZoom(z);
    };
    overlay.addEventListener('pointerup', (e) => finish(e, true));
    overlay.addEventListener('pointercancel', (e) => finish(e, false));
    overlay.addEventListener('dblclick', () => ctx.actions.setZoom(null));
    svg.addEventListener('keydown', (e) => { if (e.key === 'Escape') ctx.actions.setZoom(null); });

    el.replaceChildren(svg, tip);
    el.dataset.w = String(W);
  };

  function showTip(content, geo, x, y) {
    tip.replaceChildren(content);
    tip.hidden = false;
    const r = geo.svg.getBoundingClientRect(), k = (r.width || geo.W) / geo.W;
    const w = tip.offsetWidth || 220;
    tip.style.left = `${Math.max(4, Math.min(x * k + 12, (el.clientWidth || geo.W) - w - 4))}px`;
    tip.style.top = `${Math.max(0, y * k - tip.offsetHeight - 10 < 0 ? y * k + 14 : y * k - tip.offsetHeight - 10)}px`;
  }
  function hideTip() { tip.hidden = true; }

  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(() => { if (el.clientWidth && el.clientWidth !== width) draw(); }).observe(el);
  return { el, show(next) { last = next; draw(); }, redraw: draw };
}
