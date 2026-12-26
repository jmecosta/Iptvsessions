'use strict';
/* Samsung Tizen parity (0.6.62): the Tizen app is the same TV app
   as LG webOS — identical shared modules/UI — plus platform.js +
   avplay.js and the on-device webapis.js. This test fails when a
   shared file is edited on one platform only. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..', '..', '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

const SHARED_JS = [
  'app.js', 'boot.js', 'catalogue-index.js', 'channel-display.js',
  'channel-list.js', 'config.js', 'country.js', 'crypto-relay.js',
  'focus-nav.js', 'grid-paging.js', 'grid-pool.js',
  'media-subtitles.js', 'player.js', 'playlist-fetch.js', 'poster.js',
  'qr.js', 'sample-data.js', 'secure-store.js', 'start-cache.js',
  'stream-url.js', 'subtitles.js', 'topics.js', 'tv-service.js',
  'trending.js', 'catalogue-snapshot.js', 'xtream-fetch.js', 'demo-art.js'
];

test('tizen shared JS identical to webos (player/subtitles/fast lists/Home/grid/account)', () => {
  for (const f of SHARED_JS) {
    assert.equal(read('apps/tizen/js/' + f), read('apps/webos/js/' + f),
      f + ' diverged between webos and tizen');
  }
  assert.equal(read('apps/tizen/css/style.css'),
    read('apps/webos/css/style.css'), 'style.css diverged');
});

test('tizen version matches webos 0.6.62 everywhere', () => {
  const appinfo = JSON.parse(read('apps/webos/appinfo.json'));
  assert.equal(appinfo.version, '0.6.62');
  assert.match(read('apps/tizen/config.xml'), /version="0\.6\.62"/);
  assert.match(read('apps/tizen/js/app.js'), /APP_VERSION='0\.6\.62'/);
  assert.match(read('apps/tizen/index.html'), /v0\.6\.62/);
});

test('tizen index loads webapis + platform + avplay before app, shared modules present', () => {
  const html = read('apps/tizen/index.html');
  const order = ['$WEBAPIS/webapis/webapis.js', 'js/platform.js',
    'js/avplay.js', 'js/secure-store.js', 'js/player.js',
    'js/subtitles.js', 'js/grid-pool.js', 'js/catalogue-index.js',
    'js/start-cache.js', 'js/xtream-fetch.js', 'js/trending.js',
    'js/catalogue-snapshot.js', 'js/app.js'];
  let last = -1;
  for (const src of order) {
    const i = html.indexOf(src);
    assert.ok(i > last, src + ' missing or out of order in tizen index');
    last = i;
  }
  const webos = read('apps/webos/index.html');
  assert.ok(webos.includes('js/secure-store.js'));
  assert.ok(webos.includes('js/xtream-fetch.js'));
  assert.ok(!webos.includes('avplay.js'), 'AVPlay must not load on LG');
});

test('tizen config: privileges + landscape + hwkey', () => {
  const cfg = read('apps/tizen/config.xml');
  assert.match(cfg, /privilege\/internet/);
  assert.match(cfg, /privilege\/tv\.inputdevice/);
  assert.match(cfg, /hwkey-event="enable"/);
  assert.match(cfg, /KanalistoApp\.Kanalisto/);
});

test('shared app: Samsung back key, platform pairing identity, AVPlay candidate, browser Xtream fallback', () => {
  const app = read('apps/tizen/js/app.js');
  assert.match(app, /10009/, 'Samsung Back keyCode');
  assert.match(app, /KanalistoPlatform/, 'platform identity hook');
  assert.match(app, /engine:'avplay'/, 'AVPlay candidate in chain');
  assert.match(app, /browserXtreamLoad/, 'no-service Xtream fallback');
  assert.match(app, /mergeAvPlayTracks/, 'AVPlay subtitle tracks');
  const player = read('apps/tizen/js/player.js');
  assert.match(player, /plainSourceTypes/, 'plain MIME types on Samsung');
});
