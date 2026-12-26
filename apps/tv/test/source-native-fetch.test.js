'use strict';
/* YouTube 56 sent, Videos empty (0.6.81): youtube.com/feeds sends no
   CORS headers, so browser fetch from the TV app origin is blocked
   for every feed; per-feed errors were swallowed and the healthy
   playlist masked the batch failure. Feeds must go through the
   native TV service, source errors must stay visible, and the phone
   must wait for the TV verdict instead of stopping at "sent". */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..', '..', '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

test('native service exposes bounded fetchText', () => {
  const svc = read('apps/webos-service/com.kanalisto.app.service/service.js');
  assert.match(svc, /service\.register\('fetchText'/);
  assert.match(svc, /maxBytes: 4 \* 1024 \* 1024/);
  assert.match(svc, /timeoutMs: 20000/);
  const fetcher = require(path.join(root,
    'apps/webos-service/com.kanalisto.app.service/lib/fetcher.js'));
  assert.equal(typeof fetcher.fetchText, 'function');
});

test('TV routes youtube/rss/fast GET feeds via native service', () => {
  for (const app of ['webos', 'tizen']) {
    const js = read('apps/' + app + '/js/app.js');
    const tvs = read('apps/' + app + '/js/tv-service.js');
    assert.match(tvs, /function fetchText\(url\)/, app);
    assert.match(tvs, /fetchText: fetchText/, app);
    assert.match(js, /function sourceFetch\(cfg\)/, app);
    assert.match(js, /\^\(youtube\|rss\|fast\)\$/, app);
    assert.match(js, /fetchSource\(cfg,sourceFetch\(cfg\)/, app);
    /* Samsung fallback: cross-origin access stays declared. */
  }
  assert.match(read('apps/tizen/config.xml'),
    /<access origin="\*" subdomains="true"\/>/);
});

test('source failure is not masked by healthy playlist', () => {
  const js = read('apps/webos/js/app.js');
  assert.match(js, /sourcePayload=true;return addSourceConfigs/);
  assert.match(js, /if\(sourcePayload\)\{[\s\S]*?Source failed: /);
  /* Phone waits for TV ready/error after sending sources. */
  const pwa = read('apps/pwa/index.html');
  assert.match(pwa, /TV could not load them: /);
  assert.match(pwa, /sources loaded on your TV/);
});

test('youtube feed parses through injected native-style fetch', async () => {
  const sources = require(path.join(root, 'apps/webos/js/sources.js'));
  const cfg = sources.normalizeConfig({ type: 'youtube',
    url: 'https://www.youtube.com/channel/UCfakefakefake1' });
  const xml = '<feed><entry><yt:videoId>abc123XYZ_-</yt:videoId>' +
    '<title>Fake video</title>' +
    '<media:thumbnail url="https://i.ytimg.com/vi/abc123XYZ_-/hq.jpg"/>' +
    '</entry></feed>';
  const rows = await sources.fetchSource(cfg, async () => ({
    ok: true, status: 200, text: async () => xml }));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].kind, 'video');
  assert.match(rows[0].embedUrl, /youtube\.com\/embed\/abc123XYZ_-/);
});
