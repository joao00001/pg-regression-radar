// Browser test of the Overview board against a running `pg-regression-radar dashboard --fixture ...`.
// Not part of `go test` (the repo has no Node dependency): run it by hand.
//   NODE_PATH=$(npm root -g) DASHBOARD_URL=http://127.0.0.1:8765/ node internal/dashboard/uitest/overview.playwright.cjs
// SHOTS=/some/dir also writes screenshots (dark and light, zoomed, and a phone). Exit status is 1 on any failure.
const { chromium } = require('playwright');
const url = (process.env.DASHBOARD_URL || 'http://127.0.0.1:8765/').replace(/\/$/, '') + '/';
const shots = process.env.SHOTS || '';
const results = [];
const rec = (id, name, ok, note = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${id}  ${name}${note ? '  -- ' + note : ''}`); };

async function open(b, { scheme = 'dark', viewport = { width: 1440, height: 1100 } } = {}) {
  const ctx = await b.newContext({ viewport, colorScheme: scheme, reducedMotion: 'reduce', deviceScaleFactor: 1, hasTouch: viewport.width < 600, isMobile: viewport.width < 600 });
  const p = await ctx.newPage();
  const errs = [];
  p.on('pageerror', (e) => errs.push(String(e)));
  // A 404 for the series of a query the radar kept none for is expected, and shows in the console; anything else is not.
  p.on('console', (m) => { if (m.type() === 'error' && !/status of 404/.test(m.text())) errs.push(m.text()); });
  await p.goto(url + '#/overview');
  await p.waitForSelector('.p-tl svg.tp');
  const clear = p.locator('text=Clear all');
  if (await clear.count()) await clear.first().click().catch(() => {}); // the alerts sit on top of the right edge
  await p.waitForTimeout(500);
  return { ctx, p, errs };
}
const chips = (p) => p.locator('.tp-zoom').count();

(async () => {
  const b = await chromium.launch();
  {
    const { ctx, p, errs } = await open(b);
    const tabs = await p.$$eval('.board-tabs .tab', (a) => a.map((e) => e.textContent));
    rec('V1', 'the Overview board is a tab, after Now', tabs.includes('Overview') && tabs.indexOf('Overview') === tabs.indexOf('Now') + 1, tabs.join(','));
    const ids = await p.$$eval('.p-tl [data-deploy]', (els) => els.map((e) => e.dataset.deploy));
    rec('V2', 'the timeline draws one marker per deploy', ids.length > 0 && new Set(ids).size === ids.length, `${ids.length} deploys`);
    const bars = await p.$$eval('.p-impact [data-deploy]', (els) => els.length);
    rec('V3', 'the impact chart draws a bar per judged deploy', bars > 0 && bars <= ids.length, `${bars} of ${ids.length}`);
    rec('V4', 'the three time axes line up (same left edge)', await p.evaluate(() => { const x = [...document.querySelectorAll('svg.tp .overlay')].map((o) => Math.round(o.getBoundingClientRect().left)); return x.length === 3 && new Set(x).size === 1; }));

    await p.hover('.p-tl [data-deploy]'); await p.waitForTimeout(150);
    const tip = await p.evaluate(() => { const t = document.querySelector('.p-tl .tp-tip'); return t && !t.hidden ? t.innerText : ''; });
    rec('V5', 'hovering a deploy says what it is, its state and when', /\S/.test(tip) && /\d\d:\d\d/.test(tip), tip.replace(/\n/g, ' | ').slice(0, 90));

    const box = await p.locator('.p-tl svg.tp .overlay').boundingBox();
    await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2); await p.waitForTimeout(150);
    rec('V6', 'one cursor shows in every time panel, at the same moment', await p.evaluate(() => { const c = [...document.querySelectorAll('svg.tp .cursor')]; return c.length === 3 && c.every((e) => e.style.display !== 'none') && new Set([...document.querySelectorAll('svg.tp .cursor-time')].map((t) => t.textContent)).size === 1; }));
    await p.mouse.move(4, 4); await p.waitForTimeout(150);
    rec('V7', 'the cursor goes when the pointer leaves', await p.evaluate(() => [...document.querySelectorAll('svg.tp .cursor')].every((e) => e.style.display === 'none')));

    // zoom by dragging
    const y = box.y + 6;
    await p.mouse.move(box.x + box.width * 0.9, y); await p.mouse.down(); await p.mouse.move(box.x + box.width - 2, y, { steps: 6 }); await p.mouse.up(); await p.waitForTimeout(500);
    rec('V8', 'dragging across the axis zooms every panel', (await chips(p)) === 3);
    rec('V9', 'and does not open the panel in the focus view', (await p.$('#focus:not([hidden])')) === null);
    if (shots) await p.screenshot({ path: `${shots}/overview-zoomed-dark.png` });
    await p.click('.p-impact .tp-reset'); await p.waitForTimeout(300);
    rec('V10', 'the chip of any panel brings the whole range back', (await chips(p)) === 0);
    await p.locator('.p-tl .tp-btn[aria-label="Zoom in"]').click(); await p.waitForTimeout(250);
    const zoomed = await chips(p);
    await p.locator('.p-tl svg.tp .overlay').dblclick({ position: { x: 60, y: 14 } }); await p.waitForTimeout(300);
    rec('V11', 'the + button zooms and a double click on the axis undoes it', zoomed === 3 && (await chips(p)) === 0);
    await p.locator('.p-tl .tp-btn[aria-label="Zoom in"]').click(); await p.waitForTimeout(200);
    await p.locator('.p-tl .tp-btn[aria-label="Zoom out"]').click(); await p.waitForTimeout(200);
    rec('V12', 'zooming back out to the whole range clears the zoom', (await chips(p)) === 0);

    // picking
    const last = p.locator('.p-tl [data-deploy]').last(); const lastId = await last.getAttribute('data-deploy');
    await last.click(); await p.waitForTimeout(300);
    rec('V13', 'a click on a deploy picks it', (await p.evaluate(() => document.querySelector('.p-tl .marker.sel')?.dataset.deploy)) === lastId);
    await p.locator('.p-tl [data-deploy]').first().focus(); await p.keyboard.press('ArrowRight');
    const f = await p.evaluate(() => document.activeElement?.dataset?.deploy);
    rec('V14', 'ArrowRight moves to the next deploy and Enter picks it', f === ids[1], f);
    if (f) { await p.keyboard.press('Enter'); await p.waitForTimeout(300); }
    rec('V15', 'Enter picked the focused deploy', (await p.evaluate(() => document.querySelector('.p-tl .marker.sel')?.dataset.deploy)) === f);

    // query history
    const opts = await p.locator('.tp-select option').count();
    if (opts > 1) { await p.selectOption('.tp-select', { index: 1 }); await p.waitForTimeout(500); }
    rec('V16', 'the query history lists queries and keeps the one chosen', opts >= 1 && (opts < 2 || (await p.evaluate(() => document.querySelector('.tp-select').selectedIndex)) === 1), `${opts} queries`);
    rec('V17', 'no uncaught errors, no console errors', errs.length === 0, errs.join(' | ').slice(0, 160));
    await ctx.close();
  }
  {
    const { ctx, p, errs } = await open(b, { scheme: 'light' });
    if (shots) await p.screenshot({ path: `${shots}/overview-light.png` });
    rec('V18', 'light theme draws the same panels', (await p.locator('.p-tl [data-deploy]').count()) > 0 && (await p.locator('.p-impact svg.tp').count()) === 1);
    rec('V19', 'no errors in the light theme', errs.length === 0, errs.join(' | ').slice(0, 120));
    await ctx.close();
  }
  {
    const { ctx, p, errs } = await open(b, { viewport: { width: 390, height: 844 } });
    rec('V20', 'a phone: no sideways scroll', await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    rec('V21', 'a phone: the panels stack top to bottom and the axes fit', await p.evaluate(() => { const t = [...document.querySelectorAll('.panel')].map((e) => e.getBoundingClientRect().top); return t.every((v, i) => i === 0 || v >= t[i - 1]) && [...document.querySelectorAll('svg.tp')].every((s) => s.getBoundingClientRect().right <= innerWidth); }));
    rec('V22', 'a phone: the zoom buttons are finger-sized', await p.evaluate(() => [...document.querySelectorAll('.tp-btn')].every((e) => e.getBoundingClientRect().height >= 32)), 'at least 32px');
    if (shots) await p.screenshot({ path: `${shots}/overview-phone.png`, fullPage: true });
    rec('V23', 'no errors on a phone', errs.length === 0, errs.join(' | ').slice(0, 120));
    await ctx.close();
  }
  await b.close();
  const bad = results.filter((x) => !x).length;
  console.log(`\n${results.length - bad} passed, ${bad} failed`);
  process.exit(bad ? 1 : 0);
})();
