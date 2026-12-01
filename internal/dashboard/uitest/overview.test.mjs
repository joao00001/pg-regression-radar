import test from 'node:test';
import assert from 'node:assert/strict';
import * as o from '../ui/js/overview.js';
import { crosshair } from '../ui/js/crosshair.js';
import { setZone } from '../ui/js/time.js';

setZone('UTC');
const T = (s) => Date.parse(s);
const dep = (id, app, at, extra = {}) => ({ id, app, namespace: 'shop', at, phase: 'judged', health: 'Healthy', latest: { impact: 0, grade: 'A' }, sentence: '', ...extra });
const bad = (id, app, at, impact) => dep(id, app, at, { health: 'Regressed', latest: { impact, grade: 'B' } });
const range = { from: T('2026-03-10T00:00:00Z'), to: T('2026-03-11T00:00:00Z') };

test('the domain is the board range, or the zoom clipped to it', () => {
  assert.deepEqual(o.domainOf(range, null), range);
  assert.deepEqual(o.domainOf(range, { from: range.from + 3600e3, to: range.from + 7200e3 }), { from: range.from + 3600e3, to: range.from + 7200e3 });
  assert.deepEqual(o.domainOf(range, { from: range.from - 1e9, to: range.to + 1e9 }), range, 'a zoom cannot leave the range');
  assert.deepEqual(o.domainOf(range, { from: 5, to: 5 }), range, 'an empty zoom is no zoom');
});

test('a drag becomes a zoom only when it is long enough, in either direction', () => {
  const d = range;
  assert.equal(o.zoomFromDrag(d.from + 10, d.from + 20, d), null, 'a click is not a zoom');
  const z = o.zoomFromDrag(d.from + 7200e3, d.from + 3600e3, d);
  assert.deepEqual(z, { from: d.from + 3600e3, to: d.from + 7200e3 }, 'dragged right to left');
  assert.deepEqual(o.zoomFromDrag(d.from - 9e9, d.to + 9e9, d), { from: d.from, to: d.to }, 'clipped to the axis');
});

test('zooming in keeps the point under the pointer, zooming out to the whole range clears it', () => {
  const half = o.zoomBy(range, range, 0.5);
  assert.equal(half.to - half.from, (range.to - range.from) / 2);
  const mid = (range.from + range.to) / 2;
  assert.ok(half.from <= mid && mid <= half.to);
  const edge = o.zoomBy(range, range, 0.1, range.from);
  assert.equal(edge.from, range.from, 'zooming at the left edge stays at the left edge');
  assert.equal(o.zoomBy(half, range, 2), null, 'out to the whole range is no zoom');
  assert.equal(o.zoomBy(range, range, 3), null);
  const tiny = o.zoomBy({ from: 0, to: 10 * 60e3 }, { from: 0, to: 86400e3 }, 0.001);
  assert.equal(tiny.to - tiny.from, o.MIN_ZOOM_MS, 'never narrower than the minimum');
});

test('deploys are filtered by the zoom', () => {
  const ds = [dep('a', 'x', '2026-03-10T01:00:00Z'), dep('b', 'x', '2026-03-10T05:00:00Z')];
  assert.equal(o.inZoom(ds, null), ds);
  assert.deepEqual(o.inZoom(ds, { from: T('2026-03-10T00:00:00Z'), to: T('2026-03-10T02:00:00Z') }).map((d) => d.id), ['a']);
});

test('ticks fall on the zone\'s round times and inside the domain', () => {
  const t = o.timeTicks(range, 6);
  assert.ok(t.length >= 4 && t.length <= 9, `${t.length} ticks`);
  assert.ok(t.every((x) => x.at >= range.from && x.at <= range.to));
  assert.ok(t.every((x) => x.at % 3600e3 === 0), 'whole hours in UTC');
  assert.match(o.tickLabel(t[0]), /^\d\d:00$/);
  const days = o.timeTicks({ from: T('2026-03-01T00:00:00Z'), to: T('2026-03-31T00:00:00Z') }, 6);
  assert.match(o.tickLabel(days[0]), /^\d+ Mar$/);
  assert.deepEqual(o.timeTicks({ from: 5, to: 5 }), []);
  setZone('America/Sao_Paulo');
  const sp = o.timeTicks(range, 6);
  assert.ok(sp.every((x) => (x.at - 3 * 3600e3 * -1) % 3600e3 === 0));
  setZone('UTC');
});

test('lanes: worst state first, then the most recent; the rest is counted', () => {
  const ds = [
    dep('1', 'cart', '2026-03-10T10:00:00Z'), dep('2', 'cart', '2026-03-10T11:00:00Z'),
    dep('3', 'pay', '2026-03-10T09:00:00Z'), bad('4', 'pay', '2026-03-10T03:00:00Z', 0.05),
    dep('5', 'search', '2026-03-10T12:00:00Z'),
    dep('old', 'zzz', '2026-03-01T12:00:00Z'),
  ];
  const r = o.lanes(ds, range, { limit: 2 });
  assert.deepEqual(r.lanes.map((l) => l.name), ['pay', 'search']);
  assert.equal(r.more, 1);
  assert.equal(r.total, 3, 'a deploy outside the domain makes no lane');
  assert.deepEqual(r.lanes[0].deploys.map((d) => d.id), ['4', '3'], 'oldest first inside a lane');
  assert.equal(o.lanes(ds, range, { by: 'all' }).lanes.length, 1);
  assert.equal(o.lanes(ds, range, { by: 'namespace' }).lanes[0].name, 'shop');
  assert.deepEqual(o.lanes([], range).lanes, []);
});

test('impact bars: only judged deploys, and the unjudged ones are counted, not drawn', () => {
  const ds = [bad('a', 'x', '2026-03-10T05:00:00Z', 0.08), dep('b', 'x', '2026-03-10T04:00:00Z'), dep('c', 'x', '2026-03-10T06:00:00Z', { latest: null, phase: 'observing' }), dep('d', 'x', '2026-03-10T07:00:00Z', { latest: { impact: NaN } })];
  const r = o.impactBars(ds, range);
  assert.deepEqual(r.bars.map((b) => b.id), ['b', 'a']);
  assert.equal(r.unjudged, 2);
  assert.equal(r.max, 0.08);
  assert.equal(r.bars[1].tone, 'regressed');
  assert.deepEqual(o.impactBars([], range), { bars: [], unjudged: 0, max: 0 });
});

test('buckets count every deploy in the domain exactly once', () => {
  const ds = [bad('a', 'x', '2026-03-10T00:00:00Z', 0.1), dep('b', 'x', '2026-03-10T12:30:00Z'), dep('c', 'x', '2026-03-11T00:00:00Z'), dep('out', 'x', '2026-03-12T00:00:00Z')];
  const b = o.buckets(ds, range, 24);
  assert.equal(b.length, 24);
  assert.equal(b.reduce((n, x) => n + x.total, 0), 3);
  assert.equal(b[0].counts.regressed, 1);
  assert.equal(b[12].counts.ok, 1);
  assert.equal(b[23].counts.ok, 1, 'the end of the axis belongs to the last slice');
  assert.equal(o.buckets(ds, { from: 5, to: 5 }, 4).reduce((n, x) => n + x.total, 0), 0);
});

const unit = (key, ratio, rejected = false, family = 'SELECT:orders') => ({ key, family, ratio, ratioLow: ratio * 0.9, ratioHigh: ratio * 1.1, rejected });
const kase = (id, at, units, extra = {}) => ({ ...dep(id, 'cart', at), ...extra, history: [{ units }] });

test('query choices: seen in the most deploys first, then flagged most, then furthest from 1', () => {
  const cases = new Map([
    ['1', kase('1', '2026-03-10T01:00:00Z', [unit('a', 1.0), unit('b', 3, true), unit('c', 1.2)])],
    ['2', kase('2', '2026-03-10T02:00:00Z', [unit('a', 1.0), unit('b', 2, true)])],
    ['3', kase('3', '2026-03-10T03:00:00Z', [unit('a', 1.1), unit('c', 0.5)])],
    ['x', kase('x', '2026-03-05T03:00:00Z', [unit('only-old', 9, true)])],
  ]);
  const c = o.queryChoices(cases, range);
  assert.deepEqual(c.map((q) => q.key), ['a', 'b', 'c']);
  assert.equal(c[0].deploys, 3);
  assert.equal(c[1].flagged, 2);
  assert.equal(c[2].worst, 2, 'a ratio of 0.5 is as far from 1 as 2');
  assert.deepEqual(o.queryChoices([], range), []);
});

test('query runs: that query in each deploy, oldest first, the newest `limit`, no junk numbers', () => {
  const cases = [
    kase('1', '2026-03-10T01:00:00Z', [unit('q', 1)]), kase('2', '2026-03-10T02:00:00Z', [unit('q', 2, true)]),
    kase('3', '2026-03-10T03:00:00Z', [unit('other', 1)]), kase('4', '2026-03-10T04:00:00Z', [unit('q', NaN)]),
  ];
  const runs = o.queryRuns(cases, 'q', range);
  assert.deepEqual(runs.map((r) => r.id), ['1', '2', '4']);
  assert.equal(runs[1].flagged, true);
  assert.equal(runs[2].ratio, null);
  assert.deepEqual(o.queryRuns(cases, 'q', range, 2).map((r) => r.id), ['2', '4']);
});

test('latency stretches: loading and missing series are counted, never drawn as empty lines', () => {
  const runs = [{ id: 'a', at: 1 }, { id: 'b', at: 2 }, { id: 'c', at: 3 }, { id: 'd', at: 4 }];
  const series = { deployAt: '2026-03-10T05:00:00Z', treatment: [{ at: '2026-03-10T04:58:00Z', meanMs: 5, n: 10 }, { at: 'bad', meanMs: 5 }, { at: '2026-03-10T05:02:00Z', meanMs: 9, n: 10 }] };
  const get = (id) => ({ a: { series, state: 'ready' }, b: { series: null, state: 'loading' }, c: { series: null, state: 'missing' }, d: { series: { treatment: [] }, state: 'ready' } })[id];
  const r = o.latencyStretches(runs, 'q', get);
  assert.equal(r.stretches.length, 1);
  assert.equal(r.stretches[0].points.length, 2, 'a point with no usable time is dropped');
  assert.equal(r.loading, 1);
  assert.equal(r.missing, 2);
});

test('the shared cursor tells everyone once and lets go', () => {
  const seen = [];
  const off = crosshair.subscribe((v) => seen.push(v));
  crosshair.set(10); crosshair.set(10); crosshair.set(20); crosshair.set(NaN);
  assert.deepEqual(seen, [10, 20, null]);
  off();
  crosshair.set(30);
  assert.deepEqual(seen, [10, 20, null], 'unsubscribed');
  crosshair.set(null);
});
