// The Overview board: deploys on a time axis, what they added to the database's time,
// and one query followed across them. They share the axis (the board's time range, or
// what the person zoomed to) and one cursor, and they read the same view as every other
// panel; none of them fetches anything of its own except the series of the query it draws.
import { h, s } from '../dom.js';
import { linear, niceTicks, pathD } from '../chartmath.js';
import { tone, stateLabel, clock, percent, ms, times, ratioAxis, ratioPos } from '../model.js';
import * as O from '../overview.js';
import { timePlot, viewDomain, shape, zoomControls, deployTip } from './timeplot.js';
import { emptyNote, mount } from './common.js';

const head = (ctx, title, view, opts) => h('h3', { class: 'ph' }, ctx.explicitTitle || title, zoomControls(ctx, view, opts));
const clip = (t, n) => (t.length > n ? `${t.slice(0, Math.max(1, n - 1))}…` : t);

// A deploy marker or bar is a button: the keyboard reaches it and Enter picks the deploy.
function pickable(g, d, ctx, geo, x, y) {
  g.setAttribute('tabindex', '0');
  g.setAttribute('role', 'button');
  g.setAttribute('aria-label', `${d.app}, ${stateLabel(d)}, ${clock(Date.parse(d.at))}`);
  const tip = () => geo.showTip(deployTip(d), geo, x, y);
  g.addEventListener('pointerenter', tip);
  g.addEventListener('focus', tip);
  g.addEventListener('pointerleave', geo.hideTip);
  g.addEventListener('blur', geo.hideTip);
  const pick = () => ctx.actions.select(d.id);
  g.addEventListener('click', pick);
  g.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); return; }
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    const all = [...geo.svg.querySelectorAll('[data-deploy]')];
    const next = all[all.indexOf(g) + (e.key === 'ArrowRight' ? 1 : -1)];
    if (next) { e.preventDefault(); next.focus(); }
  });
  g.dataset.deploy = d.id;
  return g;
}

// ---- deploys on a time axis -----------------------------------------------------------------

const ROW = 30;

export function deployTimelinePanel(host, ctx) {
  host.classList.add('p-tl');
  const plot = timePlot(ctx);
  return {
    render(view) {
      const { domain } = viewDomain(view);
      const L = O.lanes(view.deploys, domain, { by: ctx.options.group, limit: ctx.options.limit });
      const total = L.lanes.reduce((n, l) => n + l.deploys.length, 0);
      const note = view.zoom ? 'in this stretch' : 'in this time range';
      // With nothing to draw and no zoom there is no axis worth showing. A zoom that landed on an empty
      // stretch keeps its axis, so the person can drag again or zoom back out from where they are.
      if (!L.total && !view.zoom) {
        mount(host, head(ctx, 'Deploy timeline', view, { buttons: true }),
          emptyNote('No deploys in this time range. The radar judges a deploy about 10 minutes after it is registered; widen the range or wait for the next one.'));
        return;
      }
      const counts = L.lanes.flatMap((l) => l.deploys).reduce((c, d) => { c[tone(d)]++; return c; }, { regressed: 0, acted: 0, watching: 0, quiet: 0, ok: 0 });
      const legend = h('ul', { class: 'tp-legend' }, [['regressed', 'regressed'], ['acted', 'acted on'], ['watching', 'being judged'], ['quiet', 'inconclusive'], ['ok', 'healthy']]
        .filter(([t]) => counts[t]).map(([t, label]) => h('li', { class: `tone-${t}` }, s('svg', { viewBox: '0 0 14 14', width: 12, height: 12, 'aria-hidden': 'true', class: 'glyph' }, shape(t, 7, 7, 4.5)), `${counts[t]} ${label}`)));
      const more = L.more ? h('p', { class: 'fig' }, `${L.more} more ${L.more === 1 ? 'lane' : 'lanes'} with deploys not shown. Narrow the panel's query, or raise “Most lanes” in its settings.`) : null;
      // Lanes use the height the panel has, up to a comfortable row, so a tall panel is not left half empty.
      const row = Math.max(ROW, Math.min(46, Math.floor(((host.clientHeight || 0) - 150) / Math.max(L.lanes.length, 2))));
      mount(host, head(ctx, 'Deploy timeline', view, { buttons: true }), plot.el, legend, more);
      plot.show({
        domain, height: 16 + Math.max(L.lanes.length, 2) * row + 24,
        label: `${total} deploys in ${L.lanes.length} lanes ${note}, from ${clock(domain.from)} to ${clock(domain.to)}. Tab moves between deploys; Enter picks one.`,
        paint(geo) {
          if (!L.total) geo.svg.append(s('text', { class: 'empty-axis', x: (geo.x0 + geo.x1) / 2, y: (geo.top + geo.bottom) / 2, 'text-anchor': 'middle', text: 'No deploy in this stretch. Zoom out, or drag over another one.' }));
          L.lanes.forEach((lane, i) => {
            const y = geo.top + i * row + row / 2;
            geo.svg.append(s('line', { class: 'lane', x1: geo.x0, x2: geo.x1, y1: y, y2: y }),
              s('text', { class: 'lane-name', x: 0, y: y + 4, text: clip(lane.name, Math.floor((geo.x0 - 12) / 6.6)) }, s('title', { text: lane.namespace ? `${lane.name} · ${lane.namespace}` : lane.name })));
            for (const d of lane.deploys) {
              const t = tone(d), x = geo.X(Date.parse(d.at));
              const g = s('g', { class: `marker tone-${t}${d.id === view.selected ? ' sel' : ''}` },
                s('circle', { class: 'hit', cx: x, cy: y, r: 11 }),
                d.id === view.selected ? s('circle', { class: 'ring', cx: x, cy: y, r: 10 }) : null,
                shape(t, x, y, 6));
              geo.svg.append(pickable(g, d, ctx, geo, x, y));
            }
          });
          if (view.now >= domain.from && view.now <= domain.to) {
            const x = geo.X(view.now);
            geo.svg.append(s('line', { class: 'now', x1: x, x2: x, y1: geo.top, y2: geo.bottom }), s('text', { class: 'now-label', x, y: geo.top - 4, 'text-anchor': 'middle', text: 'now' }));
          }
        },
      });
    },
  };
}

// ---- what they added to the database's time ---------------------------------------------------

export function impactChartPanel(host, ctx) {
  host.classList.add('p-impact');
  const plot = timePlot(ctx);
  const counts = ctx.options.viz === 'counts';
  const title = counts ? 'Deploys over time' : 'Added database time';
  return {
    render(view) {
      const { domain } = viewDomain(view);
      const heading = head(ctx, title, view);
      if (counts) {
        const B = O.buckets(view.deploys, domain, 24);
        const max = B.reduce((m, b) => Math.max(m, b.total), 0);
        if (!max) { mount(host, heading, emptyNote('No deploys in this stretch of time.')); return; }
        mount(host, heading, plot.el, h('p', { class: 'fig' }, h('b', { text: 'Reading it' }), 'Each column is a slice of the time axis; its height is how many deploys fell in it, split by the state the radar reached.'));
        plot.show({
          domain, height: 160, label: `Deploys per slice of time, up to ${max} in one slice.`,
          paint(geo) {
            const Y = linear(0, Math.max(1, max), geo.bottom, geo.top);
            for (const v of niceTicks(0, Math.max(1, max), 3).filter(Number.isInteger)) {
              geo.svg.append(s('line', { class: 'grid', x1: geo.x0, x2: geo.x1, y1: Y(v), y2: Y(v) }), s('text', { class: 'tick', x: geo.x0 - 6, y: Y(v) + 3, 'text-anchor': 'end', text: String(v) }));
            }
            for (const b of B) {
              if (!b.total) continue;
              let acc = 0;
              const x = geo.X(b.from) + 1, w = Math.max(2, geo.X(b.to) - geo.X(b.from) - 2);
              const g = s('g', { class: 'col' });
              for (const t of ['regressed', 'acted', 'watching', 'quiet', 'ok']) {
                const n = b.counts[t];
                if (!n) continue;
                g.append(s('rect', { class: `bar tone-${t}`, x, width: w, y: Y(acc + n), height: Math.max(1, Y(acc) - Y(acc + n) - 1) }));
                acc += n;
              }
              const tipText = `${clock(b.from)}: ${b.total} ${b.total === 1 ? 'deploy' : 'deploys'}` + Object.entries(b.counts).filter(([, n]) => n).map(([t, n]) => `, ${n} ${t}`).join('');
              g.append(s('title', { text: tipText }));
              geo.svg.append(g);
            }
          },
        });
        return;
      }
      const R = O.impactBars(view.deploys, domain);
      if (!R.bars.length) {
        mount(host, heading, emptyNote(R.unjudged ? `${R.unjudged} ${R.unjudged === 1 ? 'deploy is' : 'deploys are'} still being judged; its added database time appears after the first judgement.` : 'No deploys in this stretch of time.'));
        return;
      }
      const top = Math.max(R.max * 1.15, 0.01);
      const unj = R.unjudged ? h('p', { class: 'fig' }, `${R.unjudged} ${R.unjudged === 1 ? 'deploy' : 'deploys'} still being judged ${R.unjudged === 1 ? 'is' : 'are'} not drawn yet.`) : null;
      mount(host, heading, plot.el, h('p', { class: 'fig' }, h('b', { text: 'Reading it' }), 'One bar per deploy, at the time it happened. Its height is the database time the deploy added, as a share of the database’s time, counting only evidence the radar trusts. A dot on the line means it added none.'), unj);
      plot.show({
        domain, height: 170, label: `Added database time per deploy, up to ${percent(R.max)}.`,
        paint(geo) {
          const Y = linear(0, top, geo.bottom, geo.top);
          for (const v of niceTicks(0, top, 3)) {
            geo.svg.append(s('line', { class: v === 0 ? 'base' : 'grid', x1: geo.x0, x2: geo.x1, y1: Y(v), y2: Y(v) }), s('text', { class: 'tick', x: geo.x0 - 6, y: Y(v) + 3, 'text-anchor': 'end', text: percent(v) }));
          }
          const bw = Math.max(4, Math.min(16, ((geo.x1 - geo.x0) / Math.max(1, (domain.to - domain.from) / 60e3)) * 6));
          for (const b of R.bars) {
            const x = geo.X(b.at), y = Y(b.impact);
            const g = s('g', { class: `ibar tone-${b.tone}${b.id === view.selected ? ' sel' : ''}` },
              s('rect', { class: 'hit', x: x - Math.max(bw, 12) / 2, y: geo.top, width: Math.max(bw, 12), height: geo.bottom - geo.top }),
              b.impact > 0 ? s('rect', { class: 'bar', x: x - bw / 2, y, width: bw, height: Math.max(1.5, geo.bottom - y) }) : s('circle', { class: 'zero', cx: x, cy: geo.bottom, r: 3 }));
            geo.svg.append(pickable(g, b.deploy, ctx, geo, x, y));
          }
        },
      });
    },
  };
}

// ---- one query across deploys -----------------------------------------------------------------

export function queryHistoryPanel(host, ctx) {
  host.classList.add('p-qh');
  const plot = timePlot(ctx);
  const ratioMode = ctx.options.viz === 'ratio';
  const pick = () => ctx.ui.history || (ctx.ui.history = {});
  return {
    render(view) {
      const { domain } = viewDomain(view);
      const choices = O.queryChoices(view.cases, domain);
      const heading = head(ctx, 'Query history', view);
      if (!choices.length) {
        mount(host, heading, emptyNote(view.cases.size ? 'No judged deploy in this stretch of time has queries to follow.' : 'Appears once the radar has judged a deploy in this time range.'));
        return;
      }
      // The person's choice, else the query the board is on, else the one seen most.
      let key = pick()[ctx.id];
      if (!choices.some((c) => c.key === key)) key = choices.some((c) => c.key === view.unit) ? view.unit : choices[0].key;
      const chosen = choices.find((c) => c.key === key);
      const select = h('select', { class: 'tp-select', 'aria-label': 'Query to follow', onchange: (e) => { pick()[ctx.id] = e.target.value; ctx.actions.rerender(); } },
        choices.slice(0, 60).map((c) => h('option', { value: c.key, selected: c.key === key, text: `${c.label} · in ${c.deploys} ${c.deploys === 1 ? 'deploy' : 'deploys'}${c.flagged ? `, flagged ${c.flagged}×` : ''}` })));
      const runs = O.queryRuns(view.cases, key, domain, ctx.options.limit);
      const bar = h('div', { class: 'tp-bar' }, select);
      // Only the newest deploys in view have had their queries read; say so rather than draw a short history as a complete one.
      const unread = Math.max(0, view.deploys.length - view.cases.size);
      const unreadNote = unread ? h('p', { class: 'fig' }, `The queries of ${view.cases.size} of the ${view.deploys.length} deploys in view have been read. Zoom in on a stretch to read the older ones.`) : null;

      if (ratioMode) {
        const rows = runs.filter((r) => r.ratio);
        if (!rows.length) { mount(host, heading, bar, emptyNote('This query had no usable ratio in these deploys.')); return; }
        const axis = ratioAxis(rows.map((r) => ({ ratio: r.ratio, low: r.low || r.ratio, high: r.high || r.ratio })));
        mount(host, heading, bar, plot.el, h('p', { class: 'fig' }, h('b', { text: 'Reading it' }), 'Each dot is this query in one deploy: how many times slower (above 1×) or faster (below) it got, with the range it could plausibly be in. A filled dot was flagged. A run of dots above the line is drift no single deploy shows.'), unreadNote);
        plot.show({
          domain, height: 200, label: `${chosen.label} across ${rows.length} deploys: its slowdown ratio in each.`,
          paint(geo) {
            const Y = (v) => geo.bottom - ratioPos(v, axis).pos * (geo.bottom - geo.top);
            for (const t of axis.ticks) {
              geo.svg.append(s('line', { class: t === 1 ? 'one' : 'grid', x1: geo.x0, x2: geo.x1, y1: Y(t), y2: Y(t) }), s('text', { class: `tick${t === 1 ? ' one' : ''}`, x: geo.x0 - 6, y: Y(t) + 3, 'text-anchor': 'end', text: `${t}×` }));
            }
            for (const r of rows) {
              const x = geo.X(r.at);
              const d = view.cases.get(r.id) || { id: r.id, app: r.app, namespace: r.namespace, at: new Date(r.at).toISOString(), sentence: '' };
              const g = s('g', { class: `rdot tone-${r.flagged ? 'regressed' : 'ok'}${r.id === view.selected ? ' sel' : ''}` },
                s('rect', { class: 'hit', x: x - 9, y: geo.top, width: 18, height: geo.bottom - geo.top }),
                r.low && r.high ? s('line', { class: 'ci', x1: x, x2: x, y1: Y(r.low), y2: Y(r.high) }) : null,
                s('circle', { class: r.flagged ? 'pt' : 'pt hollow', cx: x, cy: Y(r.ratio), r: 4.5 }));
              g.append(s('title', { text: `${r.app} · ${clock(r.at)}\n${times(r.ratio)}${r.flagged ? ' · flagged' : ''}` }));
              geo.svg.append(pickable(g, d, ctx, geo, x, Y(r.ratio)));
            }
          },
        });
        return;
      }

      const { stretches, loading, missing } = O.latencyStretches(runs, key, view.seriesFor);
      const notes = [loading ? `Reading the series of ${loading} ${loading === 1 ? 'deploy' : 'deploys'}…` : '', missing ? `${missing} ${missing === 1 ? 'deploy has' : 'deploys have'} no recorded series for this query.` : ''].filter(Boolean);
      if (!stretches.length) {
        mount(host, heading, bar, emptyNote(loading ? 'Reading the series…' : 'No series was recorded for this query in these deploys. Switch “Visualization” to the ratio view in the settings of this panel.'));
        return;
      }
      const all = stretches.flatMap((st) => st.points);
      const lo = Math.min(...all.map((p) => p.at)), hi = Math.max(...all.map((p) => p.at));
      // The axis is the board's; a stretch outside what is on screen is clipped by the plot, not drawn off it.
      const top = Math.max(...all.filter((p) => p.at >= domain.from && p.at <= domain.to).map((p) => p.ms), 0.001) * 1.12;
      void lo; void hi;
      mount(host, heading, bar, plot.el, h('p', { class: 'fig' }, h('b', { text: 'Reading it' }), 'The latency of this query around each deploy (a line per deploy, a mark where the deploy happened). Red after the mark means the radar flagged it there. A level that creeps up from one deploy to the next is drift.'), notes.length ? h('p', { class: 'fig' }, notes.join(' ')) : null, unreadNote);
      plot.show({
        domain, height: 210, label: `${chosen.label} across ${stretches.length} deploys: its mean latency around each.`,
        paint(geo) {
          const Y = linear(0, top, geo.bottom, geo.top);
          for (const v of niceTicks(0, top, 3)) {
            geo.svg.append(s('line', { class: v === 0 ? 'base' : 'grid', x1: geo.x0, x2: geo.x1, y1: Y(v), y2: Y(v) }), s('text', { class: 'tick', x: geo.x0 - 6, y: Y(v) + 3, 'text-anchor': 'end', text: ms(v) }));
          }
          const clipId = `qh-${ctx.uid}`;
          geo.svg.append(s('clipPath', { id: clipId }, s('rect', { x: geo.x0, y: 0, width: geo.x1 - geo.x0, height: geo.H })));
          const g = s('g', { 'clip-path': `url(#${clipId})` });
          for (const st of stretches) {
            const pts = st.points.map((p) => [geo.X(p.at), Y(p.ms)]);
            const before = pts.filter((_, i) => st.points[i].at <= st.deployAt), after = pts.filter((_, i) => st.points[i].at >= st.deployAt);
            const flagged = st.run.flagged;
            g.append(s('path', { class: 'ln', d: pathD(before, 3 * 60e3 * (geo.x1 - geo.x0) / (domain.to - domain.from) + 40) }),
              s('path', { class: `ln after${flagged ? ' flagged' : ''}`, d: pathD(after, 3 * 60e3 * (geo.x1 - geo.x0) / (domain.to - domain.from) + 40) }));
          }
          geo.svg.append(g);
          for (const st of stretches) {
            const x = geo.X(st.deployAt);
            if (x < geo.x0 || x > geo.x1) continue;
            const d = view.cases.get(st.run.id) || { id: st.run.id, app: st.run.app, namespace: st.run.namespace, at: new Date(st.run.at).toISOString(), sentence: '' };
            const mk = s('g', { class: `dmark tone-${st.run.tone}${st.run.id === view.selected ? ' sel' : ''}` },
              s('line', { class: 'drop', x1: x, x2: x, y1: geo.top + 8, y2: geo.bottom }),
              s('circle', { class: 'hit', cx: x, cy: geo.top + 4, r: 10 }), shape(st.run.tone, x, geo.top + 4, 4.5));
            geo.svg.append(pickable(mk, d, ctx, geo, x, geo.top + 4));
          }
        },
      });
    },
  };
}
