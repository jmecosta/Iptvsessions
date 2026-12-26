'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..', '..', '..');
const Poster = require(path.join(root, 'apps/webos/js/poster.js'));
const StartCache = require(path.join(root, 'apps/webos/js/start-cache.js'));
const { StreamProxy } = require(path.join(root,
  'apps/webos-service/com.kanalisto.app.service/lib/stream-proxy.js'));
const { PlaylistJob } = require(path.join(root,
  'apps/webos-service/com.kanalisto.app.service/lib/job.js'));

const CH = { name: 'Channel One', displayName: 'Channel One',
  group: 'GENERAL', kind: 'live',
  logo: 'https://logos.invalid/one.png',
  streamUrlTemplate: '/live/{username}/{password}/1.m3u8' };

test('cached logo paints immediately, no initials flash', () => {
  const proxy = 'http://127.0.0.1:9/img/abc?u=x';
  const html = Poster.artHtml(CH,
    { logoProxyUrls: { [CH.logo]: proxy } });
  assert.match(html, /posterImg loaded/);
  assert.match(html, /posterInitials" style="display:none"/);
  assert.ok(html.includes('src="' + proxy + '"'));
  const warmed = Poster.artHtml(CH, { warmedLogos: { [CH.logo]: 1 } });
  assert.match(warmed, /posterImg loaded/);
  assert.match(warmed, /display:none/);
  const cold = Poster.artHtml(CH, {});
  assert.doesNotMatch(cold, /posterImg loaded/);
  assert.doesNotMatch(cold, /posterInitials" style/);
});

test('poster copies verbatim webOS/Tizen/PWA', () => {
  const a = fs.readFileSync(path.join(root, 'apps/webos/js/poster.js'));
  assert.ok(a.equals(fs.readFileSync(
    path.join(root, 'apps/tizen/js/poster.js'))));
  assert.ok(a.equals(fs.readFileSync(
    path.join(root, 'apps/pwa/js/poster.js'))));
});

test('start-cache quota shrink keeps retained rows logos', () => {
  const rows = [], logos = {};
  for (let i = 0; i < 365; i++) {
    rows.push({ name: 'Channel ' + i, group: 'GENERAL', country: 'PT',
      kind: 'live', streamUrlTemplate: '/live/{username}/{password}/' + i });
    logos['channel ' + i + '|general'] =
      'https://logos.invalid/' + i + '.png';
  }
  const snap = { version: StartCache.VERSION, savedAt: 'x', country: 'PT',
    prefs: null, prefsUpdatedAt: '', rows, logos };
  let stored = null;
  const storage = { setItem(k, v) {
      if (v.length > 60000) throw new Error('quota');
      stored = v; },
    getItem() { return stored; }, removeItem() {} };
  assert.equal(StartCache.save(storage, snap), true);
  const loaded = StartCache.load(storage);
  assert.ok(loaded.rows.length <= 300);
  assert.ok(Object.keys(loaded.logos).length >= loaded.rows.length,
    'logos retained for shrunk snapshot, not dropped');
});

test('prepareImages batch returns disk-cached proxy URLs only', async () => {
  const os = require('node:os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kanalisto-img-'));
  const proxy = new StreamProxy({ store: { dir } });
  const url = 'https://logos.invalid/one.png';
  proxy.imageCache.put(url,
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]),
    'image/png');
  const out = await proxy.prepareImages(
    [url, 'https://logos.invalid/missing.png', 'not-a-url']);
  assert.equal(out.cachedCount, 1);
  assert.match(out.proxyUrls[url], /^http:\/\/127\.0\.0\.1:\d+\/img\//);
  assert.equal(out.proxyUrls['https://logos.invalid/missing.png'],
    undefined);
  if (proxy.server) await new Promise((r) => proxy.server.close(r));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('localLogosFor returns relevant keys only', () => {
  const job = new PlaylistJob({});
  job.localLogos = { 'a|g': 'https://logos.invalid/a.png',
    'b|g': 'https://logos.invalid/b.png' };
  const out = job.localLogosFor(['a|g', 'nope|g']);
  assert.deepEqual(Object.keys(out.entries), ['a|g']);
  assert.equal(out.total, 2);
});

test('wiring: batch proxy, relevant logos, per-page merge, 0.6.31', () => {
  const app = fs.readFileSync(
    path.join(root, 'apps/webos/js/app.js'), 'utf8');
  const client = fs.readFileSync(
    path.join(root, 'apps/webos/js/tv-service.js'), 'utf8');
  const service = fs.readFileSync(path.join(root,
    'apps/webos-service/com.kanalisto.app.service/service.js'), 'utf8');
  assert.match(app, /prepareImages\(fresh\)/);
  assert.match(app, /relevantLogoKeys\(\)/);
  assert.match(app, /getLocalLogosKeys\(keys\)/);
  assert.match(app, /if\(onPage&&keys\.length\)onPage\(page\.entries\)/);
  assert.match(app, /warmedLogos:warmedLogos/);
  assert.match(client, /prepareImages: prepareImages/);
  assert.match(service, /register\('prepareImages'/);
  assert.match(service, /localLogosFor\(p\.keys\)/);
  assert.match(app, /APP_VERSION='0\.6\.84'/);
});
