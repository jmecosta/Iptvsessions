'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..', '..', '..');
const S = require(path.join(root, 'apps/webos/js/stream-url.js'));
const Poster = require(path.join(root, 'apps/webos/js/poster.js'));

test('live Xtream candidates: HLS first, then TS, then no extension', () => {
  const urls = S.candidates('http://provider.example/live/u/p/101.ts')
    .map((c) => c.url);
  assert.deepEqual(urls, [
    'http://provider.example/live/u/p/101.m3u8',
    'http://provider.example/live/u/p/101.ts',
    'http://provider.example/live/u/p/101',
  ]);
  // Already-HLS and extension-less live URLs get the same ordering.
  assert.equal(S.candidates('http://h/live/u/p/1.m3u8')[0].url, 'http://h/live/u/p/1.m3u8');
  assert.equal(S.candidates('http://h/live/u/p/1')[0].url, 'http://h/live/u/p/1.m3u8');
  assert.equal(S.candidates('http://h/live/u/p/1.ts?x=1')[0].url, 'http://h/live/u/p/1.m3u8?x=1');
});

test('candidate MIME types for <source> elements', () => {
  const [hls, ts] = S.candidates('http://h/live/u/p/1.ts');
  assert.equal(hls.type, 'application/vnd.apple.mpegurl');
  assert.equal(ts.type, 'video/mp2t');
  assert.equal(hls.label, 'HLS');
});

test('VOD/series containers untouched', () => {
  assert.deepEqual(S.candidates('http://h/movie/u/p/303.mkv').map((c) => c.url),
    ['http://h/movie/u/p/303.mkv']);
  assert.deepEqual(S.candidates('http://h/series/u/p/404.mp4').map((c) => c.url),
    ['http://h/series/u/p/404.mp4']);
  assert.deepEqual(S.candidates(''), []);
});

test('stream-url + poster modules verbatim across TV/PWA; players use fallback', () => {
  for (const mod of ['stream-url.js', 'poster.js']) {
    const webos = fs.readFileSync(path.join(root, 'apps/webos/js', mod), 'utf8');
    assert.equal(fs.readFileSync(path.join(root, 'apps/tizen/js', mod), 'utf8'), webos, mod);
    if (mod === 'poster.js') {
      assert.equal(fs.readFileSync(path.join(root, 'apps/pwa/js', mod), 'utf8'), webos, mod);
    }
  }
  for (const app of ['apps/webos/js/app.js', 'apps/tizen/js/app.js']) {
    const src = fs.readFileSync(path.join(root, app), 'utf8');
    assert.ok(src.includes('KanalistoStreamUrl.candidates'), app);
    assert.ok(src.includes("createElement('source')"), app);
  }
});

test('poster initials hidden completely when a logo exists, fallback on error', () => {
  const withLogo = Poster.artHtml(
    { name: 'CANAL 11', group: 'PT', logo: 'https://cdn.example/c11.png' }, {});
  assert.ok(withLogo.includes('posterArt hasLogo'));
  assert.ok(withLogo.includes('posterInitials" style="display:none"'));
  assert.ok(withLogo.includes("classList.remove('hasLogo')")); // error -> fallback
  const noLogo = Poster.artHtml({ name: 'YLE TV1', group: 'FI' }, {});
  assert.ok(!noLogo.includes('hasLogo'));
  assert.ok(noLogo.includes('posterInitials">YT<'));
  for (const css of ['apps/webos/css/style.css', 'apps/tizen/css/style.css', 'apps/pwa/index.html']) {
    assert.ok(fs.readFileSync(path.join(root, css), 'utf8')
      .includes('.posterArt.hasLogo .posterInitials{display:none!important}'), css);
  }
});

test('TV Settings + phone account show account/device/catalogue/storage, no credentials', () => {
  const tvHtml = fs.readFileSync(path.join(root, 'apps/webos/index.html'), 'utf8');
  const tvApp = fs.readFileSync(path.join(root, 'apps/webos/js/app.js'), 'utf8');
  assert.ok(tvHtml.includes('id="accountInfo"'));
  assert.ok(tvApp.includes("'/devices/'+deviceId+'/info'"));
  assert.ok(tvApp.includes('Server storage:'));
  assert.ok(tvApp.includes('TV service:'));
  const pwa = fs.readFileSync(path.join(root, 'apps/pwa/index.html'), 'utf8');
  assert.ok(pwa.includes('id="accountInfo"'));
  assert.ok(pwa.includes('refreshAccountInfo'));
  assert.ok(pwa.includes('Server storage:'));
});
