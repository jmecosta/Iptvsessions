'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..', '..', '..');
const Boot = require(path.join(root, 'apps/webos/js/boot.js'));

function fakeTimers() {
  const pending = [];
  return {
    pending,
    setTimeout(fn, ms) { pending.push({ fn, ms }); return pending.length; },
    clearTimeout() {},
    fire() { pending.splice(0).forEach((t) => t.fn()); }
  };
}

test('0.6.13 boot withTimeout rejects hung stage, passes fast stage', async () => {
  const timers = fakeTimers();
  const hung = Boot.withTimeout(new Promise(() => {}), 4000, 'Ping', timers);
  assert.equal(timers.pending[0].ms, 4000);
  timers.fire();
  await assert.rejects(hung, (e) => e.code === 'boot_timeout' && /Ping/.test(e.message));
  assert.equal(await Boot.withTimeout(Promise.resolve(42), 4000, 'Ping', fakeTimers()), 42);
  await assert.rejects(
    Boot.withTimeout(Promise.reject(new Error('nope')), 4000, 'Ping', fakeTimers()),
    /nope/);
});

test('0.6.13 boot percent maps pages into progress band', () => {
  assert.equal(Boot.percent(0, 37000, 25, 95), 25);
  assert.equal(Boot.percent(18500, 37000, 25, 95), 60);
  assert.equal(Boot.percent(37000, 37000, 25, 95), 95);
  assert.equal(Boot.percent(5, 0, 25, 95), 25);
  assert.ok(Boot.TIMEOUTS.deadlineMs <= 30000);
  assert.ok(Boot.TIMEOUTS.servicePageMs < 30000);
});

test('0.6.13 splash full-screen staged, deadline, retry/home fallback', () => {
  const html = fs.readFileSync(path.join(root, 'apps/webos/index.html'), 'utf8');
  const js = fs.readFileSync(path.join(root, 'apps/webos/js/app.js'), 'utf8');
  const css = fs.readFileSync(path.join(root, 'apps/webos/css/style.css'), 'utf8');
  assert.match(html, /<body class="booting">/);
  assert.match(html, /id="bootSplash" class="bootSplash"/);
  assert.match(html, /id="bootStage"/);
  assert.match(html, /id="bootProgress"/);
  assert.match(html, /id="bootRetryBtn"/);
  assert.match(html, /id="bootHomeBtn"/);
  assert.ok(html.indexOf('js/boot.js') < html.indexOf('js/app.js'));
  assert.ok(!html.includes('view-loading'));
  assert.match(css, /body\.booting \.sideNav,body\.booting header,body\.booting main\{visibility:hidden\}/);
  assert.match(css, /\.bootSplash\{position:fixed;inset:0;z-index:60/);
  // Staged progress + hard deadline + generation guard + partial rows.
  assert.match(js, /Restoring catalogue from this TV/);
  assert.match(js, /Loading channels… '\+n\+' \/ '\+total/);
  assert.doesNotMatch(js, /Loading catalogue from server/);
  assert.doesNotMatch(js, /\/catalogue[?'\"]/, 'no backend catalogue endpoint');
  assert.match(js, /TIMEOUTS\.deadlineMs/);
  assert.match(js, /bootFail\(gen,'Loading took too long\.'\)/);
  assert.match(js, /bootPartialRows\.length>250/);
  assert.match(js, /\$\('bootRetryBtn'\)\.onclick=function\(\)\{bootRestore\(\);\}/);
  assert.match(js, /\$\('bootHomeBtn'\)\.onclick/);
  assert.match(js, /finishBoot\(\);bootPairing\(\)/);
  assert.match(js, /finishBoot\(\);bootHomeUnavailable\(\)/);
  // Boot is local-only: secure-store/service rows or Pair, never a
  // backend catalogue fetch.
  assert.match(js, /function localOrPair\(\)\{/);
  assert.doesNotMatch(js, /backendOrPair|fetchCataloguePages/);
  assert.equal(Boot.TIMEOUTS.backendPageMs, undefined);
  const appinfo = JSON.parse(fs.readFileSync(
    path.join(root, 'apps/webos/appinfo.json'), 'utf8'));
  assert.equal(appinfo.version, '0.6.88');
});

test('0.6.13 paging ends on short/empty page, actual total (35000/40000)', () => {
  // Full pages continue.
  assert.deepEqual(Boot.paging(30000, 5000, 5000, 40000, 35000),
    { done: false, nextOffset: 35000, total: 40000 });
  // Short final page: catalogue really ends at 36913 despite reported
  // 40000 — done, actual total shown, no empty-page loop.
  assert.deepEqual(Boot.paging(35000, 1913, 5000, 40000, 36913),
    { done: true, nextOffset: 36913, total: 36913 });
  // Empty page and non-advancing offset always terminate.
  assert.equal(Boot.paging(35000, 0, 5000, 40000, 35000).done, true);
  assert.equal(Boot.paging(35000, 0, 5000, 40000, 35000).total, 35000);
  assert.equal(Boot.paging(35000, 5000, 5000, 40000, 35000).done, true);
  // Exact total and missing total.
  assert.deepEqual(Boot.paging(35000, 5000, 5000, 40000, 40000),
    { done: true, nextOffset: 40000, total: 40000 });
  assert.equal(Boot.paging(0, 2000, 2000, undefined, 2000).done, false);
  assert.equal(Boot.paging(0, 37, 2000, undefined, 37).total, 37);
  // Simulated stuck loop now terminates.
  let offset = 0, rows = 0, pages = 0;
  while (pages++ < 100) {
    const batch = Math.max(0, Math.min(5000, 36913 - offset));
    rows += batch;
    const pg = Boot.paging(offset, batch, 5000, 40000, rows);
    if (pg.done) break;
    offset = pg.nextOffset;
  }
  assert.equal(rows, 36913);
  assert.ok(pages < 10);
  // Wiring: all page loops + deadline watchdog + partial Home.
  const js = fs.readFileSync(path.join(root, 'apps/webos/js/app.js'), 'utf8');
  assert.match(js, /KanalistoBoot\.paging\(offset,batch\.length,limit,page\.total/);
  assert.match(js, /KanalistoBoot\.paging\(offset,keys\.length,page\.limit/);
  assert.match(js, /bootWatchdog=window\.setInterval/);
  assert.match(js, /bootPartialRows\.length>250\?bootPartialRows/);
  assert.ok(Boot.TIMEOUTS.deadlineMs <= 20000);
});

test('0.6.13 first page opens Home, rest merges behind', () => {
  assert.equal(Boot.TIMEOUTS.firstPageRows, 5000);
  assert.equal(Boot.shouldOpenHome(4999, 40000), true); /* usable partial opens Home */
  assert.equal(Boot.shouldOpenHome(251, 40000), true);
  assert.equal(Boot.shouldOpenHome(250, 40000), false);
  assert.equal(Boot.shouldOpenHome(5000, 40000), true);
  assert.equal(Boot.shouldOpenHome(35000, 40000), true);
  assert.equal(Boot.shouldOpenHome(320, 320), true);
  assert.equal(Boot.shouldOpenHome(0, 0), false);
  const js = fs.readFileSync(path.join(root, 'apps/webos/js/app.js'), 'utf8');
  // Local service boot opens on first page, then merges behind.
  assert.ok((js.match(/openFirstPage\(rows,total\)/g) || []).length >= 1);
  assert.match(js, /mergedBehind\(rows\)/);
  assert.match(js, /function mergeCatalogueBehind\(rows\)/);
  assert.match(js, /if\(opened\)\{mergedBehind\(rows\);return;\}/);
  // Pages yield so paint/deadline timers run; splash removal paints
  // before catalogue work.
  assert.match(js, /function yieldPage\(next\)/);
  assert.equal((js.match(/yieldPage\(function\(\)\{/g) || []).length, 2);
  // No huge main-thread stringify on boot/logos.
  assert.match(js, /list\.length<=2000/);
  assert.doesNotMatch(js, /var json=JSON\.stringify\(list\)/);
  assert.match(js, /Object\.keys\(localLogos\)\.length<=3000/);
});

test('0.6.13 configured TV never boot error splash (missing helpers)', () => {
  const js = fs.readFileSync(path.join(root, 'apps/webos/js/app.js'), 'utf8');
  const css = fs.readFileSync(path.join(root, 'apps/webos/css/style.css'), 'utf8');
  // Root cause: called but never defined -> ReferenceError -> deadline error.
  assert.match(js, /function hasLocalConfig\(\)\{/);
  assert.match(js, /function bootHomeUnavailable\(reason\)\{/);
  assert.match(js, /if\(hasLocalConfig\(\)\)\{finishBoot\(\);\s+window\.setTimeout\(function\(\)\{bootHomeUnavailable\(reason\);\}/);
  assert.match(js, /kanalisto\.lastBootReason/);
  assert.match(js, /Last boot: /);
  // Error text contained on TV (overscan-safe width + wrap).
  assert.match(css, /\.bootError\{[^}]*max-width:86vw[^}]*box-sizing:border-box\}/);
  assert.match(css, /\.bootError p\{[^}]*overflow-wrap:break-word\}/);
  // Service local catalogue first: ping retry while 57k index restores,
  // sync opens on first service page, demo Home refreshes behind.
  assert.match(js, /function pingRetry\(attempt\)/);
  assert.match(js, /openedSync/);
  assert.match(js, /refreshCatalogueBehind\(\);\}\nfunction bootPairing/);
});
