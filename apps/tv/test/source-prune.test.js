'use strict';
/* 0.6.92 reports: Twitch still no connect/content; YouTube
   channels unsubscribed from still visible. Root causes: source
   sync only merged configs/rows (nothing ever pruned), Twitch
   rows merged into same-name playlist cards, and the phone could
   send to a stale pairing (different email / re-paired TV). */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..', '..', '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
global.KanalistoDisplay = require(path.join(root,
  'apps/webos/js/channel-display.js'));
global.KanalistoCountry = require(path.join(root,
  'apps/webos/js/country.js'));
const Index = require(path.join(root, 'apps/webos/js/catalogue-index.js'));
const S = require(path.join(root, 'apps/webos/js/sources.js'));

function ytRow(cfgId, video, author) {
  return { id: cfgId + '|' + video, name: 'Fake Video ' + video,
    displayName: 'Fake Video ' + video, group: author, kind: 'video',
    country: 'OTHER', sourceType: 'youtube', sourceId: cfgId,
    author, embedUrl: 'https://www.youtube.com/embed/' + video };
}

test('prune removes stale source displays, keeps playlist + fresh', () => {
  const idx = Index.create({});
  idx.addRaw([
    { name: 'PT| Fake One', country: 'PT', kind: 'live',
      group: 'General', streamUrlTemplate: '/live/u/p/1.m3u8' },
    ytRow('youtube:gone', 'v1', 'Gone Author'),
    ytRow('youtube:kept', 'v2', 'Kept Author'),
  ]);
  assert.equal(idx.list().length, 3);
  const result = idx.pruneVariants((v) =>
    v.sourceId === 'youtube:gone');
  assert.equal(result.removed.length, 1);
  assert.deepEqual(idx.list().map((c) => c.displayName).sort(),
    ['Fake One', 'Fake Video v2']);
  assert.equal(idx.kindCounts().videos, 1);
  const queried = idx.query('videos', '', () => true, { kind: 'videos' });
  assert.equal(queried.length, 1);
  assert.equal(idx.pool('videos').length, 1);
  assert.equal(idx.find('Fake Video v1'), null);
});

test('prune removes stale source card, keeps playlist title', () => {
  /* 0.6.92: source movies are their own cards (merged Plex titles
     were invisible behind playlist provider-hide), so pruning the
     Plex variant removes its display; playlist card stays. */
  const idx = Index.create({});
  idx.addRaw([
    { name: 'Fake Film (2020)', kind: 'movie', group: 'Drama',
      streamUrlTemplate: '/movie/u/p/1.mp4' },
    { id: 'plex:x|1', name: 'Fake Film (2020)', kind: 'movie',
      group: 'Drama', sourceType: 'plex', sourceId: 'plex:x',
      streamUrlTemplate: 'http://nas/video/1' },
  ]);
  assert.equal(idx.list().length, 2);
  const result = idx.pruneVariants((v) => v.sourceId === 'plex:x');
  assert.equal(result.removed.length, 1);
  const queried = idx.query('movies', '', () => true, { kind: 'movies' });
  assert.equal(queried.length, 1);
  assert.ok(!queried[0].sourceType);
});

test('twitch row is its own card even when playlist name collides', async () => {
  const cfg = S.normalizeConfig({ type: 'twitch', url: 'fakeone',
    name: 'Fake One' });
  const rows = await S.fetchSource(cfg, null);
  assert.equal(rows[0].name, 'Fake One');
  const idx = Index.create({});
  idx.addRaw([
    { name: 'PT| Fake One', country: 'PT', kind: 'live',
      group: 'General', streamUrlTemplate: '/live/u/p/1.m3u8' },
  ].concat(rows));
  assert.equal(idx.list().length, 2);
  const pool = idx.pool('live', 'PT');
  assert.equal(pool.length, 2);
  assert.ok(pool.some((c) => c.sourceType === 'twitch'));
});

test('authoritative sync + stale pairing resolution are wired', () => {
  for (const app of ['webos', 'tizen']) {
    const js = read('apps/' + app + '/js/app.js');
    assert.match(js, /function pruneStaleSourceRows/, app);
    assert.match(js, /payload\.replaceSourceTypes/, app);
    assert.match(js, /replace\[c\.type\]&&!ids\[c\.id\]/, app);
    assert.match(js, /succeeded\[cfg\.id\]=1/, app);
    /* Failed feeds keep rows: only successful feeds prune. */
    assert.match(js, /!succeeded\[r\.sourceId\]/, app);
  }
  const pwa = read('apps/pwa/index.html');
  assert.match(pwa, /replaceTypes: \["twitch"\]/);
  assert.match(pwa, /replaceTypes: \["youtube"\]/);
  assert.match(pwa, /replaceSourceTypes: opts\.replaceTypes/);
  assert.match(pwa, /async function resolvePairedDevice/);
  assert.match(pwa, /await resolvePairedDevice\(\)/);
  /* Zero followed/subscribed still syncs (prunes all), no throw. */
  assert.doesNotMatch(pwa, /No followed channels found/);
  assert.doesNotMatch(pwa, /No subscriptions found on that Google/);
  assert.equal(JSON.parse(read('apps/webos/appinfo.json')).version,
    '0.6.92');
});
