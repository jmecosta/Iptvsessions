'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..', '..', '..');
const StartCache = require(path.join(root, 'apps/webos/js/start-cache.js'));

const PT_PREFS = { visibleCountries: ['PT'], countryOrder: ['PT'],
  hiddenGroups: [], groupOrder: [], hideOtherCountries: true,
  defaultCountry: 'PT', favourites: [] };

function ptRow(i) {
  return { name: 'PT| Channel ' + i + ' HD', displayName: 'Channel ' + i,
    displayKey: 'pt|live|channel ' + i, group: 'PT| GENERAL',
    country: 'PT', kind: 'live', qualityLabel: 'HD',
    streamUrlTemplate:
      'https://provider.invalid/live/{username}/{password}/' + i + '.m3u8',
    logo: 'https://logos.invalid/pt-' + i + '.png',
    _fold: 'transient', _visCache: true,
    variants: [
      { name: 'PT| Channel ' + i + ' HD', group: 'PT| GENERAL',
        country: 'PT', kind: 'live', qualityLabel: 'HD',
        streamUrlTemplate: '/live/{username}/{password}/' + i + '.m3u8' },
      { name: 'Channel ' + i + ' RAW', group: 'VODAFONE',
        country: 'PT', kind: 'live', qualityLabel: 'RAW',
        streamUrlTemplate: '/live/{username}/{password}/' + (9000 + i) + '.ts' }
    ] };
}

test('0.6.31 snapshot keeps PT live first page + prefs + their logos only', () => {
  const rows = [];
  for (let i = 0; i < 700; i++) rows.push(ptRow(i));
  rows.push({ name: 'FI| North One', group: 'FINLAND', country: 'FI',
    kind: 'live', streamUrlTemplate: '/live/{username}/{password}/1.m3u8' });
  rows.push({ name: 'A Movie (2021)', group: 'DRAMA', country: 'PT',
    kind: 'movie', streamUrlTemplate: '/movie/{username}/{password}/2.mp4' });
  const localLogos = {
    'pt| channel 0 hd|pt| general': 'https://logos.invalid/pt-0.png',
    'channel 0 raw|vodafone': 'https://logos.invalid/pt-0-raw.png',
    'fi| north one|finland': 'https://logos.invalid/fi.png'
  };
  const snap = StartCache.snapshot({ rows, prefs: PT_PREFS,
    prefsUpdatedAt: '2026-12-25T16:00:00.000Z', localLogos,
    savedAt: '2026-12-25T16:41:00.000Z' });
  assert.equal(snap.country, 'PT');
  assert.equal(snap.rows.length, StartCache.MAX_ROWS);
  assert.ok(snap.rows.every((c) => c.country === 'PT' && c.kind === 'live'));
  assert.deepEqual(snap.prefs, PT_PREFS);
  assert.equal(snap.prefsUpdatedAt, '2026-12-25T16:00:00.000Z');
  assert.equal(snap.logos['pt| channel 0 hd|pt| general'],
    'https://logos.invalid/pt-0.png');
  assert.equal(snap.logos['channel 0 raw|vodafone'],
    'https://logos.invalid/pt-0-raw.png');
  assert.ok(!Object.values(snap.logos).includes('https://logos.invalid/fi.png'));
  // Variants survive for quality picker / playback.
  assert.equal(snap.rows[0].variants.length, 2);
  assert.equal(snap.rows[0].variants[1].qualityLabel, 'RAW');
  // No provider host, no credentials, no transient index fields.
  const json = JSON.stringify(snap);
  assert.ok(!json.includes('provider.invalid'));
  assert.ok(!json.includes('_fold') && !json.includes('_visCache'));
  assert.ok(snap.rows[0].streamUrlTemplate.startsWith('/live/{username}/{password}/'));
});

test('0.6.31 saved country with no rows caches nothing wrong', () => {
  const snap = StartCache.snapshot({
    rows: [{ name: 'FI| North One', group: 'FINLAND', country: 'FI',
      kind: 'live', streamUrlTemplate: '/live/{username}/{password}/1.m3u8' }],
    prefs: PT_PREFS, localLogos: {} });
  assert.equal(snap.rows.length, 0);
  assert.equal(StartCache.valid(snap), false);
});

test('0.6.31 save/load roundtrip, corrupt rejected, quota shrinks', () => {
  const store = {};
  const storage = {
    getItem: (k) => (k in store ? store[k] : null),
    setItem: (k, v) => { store[k] = v; },
    removeItem: (k) => { delete store[k]; }
  };
  const snap = StartCache.snapshot({ rows: [ptRow(1), ptRow(2)],
    prefs: PT_PREFS, localLogos: {} });
  assert.equal(StartCache.save(storage, snap), true);
  const loaded = StartCache.load(storage);
  assert.equal(loaded.rows.length, 2);
  assert.equal(loaded.country, 'PT');
  assert.deepEqual(loaded.prefs, PT_PREFS);
  store[StartCache.KEY] = '{corrupt';
  assert.equal(StartCache.load(storage), null);
  store[StartCache.KEY] = JSON.stringify({ version: 99, rows: [ptRow(1)] });
  assert.equal(StartCache.load(storage), null);
  // Quota: full snapshot rejected, smaller retry lands.
  let calls = 0;
  const tight = {
    getItem: () => null,
    setItem: (k, v) => { calls++; if (v.length > 100000) throw new Error('quota'); },
    removeItem: () => {}
  };
  const big = StartCache.snapshot({
    rows: Array.from({ length: 500 }, (_, i) => ptRow(i)),
    prefs: PT_PREFS, localLogos: {} });
  assert.equal(StartCache.save(tight, big), true);
  assert.ok(calls > 1);
  StartCache.clear(storage);
  assert.equal(StartCache.load(storage), null);
});

test('0.6.31 instant boot wiring: render first, refresh behind', () => {
  const html = fs.readFileSync(path.join(root, 'apps/webos/index.html'), 'utf8');
  const js = fs.readFileSync(path.join(root, 'apps/webos/js/app.js'), 'utf8');
  assert.ok(html.indexOf('js/start-cache.js') < html.indexOf('js/app.js'));
  assert.match(js, /KanalistoStartCache\.load\(localStorage\)/);
  assert.match(js, /pendingInitialRows=startCacheSnapshot\.rows\.concat\(/);
  assert.match(js, /startCacheSnapshot\.logos/);
  // Instant path paints Home before splash/service restore, then
  // refreshes catalogue + logos + prefs behind it.
  const boot = js.slice(js.indexOf('function bootRestore()'));
  assert.ok(boot.indexOf('if(instantStart&&catalogue.length)') <
    boot.indexOf("document.body.classList.add('booting')"));
  assert.match(boot, /finishBoot\(\);showView\('browse',homeFocusId\(\)\);\s+if\(deviceId&&deviceToken\)\{pollCommands\(\);pollOnboarding\(\);pollPreferences\(\);\}\s+else if\(hasLocalConfig\(\)\)createPairing\(\);\s+fetchTrending\(\);\s+preloadRelevantIcons\(\);refreshCatalogueBehind\(\);loadLogosBehind\(\);return;/);
  // Snapshot refreshed on catalogue set/merge, prefs apply, logos merge.
  assert.ok((js.match(/persistStartCacheSoon\(\)/g) || []).length >= 5);
  assert.match(js, /function persistStartCache\(\)/);
  assert.match(js, /\/\^\(Demo\|Sample\)\/\.test\(source\)/);
  assert.match(js, /Start cache: /);
  // Unpair/reset clears the snapshot.
  assert.match(js, /'kanalisto\.startCache\.v1'/);
  const appinfo = JSON.parse(fs.readFileSync(
    path.join(root, 'apps/webos/appinfo.json'), 'utf8'));
  assert.equal(appinfo.version, '0.6.89');
  assert.match(js, /APP_VERSION='0\.6\.89'/);
});

test('0.6.31 preload queues ALL PT live icons, disk+browser, instant paint', () => {
  // selectRows limit lifts the snapshot cap for icon preload.
  const rows = Array.from({ length: 700 }, (_, i) => ptRow(i));
  assert.equal(StartCache.selectRows(rows, PT_PREFS, null, 5000).length, 700);
  assert.equal(StartCache.selectRows(rows, PT_PREFS).length, 600);
  const js = fs.readFileSync(path.join(root, 'apps/webos/js/app.js'), 'utf8');
  assert.match(js, /function preloadRelevantIcons\(\)/);
  assert.match(js, /selectRows\(catalogue,prefs,[\s\S]*?,5000\)/);
  assert.match(js, /queueArtworkUrls\(artworkUrls\(rows\),false\)/);
  // Queued, bounded concurrency, pauses while a stream plays.
  assert.match(js, /while\(artActive<3&&artQueue\.length\)/);
  assert.match(js, /if\(playerOpen\(\)\)\{window\.setTimeout\(pumpArtworkQueue,5000\);return;\}/);
  // Disk cache via prepareImage + browser Image preload + visible swap.
  assert.match(js, /KanalistoTvService\.prepareImage\(url\)/);
  assert.match(js, /logoProxyUrls\[url\]=r\.proxyUrl;browserLoad\(r\.proxyUrl/);
  assert.match(js, /var im=new Image\(\);/);
  assert.match(js, /function swapVisibleLogo\(url\)/);
  assert.match(js, /icons cached '/);
  // Network blips during bulk preload never permanently break icons.
  assert.match(js, /else if\(code==='not_image'\)markLogoBroken\(url\);/);
  // Wired into instant boot + catalogue/prefs/logos changes.
  assert.match(js, /preloadRelevantIcons\(\);refreshCatalogueBehind\(\);loadLogosBehind\(\);return;/);
  assert.ok((js.match(/preloadRelevantIconsSoon\(\)/g) || []).length >= 5);
  // Poster paints from proxy URL, original kept for error handling,
  // identical in all three verbatim copies.
  const posters = ['apps/webos/js/poster.js', 'apps/tizen/js/poster.js',
    'apps/pwa/js/poster.js'].map((f) =>
    fs.readFileSync(path.join(root, f), 'utf8'));
  assert.equal(posters[0], posters[1]);
  assert.equal(posters[0], posters[2]);
  const Poster = require(path.join(root, 'apps/webos/js/poster.js'));
  const html = Poster.cardHtml(
    { name: 'Good TV', logo: 'https://logos.invalid/good.png' },
    { logoProxyUrls: { 'https://logos.invalid/good.png':
      'http://127.0.0.1:9999/img/sig?u=x' } });
  assert.ok(html.includes('src="http://127.0.0.1:9999/img/sig?u=x"'));
  assert.ok(html.includes('data-logo-url="https://logos.invalid/good.png"'));
});

test('0.6.31 live logo cards light/white, posters unchanged', () => {
  const Poster = require(path.join(root, 'apps/webos/js/poster.js'));
  const live = Poster.cardHtml(
    { name: 'Dark Logo TV', kind: 'live',
      logo: 'https://logos.invalid/dark.png',
      streamUrlTemplate: '/live/{username}/{password}/1.m3u8' }, {});
  assert.ok(live.includes('posterArt hasLogo logoCard'));
  assert.ok(live.includes(
    'linear-gradient(150deg,#ffffff 0%,#eef2f7 55%,#d7e0ec 100%)'));
  // No-logo live card: light tile + dark initials via CSS class.
  const liveNoLogo = Poster.cardHtml(
    { name: 'Dark Logo TV', kind: 'live',
      streamUrlTemplate: '/live/{username}/{password}/1.m3u8' }, {});
  assert.ok(liveNoLogo.includes('posterArt logoCard'));
  // Movie/series posters keep the cinematic palette, no logoCard.
  for (const kind of ['movie', 'series']) {
    const vod = Poster.cardHtml(
      { name: 'A Title (2021)', kind,
        logo: 'https://logos.invalid/poster.jpg',
        streamUrlTemplate: '/' + kind + '/{username}/{password}/2.mp4' },
      { portrait: true });
    assert.ok(!vod.includes('logoCard'), kind);
    assert.ok(!vod.includes('#ffffff 0%'), kind);
  }
  // Kind inferred from template when kind field is absent.
  assert.equal(Poster.isLiveLogoCard(
    { name: 'X', streamUrlTemplate: '/movie/{username}/{password}/2.mp4' }, {}),
    false);
  assert.equal(Poster.isLiveLogoCard(
    { name: 'X', streamUrlTemplate: '/live/{username}/{password}/1.m3u8' }, {}),
    true);
  for (const f of ['apps/webos/css/style.css', 'apps/tizen/css/style.css',
                   'apps/pwa/index.html']) {
    const css = fs.readFileSync(path.join(root, f), 'utf8');
    assert.match(css, /\.posterArt\.logoCard\{background:linear-gradient\(150deg,#ffffff/);
    assert.match(css, /\.posterArt\.logoCard \.posterInitials\{color:#334155/);
    assert.match(css, /\.posterArt\.logoCard \.posterImg\{filter:drop-shadow/);
    assert.match(css, /\.hero \.posterArt\.logoCard\{background:linear-gradient\(150deg,#172554/);
  }
});

test('0.6.47 home snapshot: Continue/Recent rows + posters instant', () => {
  const rows = [];
  for (let i = 0; i < 700; i++) rows.push(ptRow(i));
  const movie = { name: 'Last Film (2025)', displayName: 'Last Film (2025)',
    displayKey: 'movie|last film', group: 'DRAMA', kind: 'movie',
    logo: 'https://logos.invalid/last-film.jpg',
    streamUrlTemplate:
      'https://provider.invalid/movie/{username}/{password}/9.mp4' };
  const snap = StartCache.snapshot({ rows, prefs: PT_PREFS,
    homeRows: [movie], localLogos: {} });
  assert.equal(snap.homeRows.length, 1);
  assert.equal(snap.homeRows[0].kind, 'movie');
  /* Host stripped, placeholders kept, poster in logos map. */
  assert.equal(snap.homeRows[0].streamUrlTemplate,
    '/movie/{username}/{password}/9.mp4');
  assert.equal(snap.logos['last film (2025)|drama'],
    'https://logos.invalid/last-film.jpg');
  const store = { v: null,
    getItem() { return this.v; },
    setItem(k, v) { if (v.length > 40000) throw new Error('quota');
      this.v = v; },
    removeItem() { this.v = null; } };
  assert.equal(StartCache.save(store, snap), true);
  const loaded = StartCache.load(store);
  assert.equal(loaded.homeRows.length, 1);
  assert.ok(loaded.logos['last film (2025)|drama']);
  /* App wiring: boot paints homeRows, resume position persisted. */
  const app = fs.readFileSync(path.join(root,
    'apps/webos/js/app.js'), 'utf8');
  assert.match(app, /startCacheSnapshot\.homeRows/);
  assert.match(app, /homeRows:homeRows/);
  assert.match(app, /kanalisto\.resume/);
  assert.match(app, /saveResumePosition\(true\)/);
  assert.match(app, /min left/);
});
