'use strict';
/* Regression: TV browsers throw "Illegal invocation" when native
   window.fetch is detached from its receiver. Playlist URL sync must
   work out of the box, with no download/upload fallback. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..', '..', '..');
const PlaylistFetch = require('../../webos/js/playlist-fetch.js');

test('playlist fetch keeps native fetch receiver (no Illegal invocation)', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = function () {
    if (this !== globalThis) throw new TypeError('Illegal invocation');
    return Promise.resolve({
      ok: true, status: 200,
      text: () => Promise.resolve(
        '#EXTM3U\n#EXTINF:-1 group-title="Demo",Demo Channel\n' +
        'http://provider.example/live/demo-user/demo-pass/1.ts\n')
    });
  };
  try {
    const result = await PlaylistFetch.fetchAndParse({
      playlistUrl: 'http://provider.example/get.php?username=demo-user&password=demo-pass&type=m3u_plus'
    });
    assert.equal(result.channels.length, 1);
    assert.equal(result.channels[0].name, 'Demo Channel');
    const json = JSON.stringify(result.channels);
    assert.ok(!json.includes('demo-user') && !json.includes('demo-pass') &&
      !json.includes('provider.example'), 'stored rows must be credential-free');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('all TV fetch paths bind native fetch; phone shows no download fallback', () => {
  for (const app of ['webos', 'tizen']) {
    for (const file of ['playlist-fetch.js', 'xtream-fetch.js', 'sources.js']) {
      const src = fs.readFileSync(
        path.join(root, 'apps', app, 'js', file), 'utf8');
      assert.match(src, /global\.fetch\.bind\(global\)/,
        app + '/' + file + ' must bind native fetch');
      assert.doesNotMatch(src, /\|\| global\.fetch;/,
        app + '/' + file + ' must not detach native fetch');
    }
    const appJs = fs.readFileSync(
      path.join(root, 'apps', app, 'js', 'app.js'), 'utf8');
    assert.doesNotMatch(appJs, /var defer=window\.requestAnimationFrame\|\|/,
      app + ' must not detach requestAnimationFrame');
  }
  const pwa = fs.readFileSync(path.join(root, 'apps/pwa/index.html'), 'utf8');
  assert.doesNotMatch(pwa, /openM3uBtn|m3uGuide|Open playlist link to download/);
  assert.match(pwa, /mode: "tv-fetch", encryptedCredentials/);
  /* After pairing, phone lands on Add provider with Playlist open. */
  assert.ok(pwa.includes('data-tab="playlist"]'));
  assert.ok(pwa.indexOf('selectSource("playlist")') >
    pwa.indexOf('TV paired. Add your playlist'));
  for (const app of ['webos', 'tizen']) {
    const tv = fs.readFileSync(path.join(root, 'apps', app, 'js', 'app.js'), 'utf8');
    assert.match(tv, /Playlist tab opens automatically/);
    assert.doesNotMatch(tv, /Remote → Add playlist/);
  }
});
