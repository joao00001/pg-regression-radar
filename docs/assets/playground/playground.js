// Docs playground UI. Loads lazily: nothing heavy is fetched until the reader
// presses "Run simulation" (PGlite is about 5 MB gzipped, the engine about 1 MB).
import { SCENARIOS, DEFAULTS, simulate, tally, summaryText, visibleResults, SORTS, clampValue } from './playground-core.js';
import { introOnView, typeLog, landResults, drawLines, reduced } from './playground-motion.js';

const HERE = new URL('.', import.meta.url);
const ROOT = document.getElementById('pgrr-playground');
// Pinned: the extension's tarball and the wasm must come from the same release.
const PGLITE_BASE = ROOT?.dataset.pgliteBase
  || 'https://cdn.jsdelivr.net/npm/@electric-sql/pglite@0.5.16/dist';

const SVG_NS = 'http://www.w3.org/2000/svg';

function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === false || v == null) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) {
    if (kid == null || kid === false) continue;
    el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

function svg(tag, attrs = {}, ...kids) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  for (const kid of kids.flat()) if (kid != null) el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  return el;
}

// ---- lazy loaders -------------------------------------------------------

let enginePromise;
function loadEngine() {
  enginePromise ??= (async () => {
    await new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = new URL('wasm_exec.js', HERE);
      s.onload = resolve;
      s.onerror = () => reject(new Error('Could not load wasm_exec.js'));
      document.head.append(s);
    });
    const res = await fetch(new URL('pgrr.wasm.gz', HERE));
    if (!res.ok) throw new Error(`Could not load the engine (HTTP ${res.status})`);
    let bytes = new Uint8Array(await res.arrayBuffer());
    // Gzipped by us; some servers also decode it for us, so sniff the magic.
    if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
      if (typeof DecompressionStream === 'undefined') throw new Error('This browser cannot decompress the engine (DecompressionStream is missing).');
      const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
      bytes = new Uint8Array(await new Response(stream).arrayBuffer());
    }
    const go = new globalThis.Go();
    let instance;
    try {
      ({ instance } = await WebAssembly.instantiate(bytes, go.importObject));
    } catch (err) {
      throw new Error(`The engine file is damaged or incomplete (${err.message}). Reload the page; if it persists, the site needs to be rebuilt.`);
    }
    go.run(instance); // runs until the page closes; exports pgrrAnalyse
    for (let i = 0; i < 100 && !globalThis.pgrrReady; i++) await new Promise((r) => setTimeout(r, 10));
    if (!globalThis.pgrrReady) throw new Error('The engine did not start.');
  })();
  enginePromise.catch(() => { enginePromise = undefined; });
  return enginePromise;
}

let pgPromise;
let pgAttempts = 0;
function loadPostgres() {
  pgPromise ??= (async () => {
    // A browser remembers a module import that failed for as long as the page
    // lives, so a retry of the very same URL would fail again even after the
    // network is back. A throwaway query string makes the retry a new request.
    const tag = pgAttempts++ ? `?retry=${pgAttempts}` : '';
    const [core, ext] = await Promise.all([
      import(/* @vite-ignore */ `${PGLITE_BASE}/index.js${tag}`),
      import(/* @vite-ignore */ `${PGLITE_BASE}/contrib/pg_stat_statements.js${tag}`),
    ]);
    return { PGlite: core.PGlite, pg_stat_statements: ext.pg_stat_statements };
  })();
  pgPromise.catch(() => { pgPromise = undefined; });
  return pgPromise;
}

// ---- state --------------------------------------------------------------

const state = {
  scenario: SCENARIOS[0],
  params: { ...DEFAULTS },
  custom: false,
  running: false,
  result: null, // { request, response }
  selected: null,
  // How the verdict table is looked at; it survives a new run.
  view: { filter: 'all', q: '', sort: 'severity' },
  sqlOpen: false,
};

function applyScenario(sc) {
  state.scenario = sc;
  state.custom = false;
  state.params = { ...DEFAULTS, deploySql: sc.deploySql, callsPerScrape: sc.callsPerScrape ?? DEFAULTS.callsPerScrape, resetAfterDeployScrapes: sc.resetAfterDeployScrapes ?? 0 };
}
applyScenario(SCENARIOS[0]);

// ---- rendering ----------------------------------------------------------
//
// The whole UI is drawn as terminal sessions in the docs' code-block cards
// (`.pgrr-term`, sharing extra.css's card, header row and colour tokens).

const els = {};

const OPTIONS = [
  { key: 'callsPerScrape', flag: '--calls-per-scrape', min: 1, max: 100, step: 1, note: 'calls/query/scrape (playground)' },
  { key: 'windowMinutes', flag: '--window-minutes', min: 2, max: 30, step: 1, note: 'each side of the deploy' },
  { key: 'minSamples', flag: '--min-samples', min: 2, max: 100, step: 1, note: 'observations per window' },
  { key: 'minExecutions', flag: '--min-executions', min: 1, max: 100000, step: 1, note: 'executions per window' },
  { key: 'latencyChangeThreshold', flag: '--latency-threshold', min: 0.01, max: 5, step: 0.01, note: '0.2 = 20% slower' },
  { key: 'pValueThreshold', flag: '--p-value-threshold', min: 0.001, max: 0.5, step: 0.001, note: 'Welch t-test (playground)' },
];

const FILES = [
  { key: 'setupSql', name: 'schema.sql', label: 'Schema and data', rows: 14, hint: 'runs once, before the workload' },
  { key: 'workloadSql', name: 'workload.sql', label: 'Workload (one statement per line)', rows: 5, hint: 'one statement per line; :id becomes a random id on every call' },
  { key: 'deploySql', name: 'deploy.sql', label: 'The deploy (runs halfway through)', rows: 6, hint: 'runs once, halfway through the timeline' },
];

function term(title, ...screen) {
  return h('section', { class: 'pgrr-term' },
    h('div', { class: 'filename' }, title),
    h('div', { class: 'pgrr-screen' }, ...screen));
}

const prompt = (...kids) => h('div', { class: 'pgrr-line' }, h('span', { class: 'pgrr-ps' }, '$'), ' ', ...kids);

function optionRow(opt, last) {
  const note = h('span', { class: 'pgrr-comment-inline', 'aria-live': 'polite' }, opt.note);
  const input = h('input', {
    type: 'number', min: opt.min, max: opt.max, step: opt.step, value: state.params[opt.key],
    'aria-label': `${opt.flag} (${opt.note})`,
    style: `width:${String(opt.step < 1 ? 5 : 6)}ch`,
    onchange: (e) => {
      const r = clampValue(opt, e.target.value, DEFAULTS[opt.key]);
      state.params[opt.key] = r.value;
      e.target.value = r.value;
      note.textContent = r.changed ? `${r.why}` : opt.note;
      note.classList.toggle('pgrr-warn', r.changed);
    },
  });
  return h('div', { class: `pgrr-opt${last ? ' pgrr-last' : ''}` },
    h('span', { class: 'pgrr-optmain' },
      h('span', { class: 'pgrr-flag' }, opt.flag), '=', input,
      h('span', { class: 'pgrr-bs', 'aria-hidden': 'true' }, last ? '' : ' \\')),
    note);
}

function fileCard(f) {
  return term(f.name,
    h('p', { class: 'pgrr-comment' }, f.hint),
    h('textarea', {
      rows: f.rows, spellcheck: 'false', autocapitalize: 'off', autocomplete: 'off', 'aria-label': f.label,
      oninput: (e) => { state.params[f.key] = e.target.value; state.custom = true; markCustom(); },
    }, state.params[f.key]));
}

function markCustom() {
  els.scenarioNote.textContent = state.custom ? 'custom SQL: the verdict is whatever the engine decides' : state.scenario.blurb;
  els.cmdName.textContent = state.custom ? 'custom' : state.scenario.id;
  for (const b of els.scenarioButtons) b.setAttribute('aria-pressed', String(!state.custom && b.dataset.id === state.scenario.id));
}

function setSqlOpen(open) {
  state.sqlOpen = open;
  els.sqlToggle.setAttribute('aria-expanded', String(open));
  els.sqlToggle.querySelector('.pgrr-chev').textContent = open ? '▾' : '▸';
  els.files.hidden = !open;
}

function renderForm() {
  els.scenarioButtons = SCENARIOS.map((sc) => h('button', {
    type: 'button', class: 'pgrr-scn', 'data-id': sc.id, 'aria-pressed': String(sc.id === state.scenario.id),
    onclick: () => { applyScenario(sc); renderForm(); },
  }, h('span', { class: 'pgrr-mark-sel', 'aria-hidden': 'true' }, '❯'), h('span', { class: 'pgrr-scn-id' }, sc.id), h('span', { class: 'pgrr-scn-title' }, sc.title)));
  els.scenarioNote = h('p', { class: 'pgrr-comment' }, state.scenario.blurb);
  els.cmdName = h('span', { class: 'pgrr-arg' }, state.scenario.id);

  els.run = h('button', { type: 'button', class: 'pgrr-run', onclick: run }, '⏎ Run simulation');
  els.status = h('p', { class: 'pgrr-log', 'aria-hidden': 'true' });
  els.bar = h('span', { class: 'pgrr-bar', role: 'progressbar', 'aria-label': 'Simulation progress', 'aria-valuemin': '0', hidden: true });

  els.sqlToggle = h('button', { type: 'button', class: 'pgrr-toggle', 'aria-expanded': 'false', 'aria-controls': 'pgrr-files', onclick: () => setSqlOpen(!state.sqlOpen) },
    h('span', { class: 'pgrr-ps' }, '$'), ' playground edit ', h('span', { class: 'pgrr-flag' }, '--sql'), ' ', h('span', { class: 'pgrr-chev', 'aria-hidden': 'true' }, '▸'),
    h('span', { class: 'pgrr-comment-inline' }, 'schema, workload and deploy'));
  els.files = h('div', { id: 'pgrr-files', class: 'pgrr-files', hidden: true }, FILES.map(fileCard));

  const promptScenarios = prompt('playground ', h('span', { class: 'pgrr-cmd' }, 'scenarios'));
  const scenarioList = h('div', { class: 'pgrr-scenarios', role: 'group', 'aria-label': 'Scenario' }, els.scenarioButtons);
  const promptRun = prompt('playground ', h('span', { class: 'pgrr-cmd' }, 'run'), ' ', els.cmdName, ' \\');
  const optRows = OPTIONS.map((o, i) => optionRow(o, i === OPTIONS.length - 1));
  const optList = h('div', { class: 'pgrr-opts' }, optRows);
  const runRow = h('div', { class: 'pgrr-runrow' }, els.run, els.bar);
  els.prog = h('div', { class: 'pgrr-prog', 'aria-hidden': 'true' });
  els.sr = h('p', { class: 'pgrr-sr', role: 'status', 'aria-live': 'polite' });

  const main = term('Playground',
    promptScenarios, scenarioList, els.scenarioNote, promptRun, optList, els.sqlToggle, runRow, els.status, els.sr);
  main.append(els.prog);

  els.form.replaceChildren(main, els.files);
  setSqlOpen(state.sqlOpen);
  if (!state.introDone) {
    state.introDone = true;
    introOnView(main, {
      promptScenarios, promptRun,
      scenarioBlock: [...scenarioList.children, els.scenarioNote],
      optionBlock: optRows,
      tail: [els.sqlToggle, runRow],
    });
  }
}

const STATUS_MARK = { Detected: '✖', NoRegression: '✔', InsufficientData: '?' };
const STATUSES = ['Detected', 'NoRegression', 'InsufficientData'];

function badge(status) {
  return h('span', { class: `pgrr-badge pgrr-${status}` }, h('span', { 'aria-hidden': 'true' }, `${STATUS_MARK[status] ?? '•'} `), status);
}

const fmtMs = (v) => (v >= 100 ? v.toFixed(0) : v >= 1 ? v.toFixed(2) : v.toFixed(3));
const fmtP = (p) => (p < 0.001 ? '<0.001' : p.toFixed(3));
const hasP = (r) => typeof r.pValue === 'number';
const fmtN = (n) => Number(n).toLocaleString('en-US');

// A tiny JSON highlighter with the code blocks' token colours.
function highlightJson(text) {
  const esc = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return esc.replace(/("(?:\\.|[^"\\])*")(\s*:)?|\b(-?\d+(?:\.\d+)?(?:e[+-]?\d+)?)\b|\b(true|false|null)\b/gi,
    (m, str, colon, num, kw) => {
      if (str) return colon ? `<span class="pgrr-t-key">${str}</span>${colon}` : `<span class="pgrr-t-str">${str}</span>`;
      if (num !== undefined) return `<span class="pgrr-t-num">${num}</span>`;
      return `<span class="pgrr-t-kw">${kw}</span>`;
    });
}

const nothing = (why) => h('span', { title: why }, h('span', { 'aria-hidden': 'true' }, '-'), h('span', { class: 'pgrr-sr' }, why));

function resultRow(res, floors) {
  const insufficient = res.status === 'InsufficientData';
  const shortS = (n) => n < floors.minSamples;
  const shortE = (n) => n < floors.minExecutions;
  const warn = (bad) => (bad ? 'pgrr-short' : '');
  const tr = h('tr', {
    class: res.queryid === state.selected ? 'pgrr-selected' : '', 'data-queryid': res.queryid,
    tabindex: 0, 'aria-selected': String(res.queryid === state.selected),
    onclick: () => select(res.queryid),
    onkeydown: rowKeys,
  },
  h('td', {}, badge(res.status)),
  h('td', { class: 'pgrr-q' }, h('code', {}, res.query)),
  h('td', { class: 'pgrr-val', 'data-label': 'mean' }, insufficient ? nothing('not compared: too little data') : `${fmtMs(res.meanLatencyBefore)} → ${fmtMs(res.meanLatencyAfter)} ms`),
  h('td', { class: 'pgrr-val', 'data-label': 'change' }, insufficient ? nothing('not compared: too little data') : `×${res.latencyChangeFactor.toFixed(2)}`),
  h('td', { class: 'pgrr-val', 'data-label': 'p-value' }, hasP(res) ? fmtP(res.pValue)
    : nothing(insufficient ? 'not tested: too little data' : 'not tested: no change point found')),
  h('td', { class: 'pgrr-val', 'data-label': 'significance score' }, res.status === 'Detected' ? res.confidenceScore.toFixed(3)
    : nothing(insufficient ? 'not scored: too little data' : 'not scored: not detected')),
  h('td', { class: 'pgrr-val pgrr-n', 'data-label': 'samples before / after' },
    h('span', { class: warn(shortS(res.samplesBefore) || shortS(res.samplesAfter)) }, `${fmtN(res.samplesBefore)} / ${fmtN(res.samplesAfter)}`),
    h('span', { class: `pgrr-sub ${warn(shortE(res.executionsBefore) || shortE(res.executionsAfter))}` },
      res.executionsBefore || res.executionsAfter ? `${fmtN(res.executionsBefore)} / ${fmtN(res.executionsAfter)} calls` : 'calls not counted')));
  return tr;
}

// Arrow keys walk the rows, so a long list can be read without tabbing through every one.
function rowKeys(e) {
  const tr = e.currentTarget;
  if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); select(tr.dataset.queryid); return; }
  const rows = [...tr.parentElement.querySelectorAll('tr[data-queryid]')];
  const i = rows.indexOf(tr);
  const to = { ArrowDown: rows[i + 1], ArrowUp: rows[i - 1], Home: rows[0], End: rows[rows.length - 1] }[e.key];
  if (to) { e.preventDefault(); to.focus(); }
}

const HEADS = [
  ['Verdict', null],
  ['Query', null],
  ['Before → after', 'Mean latency of the calls in the window before and after the deploy.'],
  ['Change', 'After divided by before.'],
  ['p-value', 'Welch t-test p-value for the change point the engine found. Smaller means the shift is less likely to be noise. Blank when the test did not run.'],
  ['Significance score', 'Significance score = 1 − p-value. It ranks how surprising the shift would be if nothing had changed. It is not the probability that the regression is real, or that the deploy caused it.'],
  ['Samples', 'Latency observations, and calls behind them, in the window before and after the deploy. The engine needs the minimum of each in both windows before it will judge a query.'],
];

function renderResults() {
  const r = state.result;
  if (!r) { els.results.replaceChildren(); return; }
  const { response, request } = r;
  if (response.error) {
    els.results.replaceChildren(term('Output', h('p', { class: 'pgrr-error' }, `error: ${response.error}`)));
    return;
  }
  const all = response.results;
  const floors = { minSamples: request.config.minSamples, minExecutions: request.config.minExecutions };
  const counts = tally(all);
  const view = state.view;

  // The chart must outlive any change to the list: keep what was selected when it is still there.
  if (!all.some((x) => x.queryid === state.selected)) state.selected = visibleResults(all, { ...view, filter: 'all', q: '' })[0]?.queryid ?? null;

  const verdict = summaryText(counts, all.length);
  els.summary = h('p', { class: `pgrr-summary pgrr-tone-${verdict.tone}` }, verdict.text, all.length ? ' Select a row to see its series.' : '');

  const chip = (value, label, n, status) => h('button', {
    type: 'button', class: `pgrr-chip${status ? ` pgrr-${status}` : ''}`, 'data-filter': value, 'aria-pressed': String(view.filter === value),
    disabled: n === 0 && value !== 'all', onclick: () => { view.filter = value; refreshList(); },
  }, status && h('span', { 'aria-hidden': 'true' }, `${STATUS_MARK[status]} `), label, ' ', h('span', { class: 'pgrr-chip-n' }, fmtN(n)));
  els.chips = h('div', { class: 'pgrr-chips', role: 'group', 'aria-label': 'Filter by verdict' },
    chip('all', 'All', all.length), ...STATUSES.map((st) => chip(st, st, counts[st], st)));

  els.search = h('input', {
    type: 'search', class: 'pgrr-search', value: view.q, placeholder: 'search the SQL', 'aria-label': 'Search queries by SQL text',
    autocomplete: 'off', spellcheck: 'false',
    oninput: (e) => { view.q = e.target.value; refreshList(); },
  });
  els.sort = h('select', { class: 'pgrr-sort', 'aria-label': 'Sort queries by', onchange: (e) => { view.sort = e.target.value; refreshList(); } },
    Object.entries(SORTS).map(([k, v]) => h('option', { value: k, selected: k === view.sort }, v.label)));
  els.count = h('span', { class: 'pgrr-count', role: 'status', 'aria-live': 'polite' });
  const tools = h('div', { class: 'pgrr-tools' }, els.search,
    h('label', { class: 'pgrr-sort-label' }, 'sort ', els.sort), els.count);

  els.tbody = h('tbody', {});
  const table = h('table', { class: 'pgrr-table', 'aria-describedby': 'pgrr-notes' },
    h('thead', {}, h('tr', {}, HEADS.map(([text, tip]) => h('th', { scope: 'col', title: tip }, text)))),
    els.tbody);
  els.tableWrap = h('div', { class: 'pgrr-tablewrap', tabindex: -1 }, table);

  const notes = h('div', { id: 'pgrr-notes', class: 'pgrr-notes' },
    h('p', { class: 'pgrr-comment' }, h('b', {}, 'Significance score'), ' is 1 − p. It ranks how surprising the shift would be if nothing had changed. It is not the probability that the regression is real, or that the deploy caused it.'),
    h('p', { class: 'pgrr-comment' }, h('b', {}, 'Samples'), ` are the latency observations (and the calls behind them) in the ${request.config.windowMinutes} minutes before and after the deploy, before / after. `,
      `A query is judged only with at least ${fmtN(floors.minSamples)} samples and ${fmtN(floors.minExecutions)} calls in both windows; the counts that fall short are marked.`));

  els.chartBox = h('div', { class: 'pgrr-chart' });

  const lastRows = request.snapshots[request.snapshots.length - 1].rows;
  const pre = h('pre', { class: 'pgrr-json', hidden: true, id: 'pgrr-json' });
  pre.innerHTML = highlightJson(JSON.stringify(lastRows, null, 2));
  const download = h('a', {
    class: 'pgrr-download', hidden: true, download: 'pg_stat_statements-snapshots.json',
    href: URL.createObjectURL(new Blob([JSON.stringify(request, null, 2)], { type: 'application/json' })),
  }, '$ download pg_stat_statements-snapshots.json');
  const rawComment = h('p', { class: 'pgrr-comment', hidden: true }, `${request.snapshots.length} snapshots of pg_stat_statements, one every 30 s of virtual time; the last one:`);
  const rawToggle = h('button', { type: 'button', class: 'pgrr-toggle', 'aria-expanded': 'false', 'aria-controls': 'pgrr-json',
    onclick: () => {
      const open = rawToggle.getAttribute('aria-expanded') !== 'true';
      rawToggle.setAttribute('aria-expanded', String(open));
      rawToggle.querySelector('.pgrr-chev').textContent = open ? '▾' : '▸';
      pre.hidden = download.hidden = rawComment.hidden = !open;
    } },
  h('span', { class: 'pgrr-ps' }, '$'), ' cat ', h('span', { class: 'pgrr-arg' }, 'snapshots.json'), ' ', h('span', { class: 'pgrr-chev', 'aria-hidden': 'true' }, '▸'),
  h('span', { class: 'pgrr-comment-inline' }, 'what the engine received'));

  els.results.replaceChildren(term('Output',
    prompt('playground ', h('span', { class: 'pgrr-cmd' }, 'report'), ' ', h('span', { class: 'pgrr-arg' }, state.custom ? 'custom' : state.scenario.id)),
    els.chips, els.summary, tools, els.tableWrap, notes, els.chartBox, rawToggle, rawComment, pre, download));
  refreshList();
  drawChart();
}

// Redraws only the rows: the chart, the search box and its caret stay where they are.
function refreshList() {
  const { response, request } = state.result;
  const floors = { minSamples: request.config.minSamples, minExecutions: request.config.minExecutions };
  const shown = visibleResults(response.results, state.view);
  els.tbody.replaceChildren(...(shown.length
    ? shown.map((res) => resultRow(res, floors))
    : [h('tr', { class: 'pgrr-none' }, h('td', { colspan: HEADS.length }, response.results.length
      ? 'No query matches this search and filter. ' : 'No queries.',
    response.results.length && h('button', { type: 'button', class: 'pgrr-linkbtn', onclick: () => {
      state.view.q = ''; state.view.filter = 'all'; els.search.value = ''; refreshList();
    } }, 'Clear them')))]));
  for (const b of els.chips.querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.filter === state.view.filter));
  els.count.textContent = `showing ${fmtN(shown.length)} of ${fmtN(response.results.length)}`;
  const hidden = state.selected && !shown.some((x) => x.queryid === state.selected);
  els.chartBox?.classList.toggle('pgrr-hidden-row', Boolean(hidden));
}

function select(queryid) {
  state.selected = queryid;
  for (const tr of els.tbody.querySelectorAll('tr[data-queryid]')) {
    const on = tr.dataset.queryid === queryid;
    tr.classList.toggle('pgrr-selected', on);
    tr.setAttribute('aria-selected', String(on));
  }
  drawChart();
}

// ---- chart --------------------------------------------------------------

function niceMax(v) {
  const pow = 10 ** Math.floor(Math.log10(v || 1));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * pow >= v) return m * pow;
  return 10 * pow;
}

function drawChart() {
  const { response, request } = state.result;
  const res = response.results.find((x) => x.queryid === state.selected);
  const series = response.series.find((x) => x.queryid === state.selected);
  if (!res || !series) { els.chartBox.replaceChildren(); return; }

  const W = 720, H = 300, m = { l: 56, r: 30, t: 28, b: 44 };
  const t0 = series.points[0].at, t1 = series.points[series.points.length - 1].at;
  const xs = (t) => m.l + ((t - t0) / (t1 - t0)) * (W - m.l - m.r);
  const interval = series.points.filter((p) => p.intervalKnown && p.intervalCalls > 0);
  const cumulative = series.points.filter((p) => p.cumulativeMeanMs > 0);
  const ymax = niceMax(Math.max(...interval.map((p) => p.intervalMeanMs), ...cumulative.map((p) => p.cumulativeMeanMs), 0.001) * 1.08);
  const ys = (v) => H - m.b - (v / ymax) * (H - m.t - m.b);
  const path = (pts, key) => pts.map((p, i) => `${i ? 'L' : 'M'}${xs(p.at).toFixed(1)} ${ys(p[key]).toFixed(1)}`).join(' ');

  const g = svg('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', class: 'pgrr-svg', 'aria-label': `Latency of ${res.query} over time, cumulative mean versus per-interval mean, with the deploy marked` });
  for (let i = 0; i <= 4; i++) {
    const v = (ymax * i) / 4;
    g.append(svg('line', { x1: m.l, x2: W - m.r, y1: ys(v), y2: ys(v), class: 'pgrr-grid-line' }));
    g.append(svg('text', { x: m.l - 8, y: ys(v) + 4, class: 'pgrr-axis', 'text-anchor': 'end' }, fmtMs(v)));
  }
  g.append(svg('text', { x: 14, y: H / 2, class: 'pgrr-axis', transform: `rotate(-90 14 ${H / 2})`, 'text-anchor': 'middle' }, 'mean latency (ms)'));
  const mins = Math.round((t1 - t0) / 60000);
  for (let mnt = 0; mnt <= mins; mnt += 2) {
    const x = xs(t0 + mnt * 60000);
    const rel = Math.round((t0 + mnt * 60000 - request.deployAt) / 60000);
    g.append(svg('text', { x, y: H - m.b + 18, class: 'pgrr-axis', 'text-anchor': 'middle' }, rel > 0 ? `+${rel}` : String(rel)));
  }
  g.append(svg('text', { x: (m.l + W - m.r) / 2, y: H - 6, class: 'pgrr-axis', 'text-anchor': 'middle' }, 'minutes from the deploy'));

  const vline = (t, cls, label, dy) => {
    g.append(svg('line', { x1: xs(t), x2: xs(t), y1: m.t - 6, y2: H - m.b, class: cls }));
    g.append(svg('text', { x: xs(t) + 5, y: m.t + dy, class: 'pgrr-mark' }, label));
  };
  vline(request.deployAt, 'pgrr-deploy-line', 'deploy', 0);
  if (res.detectedChangeAt) vline(res.detectedChangeAt, 'pgrr-detect-line', 'change point found', 14);

  g.append(svg('path', { d: path(cumulative, 'cumulativeMeanMs'), class: 'pgrr-line-cum' }));
  g.append(svg('path', { d: path(interval, 'intervalMeanMs'), class: 'pgrr-line-int' }));
  for (const p of series.points.filter((q) => q.reset)) {
    const x = xs(p.at);
    g.append(svg('path', { d: `M${x} ${H - m.b - 2} l-6 -11 h12 z`, class: 'pgrr-reset' }, svg('title', {}, 'pg_stat_statements was reset here')));
  }

  const legend = h('ul', { class: 'pgrr-legend' },
    h('li', {}, h('i', { class: 'pgrr-sw pgrr-sw-int' }), 'mean of the calls since the previous scrape (what the radar analyses)'),
    h('li', {}, h('i', { class: 'pgrr-sw pgrr-sw-cum' }), 'pg_stat_statements.mean_exec_time (cumulative since the last reset)'),
    series.points.some((p) => p.reset) && h('li', {}, h('i', { class: 'pgrr-sw pgrr-sw-reset' }), 'counter reset detected'));
  const win = (label, samples, calls, shortS, shortE) => h('span', {}, `${label}: `,
    h('span', { class: shortS ? 'pgrr-short' : '' }, `${fmtN(samples)} samples`), ', ',
    h('span', { class: shortE ? 'pgrr-short' : '' }, `${fmtN(calls)} calls`));
  const f = request.config;
  const counts = h('p', { class: 'pgrr-comment pgrr-window-counts' },
    win(`${f.windowMinutes} min before the deploy`, res.samplesBefore, res.executionsBefore, res.samplesBefore < f.minSamples, res.executionsBefore < f.minExecutions),
    ' · ',
    win('after', res.samplesAfter, res.executionsAfter, res.samplesAfter < f.minSamples, res.executionsAfter < f.minExecutions),
    ` (needs ${fmtN(f.minSamples)} and ${fmtN(f.minExecutions)} in each)`);
  els.chartBox.replaceChildren(h('p', { class: 'pgrr-comment pgrr-chart-title' }, res.query), counts, g, legend);
  drawLines(g);
}

// ---- run ----------------------------------------------------------------

const BAR_CELLS = 24;
const barText = (done, total) => {
  const filled = Math.round((done / total) * BAR_CELLS);
  return `${'█'.repeat(filled)}${'░'.repeat(BAR_CELLS - filled)} ${done}/${total}`;
};

const SPIN = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
let spinTimer;
function spin(on) {
  clearInterval(spinTimer);
  if (!on) return;
  const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  let i = 0;
  els.bar.textContent = still ? '…' : SPIN[0];
  if (!still) spinTimer = setInterval(() => { els.bar.textContent = SPIN[(i = (i + 1) % SPIN.length)]; }, 90);
}

function setStatus(text, failed = false) {
  els.sr.textContent = text || '';
  els.status.classList.toggle('pgrr-fail', failed);
  typeLog(els.status, text);
}

// The rail across the top of the card: sliding while the engine loads,
// then filling as the simulation advances.
function setProgress(frac) {
  els.prog.classList.toggle('is-on', frac !== null);
  els.prog.classList.toggle('is-wait', frac === 0);
  if (frac !== null && frac > 0) els.prog.style.setProperty('--prog', String(frac));
}

async function run() {
  if (state.running) return;
  state.running = true;
  els.run.disabled = true;
  els.bar.hidden = false;
  els.bar.removeAttribute('aria-valuenow');
  els.bar.removeAttribute('aria-valuemax');
  setProgress(0);
  els.results.classList.add('pgrr-stale');
  els.results.setAttribute('aria-busy', 'true');
  try {
    setStatus('Loading PostgreSQL and the detection engine (first run only)…');
    spin(true);
    const [pg] = await Promise.all([loadPostgres(), loadEngine()]);
    spin(false);

    let lastPhase = '';
    const request = await simulate(pg, { ...state.params }, ({ done, total, phase }) => {
      els.bar.setAttribute('aria-valuemax', String(total));
      els.bar.setAttribute('aria-valuenow', String(done));
      els.bar.textContent = barText(done, total);
      setProgress(Math.max(.02, done / total));
      if (phase !== lastPhase) { lastPhase = phase; setStatus(phase); }
    });
    setStatus('Analysing with the correlation engine…');
    const response = JSON.parse(globalThis.pgrrAnalyse(JSON.stringify(request)));
    state.result = { request, response };
    const keep = response.results?.some((x) => x.queryid === state.selected);
    if (!keep) state.selected = visibleResults(response.results ?? [], { filter: 'all', q: '', sort: 'severity' })[0]?.queryid ?? null;
    setProgress(1);
    renderResults();
    landResults(els.results);
    const r = els.results.getBoundingClientRect();
    if (r.top > innerHeight * .7) scrollTo({ top: scrollY + r.top - innerHeight * .22, behavior: reduced() ? 'auto' : 'smooth' });
    const expected = !state.custom && state.scenario.expected;
    setStatus(expected ? `Done. This scenario is expected to report ${expected}.` : 'Done.');
  } catch (err) {
    console.error(err);
    spin(false);
    // Results from an earlier run belong to other SQL and other settings: leave none standing next to the error.
    state.result = null;
    renderResults();
    setStatus(`Something went wrong: ${err.message || err}`, true);
  } finally {
    els.results.classList.remove('pgrr-stale');
    els.results.removeAttribute('aria-busy');
    state.running = false;
    els.run.disabled = false;
    els.bar.hidden = true;
    setTimeout(() => setProgress(null), 500);
  }
}

function init() {
  if (!ROOT) return;
  ROOT.replaceChildren();
  els.form = h('div', { class: 'pgrr-form' });
  els.results = h('div', { class: 'pgrr-results', 'aria-live': 'polite' });
  ROOT.append(els.form, els.results);
  renderForm();
}
init();
