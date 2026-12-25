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

test('0.6.10 boot withTimeout rejects hung stage, passes fast stage', async () => {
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

test('0.6.10 boot percent maps pages into progress band', () => {
  assert.equal(Boot.percent(0, 37000, 25, 95), 25);
  assert.equal(Boot.percent(18500, 37000, 25, 95), 60);
  assert.equal(Boot.percent(37000, 37000, 25, 95), 95);
  assert.equal(Boot.percent(5, 0, 25, 95), 25);
  assert.ok(Boot.TIMEOUTS.deadlineMs <= 30000);
  assert.ok(Boot.TIMEOUTS.servicePageMs < 30000);
});

test('0.6.10 splash full-screen staged, deadline, retry/home fallback', () => {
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
  assert.match(js, /Loading catalogue from server/);
  assert.match(js, /TIMEOUTS\.deadlineMs/);
  assert.match(js, /bootFail\(gen,'Loading took too long\.'\)/);
  assert.match(js, /bootPartialRows\.length>250/);
  assert.match(js, /\$\('bootRetryBtn'\)\.onclick=function\(\)\{bootRestore\(\);\}/);
  assert.match(js, /\$\('bootHomeBtn'\)\.onclick/);
  assert.match(js, /finishBoot\(\);bootPairing\(\)/);
  assert.match(js, /finishBoot\(\);bootHomeUnavailable\(\)/);
  // Boot backend restore: single time-boxed attempt, no apiRetry minute.
  assert.match(js, /opts\.boot\?KanalistoBoot\.withTimeout\(api\(path\)/);
  const appinfo = JSON.parse(fs.readFileSync(
    path.join(root, 'apps/webos/appinfo.json'), 'utf8'));
  assert.equal(appinfo.version, '0.6.10');
});

test('0.6.10 paging ends on short/empty page, actual total (35000/40000)', () => {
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
  assert.match(js, /KanalistoBoot\.paging\(offset,batch\.length,5000/);
  assert.match(js, /KanalistoBoot\.paging\(offset,batch\.length,2000/);
  assert.match(js, /KanalistoBoot\.paging\(offset,keys\.length,500/);
  assert.match(js, /bootWatchdog=setInterval/);
  assert.match(js, /bootPartialRows\.length>250\?bootPartialRows/);
  assert.ok(Boot.TIMEOUTS.deadlineMs <= 20000);
});
