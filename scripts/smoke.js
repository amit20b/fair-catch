// Smoke test run before every publish: both pages open and the main things work, on a phone and on a computer.
// If anything breaks, the publish stops and the site that is live now stays up.
// Usage: CHROME=/path/to/chrome NODE_PATH=<dir with playwright-core> node scripts/smoke.js http://localhost:8800/
let pw; try { pw = require('playwright-core'); } catch (e) { pw = require('playwright'); }
const { chromium } = pw;
const BASE = process.argv[2] || 'http://localhost:8800/';
const PHONE = { viewport: { width: 393, height: 852 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true,
  userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1' };
const DESK = { viewport: { width: 1366, height: 900 } };
const local = new URL(BASE).host;

async function run(browser) {
  const fails = [];
  for (const [dev, opts] of [['phone', PHONE], ['computer', DESK]]) {
    const ctx = await browser.newContext({ ...opts, serviceWorkers: 'block' });
    await ctx.addInitScript(() => { try { localStorage.setItem('faircatch-tour', '1'); } catch (e) {} });
    // only this site: no outside calls, so the test does not depend on other services
    await ctx.route(u => u.host !== local, r => r.abort());
    const page = await ctx.newPage();
    const errs = [];
    page.on('pageerror', e => errs.push(e.message.slice(0, 200)));
    page.on('console', m => { if (m.type() === 'error' && !/Failed to load resource|net::ERR|ERR_FAILED|Content Security Policy/.test(m.text())) errs.push('console: ' + m.text().slice(0, 200)); });
    const step = async (name, fn) => {
      const n0 = errs.length;
      try { await fn(); } catch (e) { fails.push(`${dev} · ${name}: ${e.message.split('\n')[0].slice(0, 200)}`); return; }
      await page.waitForTimeout(250);
      if (errs.length > n0) fails.push(`${dev} · ${name}: ${errs.slice(n0).join(' | ')}`);
    };
    const wide = async name => {
      if (dev !== 'phone') return;
      const w = [await page.evaluate(() => document.scrollingElement.scrollWidth), PHONE.viewport.width];
      if (w[0] > w[1] + 1) fails.push(`${dev} · ${name}: the page is wider than the screen (${w[0]} > ${w[1]})`);
    };

    // a league added by hand: one team read from a picture (on the phone run), one from pasted text, then saved
    const byHand = async (names, open, saved) => {
      await open(); await page.waitForSelector('#fci #fi-t1', { timeout: 8000 });
      if (dev === 'phone') {
        const png = await page.evaluate(ns => { const c = document.createElement('canvas'); c.width = 900; c.height = 120 + ns.length * 90; const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.fillStyle = '#111'; x.font = '40px Arial'; ns.forEach((n, i) => x.fillText(n, 80, 100 + i * 90)); return c.toDataURL('image/png').split(',')[1]; }, names.slice(0, 8));
        await page.setInputFiles('[data-fi-file="0"]', { name: 'roster.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });
        await page.waitForSelector('#fi-t0 .fi-ps', { timeout: 90000 });
        const got = await page.locator('#fi-t0 .fi-ps li').count(); if (got < 6) throw new Error(`the picture reader found ${got} of 8 names`);
      }
      for (const [i, part] of dev === 'phone' ? [[1, names.slice(8)]] : [[0, names.slice(0, 8)], [1, names.slice(8)]]) {
        await page.click(`#fi-t${i} [data-fi="paste"]`); await page.fill(`#fi-px${i}`, part.join('\n')); await page.click(`#fi-t${i} [data-fi="use"]`); await page.waitForTimeout(200);
      }
      await page.click('#fi-save', { timeout: 5000 }); await page.waitForTimeout(600);
      if (await page.locator('#fci').count()) throw new Error('the league was not saved');
      // asked again and again from here: the page's own security rules do not allow the test tool's in-page waiting
      let ok = false; for (let i = 0; i < 40 && !ok; i++) { ok = await page.evaluate(saved); if (!ok) await page.waitForTimeout(200); }
      if (!ok) throw new Error('the saved league did not show up');
    };

    // football
    await step('football opens', async () => {
      await page.goto(BASE + 'index.html', { waitUntil: 'load' });
      await page.waitForSelector('header.top .brand', { state: 'visible', timeout: 8000 });
      await page.waitForSelector('.maintabs [role=tab]', { timeout: 8000 });
    });
    await wide('football opens');
    if (dev === 'phone') await step('football example trade', async () => {
      await page.locator('[data-teex]').first().click({ timeout: 5000 });
      await page.waitForFunction(() => document.querySelectorAll('[data-rm]').length > 0, null, { timeout: 5000 });
      for (const t of ['impact', 'similar', 'explain']) { const b = page.locator(`[data-tab="${t}"]`).first(); if (await b.isVisible()) await b.click(); }
    });
    await step('football tabs', async () => {
      const tabs = page.locator('.maintabs [role=tab]');
      const n = await tabs.count();
      if (n < 3) throw new Error(`expected 3 main tabs, found ${n}`);
      for (let i = n - 1; i >= 0; i--) { await tabs.nth(i).click(); await page.waitForTimeout(300); }
    });
    await wide('football tabs');
    await step('football league added by hand', async () => {
      const names = await page.evaluate(() => JSON.parse(document.getElementById('data').textContent).players.filter(p => /^(QB|RB|WR|TE)$/.test(p.p)).slice(0, 16).map(p => p.n));
      await byHand(names, async () => { await page.locator('.maintabs [role=tab]').nth(2).click(); await page.waitForTimeout(400);
        await page.evaluate(() => { const b = document.createElement('button'); b.dataset.lgadd = '1'; document.body.appendChild(b); b.click(); b.remove(); }); await page.click('[data-cnplat="espn"]', { timeout: 5000 }); await page.click('[data-manadd]', { timeout: 5000 }); },
        () => (JSON.parse(localStorage.getItem('faircatch-connected') || '[]')[0] || {}).man && !!document.querySelector('[data-manedit]'));
    });
    await wide('football league added by hand');
    if (dev === 'phone') await step('switch to basketball', async () => {
      await page.locator('.sportnav a[href="nba.html"]').first().click({ timeout: 5000 });
      await page.waitForURL(/nba\.html/, { timeout: 8000 });
      await page.waitForSelector('header.top .brand', { state: 'visible', timeout: 8000 });
    });

    // basketball
    await step('basketball opens', async () => {
      await page.goto(BASE + 'nba.html', { waitUntil: 'load' });
      await page.waitForSelector('header.top .brand', { state: 'visible', timeout: 8000 });
      await page.waitForSelector('[data-tab="trade"]', { timeout: 8000 });
    });
    await wide('basketball opens');
    await step('basketball example trade', async () => {
      const ex = page.locator('#ex');
      if (await ex.isVisible()) await ex.click();
      else { await page.click('#pfBtn'); await page.click('[data-pf="ex"]'); }
      await page.waitForSelector('#tt [data-ttab]', { timeout: 5000 });
      for (const t of ['similar', 'explain', 'impact']) await page.click(`#tt [data-ttab="${t}"]`);
    });
    await wide('basketball example trade');
    await step('basketball tabs', async () => {
      for (const t of ['rank', 'league', 'trade']) { await page.click(`[data-tab="${t}"]`); await page.waitForTimeout(300); }
    });
    await step('basketball league added by hand', async () => {
      const names = await page.evaluate(async () => (await (await fetch('nba/values.json')).json()).players.filter(p => p.gp > 10).slice(0, 16).map(p => p.n));
      await byHand(names, async () => { await page.click('[data-tab="league"]'); await page.click('[data-cxp="espn"]', { timeout: 5000 }); await page.click('[data-man="0"]', { timeout: 5000 }); }, () => !!document.querySelector('#lgx') && !!document.querySelector('.mancard'));
    });
    await wide('basketball league added by hand');
    await ctx.close();
  }
  return fails;
}

(async () => {
  const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
  let fails = await run(browser);
  if (fails.length) { console.log('First try failed, trying once more:\n  ' + fails.join('\n  ')); fails = await run(browser); }
  await browser.close();
  if (fails.length) { console.log('Smoke test FAILED:\n  ' + fails.join('\n  ')); process.exit(1); }
  console.log('Smoke test passed: football and basketball open and work on a phone and a computer.');
})().catch(e => { console.log('Smoke test could not run: ' + e.message); process.exit(1); });
