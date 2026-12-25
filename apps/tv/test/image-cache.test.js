'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const root = path.join(__dirname, '..', '..', '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const { ImageCache } = require(
  '../../webos-service/com.kanalisto.app.service/lib/image-cache.js');
const poster = require('../../webos/js/poster.js');

const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(64, 1)]);

test('0.6.23 service disk image cache persists + evicts + rejects non-image', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kanalisto-img-'));
  const store = { dir };
  const cache = new ImageCache(store, { maxBytes: PNG.length * 2 });
  assert.equal(cache.put('https://cdn.example.org/a.png', PNG, 'image/png'), true);
  assert.equal(cache.put('https://cdn.example.org/b.png', PNG, 'image/png'), true);
  assert.equal(cache.put('https://cdn.example.org/c.png', PNG, 'image/png'), true);
  assert.ok(cache.stats().items <= 2);
  assert.equal(cache.put('https://x.example.org/page',
    Buffer.from('<html>nope</html>'), 'text/html'), false);
  /* Fresh instance over same dir = app/service restart: still cached. */
  const again = new ImageCache(store);
  const hit = again.get('https://cdn.example.org/c.png');
  assert.ok(hit && hit.body.equals(PNG));
  assert.equal(hit.contentType, 'image/png');
  again.clear();
  assert.equal(again.stats().items, 0);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('0.6.23 broken img: initials fallback, no outline, persistent broken set', () => {
  const broken = { 'https://cdn.example.org/dead.png': 1 };
  const html = poster.cardHtml(
    { name: 'Dead Logo TV', logo: 'https://cdn.example.org/dead.png' },
    { brokenLogos: broken });
  assert.ok(!html.includes('<img'));
  assert.ok(html.includes('posterInitials'));
  const ok = poster.cardHtml(
    { name: 'Good TV', logo: 'https://cdn.example.org/good.png' }, {});
  assert.match(ok, /onload="this\.classList\.add\('loaded'\)/);
  assert.match(ok, /data-logo-url=/);
  const css = read('apps/webos/css/style.css');
  assert.match(css, /\.posterImg\{opacity:0;border:0;outline:0\}/);
  assert.match(css, /\.posterImg\.loaded\{opacity:1\}/);
  const app = read('apps/webos/js/app.js');
  assert.match(app, /kanalisto\.brokenLogos/);
  assert.match(app, /kanalisto\.warmedLogos/);
  assert.match(app, /markLogoBroken\(original\);logoFallback\(img\)/);
});

test('0.6.23 preload hero/trending/continue into service cache', () => {
  const app = read('apps/webos/js/app.js');
  assert.match(app, /function preloadArtwork\(channels\)/);
  assert.match(app, /preloadArtwork\(\[hero\]\.concat\(/);
  assert.match(app, /trendItems\.map/);
  assert.match(app, /migrateRecent\(\)\.map/);
  const proxy = read(
    'apps/webos-service/com.kanalisto.app.service/lib/stream-proxy.js');
  assert.match(proxy, /proxyUrlForImage/);
  assert.match(proxy, /imageCache\.has\(url\)/);
  assert.match(proxy, /serveImage/);
  assert.match(proxy, /max-age=604800, immutable/);
  const service = read('apps/webos-service/com.kanalisto.app.service/service.js');
  assert.match(service, /new StreamProxy\(\{ store: store \}\)/);
  assert.match(service, /imageCache\.stats\(\)/);
  const appinfo = JSON.parse(read('apps/webos/appinfo.json'));
  assert.equal(appinfo.version, '0.6.23');
});
