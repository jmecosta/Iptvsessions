'use strict';
/* 0.6.89 reports:
   - Plex sync died with raw "Illegal invocation" (browser-fetch
     fallback after a native failure threw synchronously and escaped
     every per-source catch in fetchPlexSections).
   - Twitch synced but nothing on TV: embed rows are live + country
     OTHER, and the Portugal-only live pools/prefs hid them.
   - My sources enumerated all 56 YouTube subscriptions as one wall
     of text, burying Plex + its error. Grouped provider + count. */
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

test('sync Illegal invocation from fetch maps to source_unreachable', async () => {
  const cfg = S.normalizeConfig({ type: 'plex', provider: 'vod',
    url: 'https://vod.provider.plex.tv', token: 'fake-token',
    name: 'Plex Free' });
  const illegal = () => { throw new TypeError('Illegal invocation'); };
  await assert.rejects(S.fetchSource(cfg, illegal),
    (e) => e.code === 'source_unreachable' &&
      !/Illegal invocation/.test(e.message));
  /* Sections path too (the one that escaped): owned server. */
  const owned = S.normalizeConfig({ type: 'plex',
    url: 'http://nas:32400', token: 'fake-token', name: 'Plex' });
  await assert.rejects(S.fetchSource(owned, illegal),
    (e) => e.code === 'source_unreachable');
});

test('twitch embed rows are live and survive Portugal-only pools', async () => {
  const cfg = S.normalizeConfig({ type: 'twitch', url: 'somechannel' });
  const rows = await S.fetchSource(cfg, null);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].kind, 'live');
  assert.equal(rows[0].sourceType, 'twitch');
  assert.match(rows[0].embedUrl, /player\.twitch\.tv/);

  const idx = Index.create({});
  idx.addRaw([
    { name: 'PT| Fake One', country: 'PT', kind: 'live',
      group: 'PT| General',
      streamUrlTemplate: '/live/{username}/{password}/1.m3u8' },
    { name: 'FI| Fake Two', country: 'FI', kind: 'live',
      group: 'FI| General',
      streamUrlTemplate: '/live/{username}/{password}/2.m3u8' },
  ].concat(rows));
  /* Live PT pool/query/groups include the Twitch row, not FI. */
  const poolNames = idx.pool('live', 'PT').map((c) => c.displayName);
  assert.ok(poolNames.some((n) => /somechannel/i.test(n)),
    'twitch in PT live pool: ' + poolNames.join(','));
  assert.ok(!poolNames.some((n) => /Fake Two/.test(n)));
  const queried = idx.query('live|PT|All', '', () => true,
    { kind: 'live', country: 'PT' });
  assert.ok(queried.some((c) => c.sourceType === 'twitch'));
  assert.equal(idx.poolSize({ kind: 'live', country: 'PT' }),
    poolNames.length);
});

test('app exempts source live rows from country prefs, native Plex only', () => {
  for (const app of ['webos', 'tizen']) {
    const js = read('apps/' + app + '/js/app.js');
    assert.match(js, /if\(c\.sourceType\)return true;/, app);
    /* Plex never browser-fallbacks; native verdicts surface. */
    assert.match(js, /if\(cfg\.type==='plex'\)/, app);
    assert.match(js, /throw e;\}\);\};\}/, app);
    /* My sources grouped by provider with count, expandable. */
    assert.match(js, /expandedSourceGroups/, app);
    assert.match(js, /SOURCE_LABELS/, app);
    assert.match(js, /sourceGroupBtn/, app);
    assert.doesNotMatch(js,
      /el\.textContent=sourceConfigs\.length\?sourceConfigs\.map/, app);
    const css = read('apps/' + app + '/css/style.css');
    assert.match(css, /\.sourceGroupBtn/, app);
    const tvs = read('apps/' + app + '/js/tv-service.js');
    assert.match(tvs, /if \(e && e\.code\) throw e;/, app);
  }
  const svc = read(
    'apps/webos-service/com.kanalisto.app.service/service.js');
  assert.match(svc, /maxBytes: 16 \* 1024 \* 1024/);
  assert.equal(JSON.parse(read('apps/webos/appinfo.json')).version,
    '0.6.98');
});

test('plex movie/show are own cards, not merged into playlist titles', () => {
  const D = global.KanalistoDisplay;
  const playlistMovie = { name: 'Harbour (2024)', kind: 'movie',
    group: 'Movies', streamUrlTemplate: '/movie/u/p/1.mp4' };
  const plexMovie = { name: 'Harbour', kind: 'movie', year: 2024,
    group: 'Drama', sourceType: 'plex', id: 'plex:x|m1',
    streamUrlTemplate: 'https://vod.provider.plex.tv/x' };
  assert.notEqual(D.baseKey(playlistMovie), D.baseKey(plexMovie));
  const out = D.dedupe([playlistMovie, plexMovie,
    { name: 'Harbour', kind: 'series', sourceType: 'plex',
      id: 'plex:x|s1', group: 'Drama', streamUrlTemplate: '' }]);
  assert.equal(out.length, 3);
  assert.equal(out.filter(c => c.sourceType === 'plex').length, 2);
  /* Playlist-vs-playlist combining unchanged. */
  const two = D.dedupe([playlistMovie,
    { name: 'Harbour 2024', kind: 'movie', group: 'VOD',
      streamUrlTemplate: '/movie/u/p/2.mp4' }]);
  assert.equal(two.length, 1);
});

test('source rows exempt from playlist group/topic hides; plex genre not author', () => {
  for (const app of [read('apps/webos/js/app.js'),
                     read('apps/tizen/js/app.js')]) {
    assert.ok(app.includes('if(!c.sourceType){'));
    assert.ok(app.includes(
      "['plex','jellyfin','emby'].indexOf(providerOf(c))>=0"));
  }
  /* Plex author = show title: exemption must precede c.author,
     else hiddenAuthors plex|<show> hides episodes on TV. */
  for (const app of [read('apps/webos/js/app.js'),
                     read('apps/tizen/js/app.js')]) {
    const fn = app.slice(app.indexOf('function authorOf'));
    assert.ok(fn.indexOf("['plex','jellyfin','emby']") <
      fn.indexOf('if(c.author)'));
  }
  const pwa = read('apps/pwa/index.html');
  const pwaFn = pwa.slice(pwa.indexOf('function authorOf'));
  assert.ok(pwaFn.indexOf('["plex","jellyfin","emby"].includes') <
    pwaFn.indexOf('if(c.author)'));
  assert.ok(pwa.includes('/^(plex|jellyfin|emby)\\|/'));
  assert.ok(pwa.includes(
    '["plex","jellyfin","emby"].includes(providerOf(c))'));
  /* Re-showing a provider unhides its authors. */
  assert.ok(pwa.includes('k.startsWith(box.dataset.providerVisible+"|")'));
  /* Kind/topic chips reset each other (Movies + Sports topic = empty). */
  assert.ok(pwa.includes('activeGroup="All";activeTopic="All"'));
  assert.ok(pwa.includes('activeGroup="All";activeKind="all"'));
});

test('provider chips guaranteed, source verdict counts loaded rows', () => {
  for (const app of ['webos', 'tizen']) {
    const js = read('apps/' + app + '/js/app.js');
    assert.match(js, /Provider chips are guaranteed/, app);
    assert.match(js, /Math\.max\(25,1\+provLabels\.length\)/, app);
    assert.match(js, /loaded\+/, app);
    assert.match(js, /No sources connected on this TV/, app);
  }
  const pwa = read('apps/pwa/index.html');
  assert.match(pwa, /connectTwitch\(null, true\)/);
  assert.match(pwa, /!opened && !resumed/);
});
