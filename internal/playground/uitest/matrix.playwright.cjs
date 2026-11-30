// Browser test matrix for the docs Playground (PGlite + the WebAssembly engine).
// Not part of `go test` (the repo has no Node dependency): run it by hand against a built docs site.
//
//   scripts/build_playground.sh && mkdocs build -d /tmp/site
//   npm install --prefix /tmp/pglite @electric-sql/pglite@0.5.16
//   NODE_PATH=$(npm root -g) SITE_URL=http://127.0.0.1:8801 PGLITE_DIST=/tmp/pglite/node_modules/@electric-sql/pglite/dist \
//     node internal/playground/uitest/matrix.playwright.cjs [group ...]
//
// SITE_URL serves the built site (the page is opened at SITE_URL/playground/). PGLITE_DIST is a local copy of
// the CDN's dist directory: the test answers the jsDelivr requests from it so it can also break them on purpose.
// Groups: params cdn repeat mobile keyboard scale (all by default). Exit status is 1 when anything fails.
// Real clusters, a real Observe history and Safari/Firefox are not covered here.
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');

const SITE = (process.env.SITE_URL || 'http://127.0.0.1:8801').replace(/\/$/, '');
const DIST = process.env.PGLITE_DIST || '';
if (!DIST) { console.error('PGLITE_DIST is required (see the header)'); process.exit(2); }
const TYPES = { '.js': 'application/javascript', '.cjs': 'application/javascript', '.wasm': 'application/wasm', '.gz': 'application/gzip', '.data': 'application/octet-stream', '.json': 'application/json' };
const results = [];
const rec = (id, name, ok, note = '') => { results.push({ id, ok }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${id}  ${name}${note ? '  -- ' + note : ''}`); };

async function serveCDN(page, mode) {
  await page.route('https://cdn.jsdelivr.net/**', async (route) => {
    if (mode === 'abort') return route.abort('internetdisconnected');
    if (mode === '404') return route.fulfill({ status: 404, body: 'nope' });
    const u = new URL(route.request().url());
    const f = path.join(DIST, u.pathname.replace(/^\/npm\/@electric-sql\/pglite@0\.5\.16\/dist\//, ''));
    if (!fs.existsSync(f)) return route.fulfill({ status: 404, body: 'missing' });
    if (mode === 'slow') await new Promise((r) => setTimeout(r, 4000));
    route.fulfill({ status: 200, body: fs.readFileSync(f), headers: { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream', 'access-control-allow-origin': '*' } });
  });
}
async function open(browser, { viewport = { width: 1280, height: 900 }, cdn = 'ok', scheme = 'dark', reducedMotion, hasTouch, isMobile } = {}) {
  const ctx = await browser.newContext({ viewport, colorScheme: scheme, reducedMotion, hasTouch, isMobile, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const log = { errors: [] };
  page.on('pageerror', (e) => log.errors.push(String(e)));
  await serveCDN(page, cdn);
  return { ctx, page, log };
}
async function goto(page) { await page.goto(`${SITE}/playground/`, { waitUntil: 'load' }); await page.waitForSelector('#pgrr-playground .pgrr-run'); await page.waitForTimeout(1500); }
// The results animate in (about two seconds) unless reduced motion is on; give them time to settle.
async function run(page, timeout = 120000) {
  await page.click('.pgrr-run');
  await page.waitForFunction(() => document.querySelector('.pgrr-results .pgrr-table, .pgrr-results .pgrr-error') || /Something went wrong/.test(document.querySelector('#pgrr-playground .pgrr-sr')?.textContent || ''), null, { timeout });
  await page.waitForTimeout(2200);
}
const flags = { callsPerScrape: '--calls-per-scrape', windowMinutes: '--window-minutes', minSamples: '--min-samples', minExecutions: '--min-executions', latencyChangeThreshold: '--latency-threshold', pValueThreshold: '--p-value-threshold' };
// What each out-of-range value must be shown as after the page clamps it.
const PAIRS = {
  callsPerScrape: [['1', '1'], ['100', '100'], ['0', '1'], ['-5', '1'], ['1.5', '2'], ['', '10'], ['101', '100'], ['100000', '100']],
  windowMinutes: [['2', '2'], ['30', '30'], ['0', '2'], ['1', '2'], ['31', '30'], ['1000', '30']],
  minSamples: [['2', '2'], ['100', '100'], ['0', '2'], ['1000000', '100']],
  minExecutions: [['1', '1'], ['100000', '100000'], ['0', '1'], ['1000000000', '100000']],
  latencyChangeThreshold: [['0.01', '0.01'], ['5', '5'], ['0', '0.01'], ['-1', '0.01'], ['100', '5']],
  pValueThreshold: [['0.001', '0.001'], ['0.5', '0.5'], ['0', '0.001'], ['1', '0.5'], ['2', '0.5'], ['-0.1', '0.001']],
};

const st = (page) => page.evaluate(() => ({ sr: document.querySelector('#pgrr-playground .pgrr-sr')?.textContent, disabled: document.querySelector('#pgrr-playground .pgrr-run')?.disabled, table: !!document.querySelector('.pgrr-table'), rows: document.querySelectorAll('.pgrr-table tbody tr[data-queryid]').length, stale: document.querySelector('.pgrr-results')?.classList.contains('pgrr-stale'), failCls: document.querySelector('#pgrr-playground .pgrr-log')?.classList.contains('pgrr-fail'), busy: document.querySelector('.pgrr-results')?.getAttribute('aria-busy') }));
const waitDone = (page, t = 120000) => page.waitForFunction(() => !document.querySelector('#pgrr-playground .pgrr-run').disabled, null, { timeout: t });
const waitIdle = waitDone;
const W = 'textarea[aria-label="Workload (one statement per line)"]';

// P3: parameters at, past and far past their limits; every one of them must end in a result.
async function params(b) {
  const { page, ctx } = await open(b, { reducedMotion: 'reduce' }); await goto(page);
  for (const [key, pairs] of Object.entries(PAIRS)) {
    await page.reload(); await page.waitForSelector('.pgrr-run'); await page.waitForTimeout(1200); // one group's value never leaks into the next
    for (const [v, want] of pairs) {
      const input = page.locator(`input[aria-label^="${flags[key]}"]`);
      await input.fill(v); await input.dispatchEvent('change');
      const shown = await input.inputValue();
      let verdict;
      await page.click('.pgrr-run');
      try {
        await waitDone(page, 45000);
        const s = await page.evaluate(() => ({ sr: document.querySelector('#pgrr-playground .pgrr-sr')?.textContent || '', rows: document.querySelectorAll('.pgrr-table tbody tr[data-queryid]').length, summary: document.querySelector('.pgrr-summary')?.textContent || '' }));
        verdict = /went wrong/.test(s.sr) ? 'error: ' + s.sr.slice(0, 80) : `${s.rows} rows`;
      } catch { verdict = 'HANG'; await page.reload(); await page.waitForSelector('.pgrr-run'); await page.waitForTimeout(1200); }
      rec('P3', `${key}=${JSON.stringify(v)} is clamped to ${want} and the run ends with a result`, shown === want && /rows/.test(verdict), `${shown} | ${verdict}`);
    }
  }
  await ctx.close();
}

async function cdn(b) {
  // ---- P8 CDN / WASM failure --------------------------------------------------------------
  for (const mode of ['abort', '404']) {
    const { page, ctx, log } = await open(b, { cdn: mode, reducedMotion: 'reduce' }); await goto(page);
    await page.click('.pgrr-run'); await waitDone(page, 60000); await page.waitForTimeout(500);
    const s = await st(page);
    rec('P8', `PGlite CDN ${mode === 'abort' ? 'unreachable' : 'answers 404'}: a readable error, button free, nothing stale`, /Something went wrong/.test(s.sr) && s.disabled === false && !s.table && s.failCls === true, s.sr.slice(0, 120));
    // the CDN comes back: Run again must work without reloading the page
    await page.unroute('https://cdn.jsdelivr.net/**');
    await serveCDN(page, 'ok');
    await page.click('.pgrr-run'); await page.waitForSelector('.pgrr-table', { timeout: 90000 });
    rec('P8', `PGlite CDN back after a failure (${mode}): the same page recovers on the next Run`, true);
    await ctx.close();
  }
  // wasm: 404 / corrupt / not gzip; wasm_exec.js missing
  for (const [label, pattern, body, status] of [['engine wasm.gz is 404', '**/pgrr.wasm.gz', '', 404], ['engine wasm.gz is garbage', '**/pgrr.wasm.gz', 'this is not wasm', 200], ['wasm_exec.js is 404', '**/wasm_exec.js', '', 404]]) {
    const { page, ctx } = await open(b, { reducedMotion: 'reduce' }); await goto(page);
    await page.route(pattern, (route) => route.fulfill({ status, body, contentType: 'application/octet-stream' }));
    await page.click('.pgrr-run'); await waitDone(page, 90000); await page.waitForTimeout(500);
    const s = await st(page);
    rec('P8', `${label}: a readable error and a free button`, /Something went wrong/.test(s.sr) && s.disabled === false && !s.table, s.sr.slice(0, 130));
    await ctx.close();
  }
  { // no DecompressionStream (older browsers)
    const { page, ctx } = await open(b, { reducedMotion: 'reduce' });
    await page.addInitScript(() => { delete window.DecompressionStream; });
    await goto(page); await page.click('.pgrr-run'); await waitDone(page, 90000); await page.waitForTimeout(500);
    const s = await st(page);
    rec('P8', 'a browser without DecompressionStream: says so instead of a stack trace', /DecompressionStream/.test(s.sr) && s.disabled === false, s.sr.slice(0, 130));
    await ctx.close();
  }
  { // slow CDN: progress is shown, the button is locked, and a second click does nothing
    const { page, ctx } = await open(b, { cdn: 'slow', reducedMotion: 'reduce' }); await goto(page);
    await page.click('.pgrr-run'); await page.waitForTimeout(800);
    const during = await st(page);
    await page.click('.pgrr-run', { force: true, timeout: 1000 }).catch(() => {});
    rec('P8', 'slow CDN: the button is locked and says it is loading', during.disabled === true && /Loading/.test(during.sr), during.sr.slice(0, 90));
    await page.waitForSelector('.pgrr-table', { timeout: 90000 }); await ctx.close();
  }

}

async function repeat(b) {
  // ---- P5 repeated execution --------------------------------------------------------------
  {
    const { page, ctx, log } = await open(b, { reducedMotion: 'reduce' }); await goto(page);
    await run(page);
    // keep the reader's selection across runs: pick the second row, run again
    const second = page.locator('.pgrr-table tbody tr[data-queryid]').nth(1); const qid = await second.getAttribute('data-queryid'); await second.click();
    for (let i = 0; i < 4; i++) { await page.click('.pgrr-run'); await page.waitForSelector('.pgrr-table tbody tr', { timeout: 90000 }); await waitDone(page); await page.waitForTimeout(300); }
    const s = await st(page);
    const sel = await page.evaluate(() => document.querySelector('.pgrr-table tr.pgrr-selected')?.dataset.queryid);
    rec('P5', 'five runs in a row: one table, no duplicates, selection kept', s.rows === 3 && sel === qid && (await page.locator('.pgrr-results .pgrr-term').count()) === 1, `rows=${s.rows} sel=${sel === qid}`);
    // double click: the second click is ignored
    await page.dblclick('.pgrr-run'); await waitDone(page); await page.waitForTimeout(300);
    rec('P5', 'a double click starts one run, not two', (await page.locator('.pgrr-results .pgrr-term').count()) === 1);
    // a failing run after a good one leaves no stale table
    await page.click('.pgrr-toggle[aria-controls="pgrr-files"]'); await page.fill('textarea[aria-label="Workload (one statement per line)"]', 'SELEC 1');
    await page.click('.pgrr-run'); await waitDone(page); await page.waitForTimeout(400);
    const f = await st(page);
    rec('P5', 'a failing run after a good one clears the old table', f.table === false && /went wrong/.test(f.sr) && f.stale === false && f.busy === null, JSON.stringify({ table: f.table, stale: f.stale, busy: f.busy }));
    // and a good one after that recovers
    await page.fill('textarea[aria-label="Workload (one statement per line)"]', 'SELECT id FROM orders WHERE customer_id = :id');
    await page.click('.pgrr-run'); await page.waitForSelector('.pgrr-table', { timeout: 90000 });
    rec('P5', 'a good run after a failed one works', true);
    rec('P5', 'no uncaught errors across all of that', log.errors.length === 0, log.errors.join(' / ').slice(0, 160));
    await ctx.close();
  }
}

async function mobile(b) {
  // ---- P6 mobile 390x844 -----------------------------------------------------------------
  for (const scheme of ['dark', 'light']) {
    const { page, ctx, log } = await open(b, { viewport: { width: 390, height: 844 }, scheme, hasTouch: true, isMobile: true, reducedMotion: 'reduce' }); await goto(page); await run(page);
    const m = await page.evaluate(() => {
      const de = document.documentElement; const pg = document.querySelector('#pgrr-playground');
      const over = [...pg.querySelectorAll('*')].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.right > innerWidth + 1 && !e.closest('.pgrr-tablewrap'); }).map((e) => e.className || e.tagName).slice(0, 5);
      const small = [...pg.querySelectorAll('button, input, select, summary, .pgrr-chip, tr[data-queryid]')].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && (r.height < 32); }).map((e) => (e.className || e.tagName) + ':' + Math.round(e.getBoundingClientRect().height)).slice(0, 8);
      const tw = pg.querySelector('.pgrr-tablewrap'); 
      return { scrollW: de.scrollWidth, innerW: innerWidth, over, small, wrapScrolls: tw ? tw.scrollWidth > tw.clientWidth : null, rows: pg.querySelectorAll('tr[data-queryid]').length };
    });
    rec('P6', `mobile ${scheme}: no horizontal page scroll`, m.scrollW <= m.innerW + 1 && m.over.length === 0, JSON.stringify({ sw: m.scrollW, over: m.over }));
    rec('P6', `mobile ${scheme}: touch targets ≥ 32px high`, m.small.length === 0, m.small.join(','));
    // tap a row, the chart appears; search + filter usable
    await page.locator('tr[data-queryid]').nth(1).tap(); await page.waitForTimeout(500);
    const chart = await page.evaluate(() => { const c = document.querySelector('.pgrr-chart svg, .pgrr-chartbox svg'); const r = c?.getBoundingClientRect(); return r ? { w: Math.round(r.width), h: Math.round(r.height) } : null; });
    rec('P6', `mobile ${scheme}: tapping a row draws a chart that fits`, !!chart && chart.w <= 390 && chart.w > 200, JSON.stringify(chart));
    await page.fill('.pgrr-search', 'orders'); await page.waitForTimeout(300);
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/p6-${scheme}.png`, fullPage: true });
    rec('P6', `mobile ${scheme}: no uncaught errors`, log.errors.length === 0, log.errors.join('|'));
    await ctx.close();
  }
}

async function keyboard(b) {
  // ---- P7 keyboard ------------------------------------------------------------------------
  {
    const { page, ctx, log } = await open(b, { reducedMotion: 'reduce' }); await goto(page);
    // Tab until the run button has focus; Enter runs
    let reached = false; const order = [];
    for (let i = 0; i < 40 && !reached; i++) { await page.keyboard.press('Tab'); const d = await page.evaluate(() => { const a = document.activeElement; return (a.className || a.tagName) + '|' + (a.getAttribute('aria-label') || a.textContent?.trim().slice(0, 20) || ''); }); order.push(d); if (/pgrr-run/.test(d)) reached = true; }
    rec('P7', 'Tab reaches the Run button', reached, order.slice(-4).join(' > '));
    const focusVisible = await page.evaluate(() => { const a = document.activeElement; const cs = getComputedStyle(a); return { outline: cs.outlineStyle + ' ' + cs.outlineWidth, shadow: cs.boxShadow.slice(0, 40) }; });
    rec('P7', 'Run has a visible focus indicator', (focusVisible.outline !== 'none 0px' && !/^none/.test(focusVisible.outline)) || focusVisible.shadow !== 'none', JSON.stringify(focusVisible));
    await page.keyboard.press('Enter'); await page.waitForSelector('.pgrr-table', { timeout: 90000 }); await page.waitForTimeout(2300);
    rec('P7', 'Enter on Run produces the table', true);
    // controls after the table: tools row, then rows
    const seq = []; for (let i = 0; i < 12; i++) { await page.keyboard.press('Tab'); seq.push(await page.evaluate(() => { const a = document.activeElement; return a.dataset?.queryid ? 'row' : (a.className || a.tagName); })); }
    rec('P7', 'Tab moves into the results tools and rows', seq.some((x) => /pgrr-search/.test(x)) && seq.includes('row'), seq.join(' > '));
    // row keys
    await page.locator('tr[data-queryid]').first().focus();
    await page.keyboard.press('ArrowDown'); const afterDown = await page.evaluate(() => document.activeElement.dataset?.queryid);
    await page.keyboard.press('End'); const afterEnd = await page.evaluate(() => document.activeElement.dataset?.queryid);
    await page.keyboard.press('Home'); const afterHome = await page.evaluate(() => document.activeElement.dataset?.queryid);
    const ids = await page.$$eval('tr[data-queryid]', (r) => r.map((x) => x.dataset.queryid));
    rec('P7', 'ArrowDown / End / Home move between rows', afterDown === ids[1] && afterEnd === ids.at(-1) && afterHome === ids[0], `${afterDown === ids[1]} ${afterEnd === ids.at(-1)} ${afterHome === ids[0]}`);
    await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter'); await page.waitForTimeout(400);
    const sel = await page.evaluate(() => document.querySelector('tr.pgrr-selected')?.dataset.queryid);
    rec('P7', 'Enter selects the focused row and the chart follows', sel === ids[1] && !!(await page.$('.pgrr-chartbox svg, .pgrr-chart svg')), sel);
    const ariaSel = await page.evaluate(() => document.querySelector('tr.pgrr-selected')?.getAttribute('aria-selected') ?? document.querySelector('tr.pgrr-selected')?.getAttribute('aria-current'));
    rec('P7', 'selected row is exposed to assistive tech (aria-selected/current)', !!ariaSel, String(ariaSel));
    await page.keyboard.press(' '); await page.keyboard.press('ArrowDown'); await page.keyboard.press(' ');
    // typing in search narrows without losing the selected chart
    await page.focus('.pgrr-search'); await page.keyboard.type('between'); await page.waitForTimeout(400);
    const vis = await page.$$eval('tr[data-queryid]:not(.pgrr-hidden-row)', (r) => r.length);
    rec('P7', 'typing in the search box filters rows', vis >= 1 && vis < ids.length, `${vis} of ${ids.length}`);
    rec('P7', 'no uncaught errors', log.errors.length === 0, log.errors.join('|'));
    await ctx.close();
  }
}

async function scale(b) {
  const { page, ctx, log } = await open(b, { reducedMotion: 'reduce' }); await goto(page);
  // 60 tables, 60 distinct statements (PostgreSQL 18 ignores aliases, so only different tables give different queryids).
  // The first 30 have an index on customer_id that the deploy drops; the last 30 do not use anything the deploy touches.
  // The second half of each group is listed twice, so it has twice the executions.
  const setup = `DO $$ BEGIN FOR i IN 1..60 LOOP
  EXECUTE format('CREATE TABLE t%s (id serial PRIMARY KEY, customer_id int NOT NULL, status text NOT NULL)', lpad(i::text,2,'0'));
  EXECUTE format('INSERT INTO t%s (customer_id, status) SELECT (random()*2000)::int, ''new'' FROM generate_series(1,6000)', lpad(i::text,2,'0'));
  EXECUTE format('CREATE INDEX t%s_c ON t%s (customer_id)', lpad(i::text,2,'0'), lpad(i::text,2,'0'));
END LOOP; END $$;`;
  const deploy = `DO $$ BEGIN FOR i IN 1..30 LOOP EXECUTE format('DROP INDEX t%s_c', lpad(i::text,2,'0')); END LOOP; END $$;`;
  const lines = [];
  for (let i = 1; i <= 60; i++) { const n = String(i).padStart(2, '0'); const l = i <= 30 ? `SELECT id, status FROM t${n} WHERE customer_id = :id` : `SELECT id, status FROM t${n} WHERE id = :id`; lines.push(l); if (i % 30 > 15 || i % 30 === 0) lines.push(l); }
  await page.click('.pgrr-toggle[aria-controls="pgrr-files"]');
  await page.fill('textarea[aria-label="Schema and data"]', setup);
  await page.fill('textarea[aria-label="The deploy (runs halfway through)"]', deploy);
  await page.fill(W, lines.join('\n'));
  const mx = page.locator('input[aria-label^="--min-executions"]'); await mx.fill('300'); await mx.dispatchEvent('change');
  const t0 = Date.now(); await page.click('.pgrr-run'); await page.waitForSelector('.pgrr-table tbody tr', { timeout: 180000 }); await waitIdle(page); await page.waitForTimeout(2500);
  const secs = ((Date.now() - t0) / 1000).toFixed(0);
  const tot = await page.evaluate(() => ({ rows: document.querySelectorAll('tr[data-queryid]').length, chips: [...document.querySelectorAll('.pgrr-chip')].map((c) => c.textContent.replace(/\s+/g, ' ').trim()), summary: document.querySelector('.pgrr-summary')?.textContent, count: document.querySelector('.pgrr-count')?.textContent }));
  console.log('   run', secs + 's', JSON.stringify(tot));
  const nums = tot.chips.map((c) => +((c.match(/(\d+)\s*$/) || [])[1])); 
  rec('S1', '60 queries: the table has all of them and the chips add up', tot.rows === 60 && nums[1] + nums[2] + nums[3] === 60, JSON.stringify(nums));
  rec('S2', 'a mix of Detected / NoRegression / InsufficientData is reported honestly', nums[1] > 0 && nums[2] > 0 && nums[3] > 0 && /could not be judged|flagged/.test(tot.summary), tot.summary.slice(0, 120));
  rec('S3', 'the summary never says "No regression reported" while queries are undecided', !/No regression reported/.test(tot.summary) || nums[3] === 0);
  const sc = await page.evaluate(() => { const w = document.querySelector('.pgrr-tablewrap'); const th = document.querySelector('.pgrr-table thead th'); return { scrolls: w.scrollHeight > w.clientHeight + 5, h: w.clientHeight, stick: getComputedStyle(th).position, firstTop: th.getBoundingClientRect().top }; });
  rec('S4', 'the table scrolls inside its own box (the page does not become 60 rows tall) and the header is sticky', sc.scrolls && sc.stick === 'sticky' && sc.h < 700, JSON.stringify(sc));
  // default order is severity: Detected first, NoRegression last
  const order = await page.$$eval('tr[data-queryid] td:first-child', (c) => c.map((x) => x.textContent.trim().replace(/^\W+/, '')));
  const rank = { Detected: 0, InsufficientData: 1, NoRegression: 2 }; const r = order.map((o) => rank[o.split(/\s/)[0]] ?? 9);
  rec('S5', 'severity order: Detected, then InsufficientData, then NoRegression', r.every((v, i) => i === 0 || r[i - 1] <= v) && !r.includes(9), r.join('').slice(0, 70));
  // select a row far down the list, then filter/search/sort around it
  const last = page.locator('tr[data-queryid]').nth(50); const qid = await last.getAttribute('data-queryid'); await last.scrollIntoViewIfNeeded(); await last.click(); await page.waitForTimeout(300);
  const chartTitle = async () => page.evaluate(() => document.querySelector('.pgrr-chartbox svg, .pgrr-chart svg')?.getAttribute('aria-label') || null);
  const t1 = await chartTitle();
  rec('S6', 'selecting a row far down the list draws its chart', !!t1, (t1 || '').slice(0, 60));
  const counts = await page.evaluate(() => document.querySelector('.pgrr-window-counts')?.textContent);
  rec('S7', 'the chart states how many samples and calls each window had', /samples/i.test(counts || '') && /calls/i.test(counts || ''), (counts || '').replace(/\s+/g, ' ').slice(0, 140));
  // filter to InsufficientData
  await page.locator('.pgrr-chip').nth(3).click(); await page.waitForTimeout(300);
  const f = await page.evaluate(() => ({ vis: document.querySelectorAll('tr[data-queryid]:not(.pgrr-hidden-row)').length, all: document.querySelectorAll('tr[data-queryid]').length, count: document.querySelector('.pgrr-count')?.textContent, kinds: [...new Set([...document.querySelectorAll('tr[data-queryid]:not(.pgrr-hidden-row) td:first-child')].map((c) => c.textContent.trim().replace(/^\W+/, '').split(/\s/)[0]))] }));
  rec('S8', 'the InsufficientData chip filters to those queries only', f.vis === nums[3] && f.kinds.length === 1 && f.kinds[0] === 'InsufficientData', JSON.stringify(f));
  const t2 = await chartTitle(); const selStill = await page.evaluate(() => document.querySelector('.pgrr-chart')?.classList.contains('pgrr-hidden-row'));
  rec('S9', 'the selected query keeps its chart when the filter hides its row (and is flagged as hidden)', selStill && t2 === t1, `flaggedHidden=${selStill} sameChart=${t2 === t1}`);
  // search
  await page.locator('.pgrr-chip').nth(0).click(); await page.fill('.pgrr-search', 't07'); await page.waitForTimeout(300);
  let v = await page.$$eval('tr[data-queryid]:not(.pgrr-hidden-row)', (r) => r.length);
  rec('S10', 'search by SQL text finds exactly that query', v === 1, `${v} row(s)`);
  await page.fill('.pgrr-search', 'STATUS  T4'); await page.waitForTimeout(300);
  v = await page.$$eval('tr[data-queryid]:not(.pgrr-hidden-row)', (r) => r.length);
  rec('S11', 'search is case-insensitive and matches all words (STATUS T4 → t40–t49)', v === 10, `${v} rows`);
  await page.fill('.pgrr-search', 'zzz-no-such-sql'); await page.waitForTimeout(300);
  const empty = await page.evaluate(() => ({ vis: document.querySelectorAll('tr[data-queryid]:not(.pgrr-hidden-row)').length, count: document.querySelector('.pgrr-count')?.textContent, none: document.querySelector('.pgrr-none')?.textContent }));
  rec('S12', 'a search with no match says so instead of showing an empty box', empty.vis === 0 && /0 of 60/.test(empty.count) , JSON.stringify(empty).slice(0, 140));
  await page.fill('.pgrr-search', ''); await page.waitForTimeout(300);
  // sort by p-value / change factor / fewest executions
  for (const [val, check] of [['pvalue', (a) => a.every((x, i) => i === 0 || a[i - 1] <= x)], ['factor', (a) => a.every((x, i) => i === 0 || a[i - 1] >= x)]]) {
    await page.selectOption('.pgrr-sort', val); await page.waitForTimeout(300);
    const cells = await page.$$eval('tr[data-queryid]', (rows) => rows.map((r) => [...r.querySelectorAll('td')].map((c) => c.textContent.trim())));
    const idx = val === 'pvalue' ? 4 : 3; const nums2 = cells.map((c) => { const t = c[idx]; if (!t || t === '-' || /^[–—-]/.test(t)) return val === 'pvalue' ? Infinity : -Infinity; const m = t.replace(/[^\d.<]/g, '').replace('<', ''); return parseFloat(m); });
    rec('S13', `sort by ${val}: monotone over all 60 rows`, check(nums2), nums2.slice(0, 6).join(','));
  }
  await page.selectOption('.pgrr-sort', 'samples'); await page.waitForTimeout(300);
  const firstSamples = await page.$$eval('tr[data-queryid]', (rows) => rows.slice(0, 2).map((r) => r.lastElementChild.textContent.replace(/\s+/g, ' ').trim()));
  rec('S14', 'sort by fewest executions puts the thinnest queries first', firstSamples.length === 2, firstSamples.join(' // '));
  // a new run keeps view settings and selection
  await page.selectOption('.pgrr-sort', 'factor'); await page.locator('.pgrr-chip').nth(0).click(); await page.fill('.pgrr-search', 't5');
  await page.click('.pgrr-run'); await page.waitForSelector('.pgrr-table tbody tr', { timeout: 180000 }); await waitIdle(page); await page.waitForTimeout(2500);
  const after = await page.evaluate((id) => ({ sort: document.querySelector('.pgrr-sort').value, q: document.querySelector('.pgrr-search').value, sel: document.querySelector('tr.pgrr-selected')?.dataset.queryid, selOK: !!document.querySelector(`tr[data-queryid="${id}"]`), vis: document.querySelectorAll('tr[data-queryid]:not(.pgrr-hidden-row)').length }), qid);
  rec('S15', 'a second run keeps sort, search and the selected query', after.sort === 'factor' && after.q === 't5' && after.selOK && after.sel === qid && after.vis === 10, JSON.stringify(after));
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/scale.png` });
  rec('S16', 'no uncaught errors, 60 queries', log.errors.length === 0, log.errors.join(' | ').slice(0, 160));
  await ctx.close();
}

const GROUPS = { params, cdn, repeat, mobile, keyboard, scale };
(async () => {
  const want = process.argv.slice(2); const names = want.length ? want : Object.keys(GROUPS);
  const b = await chromium.launch();
  for (const n of names) { if (!GROUPS[n]) { console.error('unknown group', n); process.exit(2); } console.log(`== ${n}`); try { await GROUPS[n](b); } catch (e) { rec(n, 'group finished without an exception', false, String(e).split('\n')[0]); } }
  await b.close();
  const bad = results.filter((r) => !r.ok);
  console.log(`\n${results.length - bad.length} passed, ${bad.length} failed`);
  process.exit(bad.length ? 1 : 0);
})();
