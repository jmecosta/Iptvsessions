'use strict';
/* Unified UX (0.6.64): all sources categorized Live/Movies/
   Series/Videos, mixed in one Home/search, source badge only.
   No per-source rails/sections; no yellow demo banner (DEMO
   badge on demo artwork is enough). Fake data only. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..', '..', '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
global.KanalistoTopics = require('../../webos/js/topics.js');
global.KanalistoDemoArt = require('../../webos/js/demo-art.js');
const topics = global.KanalistoTopics;
const poster = require('../../webos/js/poster.js');
const sources = require('../../webos/js/sources.js');
const sample = require('../../webos/js/sample-data.js');
const snapshot = require('../../webos/js/catalogue-snapshot.js');

test('every source maps into Live/Movies/Series/Videos', () => {
  const yt = sources.parseYoutubeFeed(sources.normalizeConfig(
    { type: 'youtube', url: 'UCabcdefghijkl', name: 'YT' }),
    '<feed><entry><yt:videoId>x1</yt:videoId><title>Clip</title></entry></feed>');
  assert.equal(yt[0].kind, 'video');
  assert.equal(topics.categoryOf(yt[0]), 'videos');
  const rss = sources.parseRss(sources.normalizeConfig(
    { type: 'rss', url: 'https://example.org/f.xml', name: 'Pod' }),
    '<rss><item><title>Ep</title><enclosure url="https://example.org/e.mp4"/></item></rss>');
  assert.equal(rss[0].kind, 'video');
  const dlna = sources.parseDlna(sources.normalizeConfig(
    { type: 'dlna', url: 'http://nas:8200/ctl', name: 'NAS' }),
    '<item><dc:title>Clip</dc:title><upnp:class>object.item.videoItem</upnp:class>' +
    '<res>http://nas:8200/v.mp4</res></item>');
  assert.equal(dlna[0].kind, 'video');
  const plex = sources.plexRows(sources.normalizeConfig(
    { type: 'plex', url: 'http://nas:32400', token: 'T', name: 'Plex' }),
    [{ title: 'Film', type: 'movie', ratingKey: '1',
       Media: [{ Part: [{ key: '/p/1.mkv' }] }] },
     { title: 'Ep', type: 'episode', grandparentTitle: 'Show', ratingKey: '2',
       Media: [{ Part: [{ key: '/p/2.mkv' }] }] }]);
  assert.deepEqual(plex.map((r) => r.kind), ['movie', 'series']);
  const jf = sources.jellyfinRows(sources.normalizeConfig(
    { type: 'jellyfin', url: 'http://nas:8096', token: 'T', name: 'JF' }),
    [{ Id: '1', Name: 'Home clip', Type: 'Video' }]);
  assert.equal(jf[0].kind, 'video');
  // Group is genre/category, never the source name.
  for (const r of [...yt, ...rss, ...dlna, ...plex, ...jf])
    assert.ok(!/^(YT|Pod|NAS|Plex|JF)$/.test(r.group), r.group);
});

test('source badge only: card shows provenance, playlist none', () => {
  const ytCard = poster.cardHtml(
    { name: 'Clip', kind: 'video', sourceType: 'youtube', group: 'Videos' },
    { meta: 'Videos' });
  assert.match(ytCard, /sourceBadge sb-youtube/);
  assert.match(ytCard, /sourceBadgeIcon/);
  assert.match(ytCard, />YouTube<\/b>/);
  assert.equal(topics.sourceType({variants:[{sourceType:'plex'}]}), 'plex');
  const plCard = poster.cardHtml(
    { name: 'Channel One', kind: 'live', group: 'Sports' }, { meta: 'Sports' });
  assert.doesNotMatch(plCard, /sourceBadge/);
  assert.equal(topics.sourceLabel({ sourceType: 'dlna' }), 'DLNA / NAS');
});

test('demo catalogue mixed across all four categories', () => {
  const cats = {};
  sample.forEach((c) => { cats[topics.categoryOf(c)] =
    (cats[topics.categoryOf(c)] || 0) + 1; });
  assert.deepEqual(Object.keys(cats).sort(),
    ['live', 'movies', 'series', 'videos']);
  const videoSources = new Set(sample
    .filter((c) => c.kind === 'video').map((c) => c.sourceType));
  assert.deepEqual([...videoSources].sort(), ['dlna', 'rss', 'youtube']);
  const liveSources = new Set(sample
    .filter((c) => c.kind === 'live').map((c) => c.sourceType));
  assert.deepEqual([...liveSources].sort(), ['fast', 'playlist', 'twitch']);
});

test('snapshot slim rows carry video kind + source type (ciphertext only)', () => {
  const row = snapshot.slimRow({ name: 'Clip', kind: 'video',
    sourceType: 'youtube', group: 'Videos' });
  assert.equal(row.kind, 'video');
  assert.equal(row.sourceType, 'youtube');
});

test('one Home/search: mixed rails, Videos section, no source rails', () => {
  for (const rel of ['apps/webos/js/app.js', 'apps/tizen/js/app.js']) {
    const app = read(rel);
    assert.match(app, /mixedCategoryItems/);
    assert.match(app, /\['Videos','videos'\]/);
    assert.doesNotMatch(app, /one rail per source/);
    assert.doesNotMatch(app, /one rail per example source/);
    assert.match(app, /videos:'Videos'/);
  }
  for (const rel of ['apps/webos/index.html', 'apps/tizen/index.html'])
    assert.match(read(rel), /data-section="videos"/);
  const pwa = read('apps/pwa/index.html');
  assert.match(pwa, /\["video","Videos"\]/);
  assert.doesNotMatch(pwa, /byGroup\[c\.group/);
});

test('no yellow demo banner; DEMO badge on artwork remains', () => {
  const pwa = read('apps/pwa/index.html');
  assert.doesNotMatch(pwa, /demoBanner/);
  assert.doesNotMatch(pwa, /DEMO — fake sample channels/);
  assert.match(pwa, /\.posterArt\.demoArt::after/);
  assert.match(read('apps/webos/css/style.css'), /\.posterArt\.demoArt::after/);
  // Small legal note elsewhere (landing + PWA meta source label).
  assert.match(read('web/landing/index.html'),
    /no real channels, logos, posters, faces/);
});

test('public start: premium hero, trial/pair CTA, no clutter logged out', () => {
  const pwa = read('apps/pwa/index.html');
  assert.match(pwa, /id="publicHero"/);
  assert.match(pwa, /All your TV\./);
  assert.match(pwa, /Start 7-day free trial/);
  assert.match(pwa, /Pair your TV/);
  assert.match(pwa, /body\.publicStart \.searchrow/);
  assert.match(pwa, /body\.publicStart #kindChips/);
  assert.match(pwa, /isPublicStart/);
  const landing = read('web/landing/index.html');
  assert.match(landing, /All your TV\./);
  assert.match(landing, /Start 7-day free trial/);
  assert.match(landing, /Pair your TV/);
});
