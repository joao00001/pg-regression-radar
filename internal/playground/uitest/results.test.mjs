// The playground's verdict table, without a browser: how results are counted, worded, ordered and
// filtered. Run with: node --test internal/playground/uitest/*.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { tally, summaryText, visibleResults, SORTS, clampValue } from '../../../docs/assets/playground/playground-core.js';

const r = (query, status, o = {}) => ({
  queryid: query, query, status, latencyChangeFactor: 1, meanLatencyBefore: 1, meanLatencyAfter: 1,
  samplesBefore: 20, samplesAfter: 20, executionsBefore: 200, executionsAfter: 200, ...o,
});
const view = (o = {}) => ({ filter: 'all', q: '', sort: 'severity', ...o });

test('the three verdicts are counted apart', () => {
  const n = tally([r('a', 'Detected'), r('b', 'NoRegression'), r('c', 'NoRegression'), r('d', 'InsufficientData')]);
  assert.deepEqual(n, { Detected: 1, NoRegression: 2, InsufficientData: 1 });
});

test('inconclusive is never reported as "no regression"', () => {
  // Nothing detected and nothing cleared: the sentence must say so, in the warning tone.
  const only = summaryText({ Detected: 0, NoRegression: 0, InsufficientData: 3 }, 3);
  assert.equal(only.tone, 'warn');
  assert.match(only.text, /3 of 3 queries could not be judged \(InsufficientData\)/);
  assert.match(only.text, /not the same as clean/);
  assert.doesNotMatch(only.text, /No regression reported/);

  // Some cleared, some not: still not "clean".
  const mixed = summaryText({ Detected: 0, NoRegression: 5, InsufficientData: 1 }, 6);
  assert.equal(mixed.tone, 'warn');
  assert.doesNotMatch(mixed.text, /No regression reported/);
  assert.match(mixed.text, /1 of 6 queries could not be judged/);

  // Only a fully judged, fully clean set earns the all-clear.
  const clean = summaryText({ Detected: 0, NoRegression: 4, InsufficientData: 0 }, 4);
  assert.equal(clean.tone, 'ok');
  assert.equal(clean.text, 'No regression reported across 4 queries.');
});

test('a detection keeps its tone and still says how many were left undecided', () => {
  const s = summaryText({ Detected: 1, NoRegression: 1, InsufficientData: 2 }, 4);
  assert.equal(s.tone, 'bad');
  assert.match(s.text, /^1 of 4 queries flagged as regressed\./);
  assert.match(s.text, /2 could not be judged \(InsufficientData\), so they are neither flagged nor cleared/);
});

test('an empty result is its own message, not a clean bill of health', () => {
  const s = summaryText({ Detected: 0, NoRegression: 0, InsufficientData: 0 }, 0);
  assert.equal(s.tone, 'warn');
  assert.match(s.text, /no queries to judge/);
});

test('severity puts what needs a look first: detected, then undecided, then cleared', () => {
  const rows = [
    r('clean fast', 'NoRegression', { latencyChangeFactor: 1.0 }),
    r('undecided', 'InsufficientData', { executionsBefore: 3, executionsAfter: 4 }),
    r('bad mild', 'Detected', { latencyChangeFactor: 1.5 }),
    r('bad severe', 'Detected', { latencyChangeFactor: 20 }),
    r('clean slower', 'NoRegression', { latencyChangeFactor: 1.1 }),
  ];
  assert.deepEqual(visibleResults(rows, view()).map((x) => x.query),
    ['bad severe', 'bad mild', 'undecided', 'clean slower', 'clean fast']);
});

test('the other orders', () => {
  const rows = [
    r('a', 'Detected', { latencyChangeFactor: 3, pValue: 0.01, executionsBefore: 500 }),
    r('b', 'NoRegression', { latencyChangeFactor: 1.2, executionsBefore: 90 }),
    r('c', 'Detected', { latencyChangeFactor: 9, pValue: 1e-9 }),
    r('d', 'InsufficientData', { executionsBefore: 2, executionsAfter: 2 }),
  ];
  const by = (sort) => visibleResults(rows, view({ sort })).map((x) => x.query);
  assert.deepEqual(by('factor'), ['c', 'a', 'b', 'd'], 'an unjudged query has no factor, so it goes last');
  assert.deepEqual(by('pvalue'), ['c', 'a', 'b', 'd'], 'a missing p-value is not a small one: it sorts after every real one');
  assert.deepEqual(by('samples').at(0), 'd', 'the thinnest window first');
  assert.deepEqual(by('status').slice(0, 2).sort(), ['a', 'c']);
  assert.deepEqual(Object.keys(SORTS), ['severity', 'factor', 'pvalue', 'status', 'samples']);
});

test('filtering by verdict, and by SQL, case-insensitively and by every word', () => {
  const rows = [
    r('SELECT * FROM orders WHERE customer_id = $1', 'Detected'),
    r('SELECT count(*) FROM orders', 'NoRegression'),
    r('UPDATE orders SET status = $1', 'InsufficientData'),
    r('SELECT * FROM users', 'InsufficientData'),
  ];
  const names = (v) => visibleResults(rows, view(v)).map((x) => x.query);
  assert.equal(names({ filter: 'InsufficientData' }).length, 2);
  assert.deepEqual(names({ q: 'ORDERS select' }), ['SELECT * FROM orders WHERE customer_id = $1', 'SELECT count(*) FROM orders']);
  assert.deepEqual(names({ q: 'orders', filter: 'InsufficientData' }), ['UPDATE orders SET status = $1']);
  assert.deepEqual(names({ q: 'no such table' }), []);
  assert.equal(names({ q: '   ' }).length, 4, 'blank search shows everything');
});

test('ordering does not change the rows it is given', () => {
  const rows = [r('b', 'NoRegression'), r('a', 'Detected')];
  visibleResults(rows, view());
  assert.deepEqual(rows.map((x) => x.query), ['b', 'a']);
});

test('a few thousand queries sort and filter instantly', () => {
  const rows = Array.from({ length: 5000 }, (_, i) => r(`SELECT ${i} FROM t${i % 50}`,
    ['Detected', 'NoRegression', 'InsufficientData'][i % 3], { latencyChangeFactor: 1 + (i % 17) / 10, pValue: (i % 7) / 10 }));
  const t0 = performance.now();
  for (const sort of Object.keys(SORTS)) visibleResults(rows, view({ sort, q: 't7', filter: 'all' }));
  assert.ok(performance.now() - t0 < 500, `took ${(performance.now() - t0).toFixed(0)} ms`);
});

test('a number box is brought back into range, and says so', () => {
  const calls = { min: 1, max: 100, step: 1 };
  const ms = { min: 0.001, max: 0.5, step: 0.001 };
  assert.deepEqual(clampValue(calls, '10', 10), { value: 10, changed: false, why: '' });
  assert.equal(clampValue(calls, '100000', 10).value, 100, 'a value that would keep the tab busy for hours is capped');
  assert.equal(clampValue(calls, '0', 10).value, 1);
  assert.equal(clampValue(calls, '-5', 10).value, 1);
  assert.equal(clampValue(calls, '1.5', 10).value, 2, 'whole numbers only where the step is 1');
  assert.equal(clampValue(calls, '101', 10).value, 100);
  assert.match(clampValue(calls, '101', 10).why, /allowed range is 1 to 100, using 100/);
  for (const bad of ['', '  ', 'abc', 'NaN', 'Infinity', null, undefined]) {
    const r = clampValue(calls, bad, 10);
    assert.equal(r.value, 10, `${bad} falls back to the default`);
    assert.equal(r.changed, true);
  }
  assert.equal(clampValue(ms, '0', 0.05).value, 0.001);
  assert.equal(clampValue(ms, '2', 0.05).value, 0.5);
  assert.equal(clampValue(ms, '0.0123456', 0.05).value, 0.0123, 'no more precision than the box can show');
});
