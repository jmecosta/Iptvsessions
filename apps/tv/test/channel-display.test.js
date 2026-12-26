'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..', '..', '..');
const D = require(path.join(root, 'apps/webos/js/channel-display.js'));
global.KanalistoDisplay = D;
const Poster = require(path.join(root, 'apps/webos/js/poster.js'));

test('clean names strip country/hash/quality clutter', () => {
  assert.equal(D.cleanName('FI| YLE TV1'), 'YLE TV1');
  assert.equal(D.cleanName('FIN| YLE TV1 FHD'), 'YLE TV1');
  assert.equal(D.cleanName('[UK] BBC One HD'), 'BBC One');
  assert.equal(D.cleanName('|PT| RTP1 HEVC'), 'RTP1');
});

test('separator and PPV placeholder rows hidden', () => {
  assert.equal(D.isSeparator({ name: '##### FINLAND #####' }), true);
  assert.equal(D.isSeparator({ name: '##### PPV #####' }), true);
  assert.equal(D.isSeparator({ name: 'FI| YLE TV1' }), false);
});

test('YLE variants dedupe to one card, playable quality first', () => {
  const list = [
    { name: '##### FINLAND #####', group: 'FI| FINLAND', country: 'FI' },
    { name: 'FI| YLE TV1', group: 'FI| FINLAND', country: 'FI', url: 'sd' },
    { name: 'FIN| YLE TV1 HD', group: 'FI| FINLAND', country: 'FI', url: 'hd' },
    { name: 'FI| YLE TV1 FHD', group: 'FI| FINLAND', country: 'FI', url: 'fhd' },
    { name: 'FIN| YLE TV1 HEVC', group: 'FI| FINLAND', country: 'FI', url: 'hevc' },
    { name: 'FI| YLE TV2', group: 'FI| FINLAND', country: 'FI', url: 'tv2' }
  ];
  const out = D.dedupe(list);
  assert.equal(out.length, 2);
  assert.equal(out[0].displayName, 'YLE TV1');
  assert.equal(out[0].variants.length, 4);
  assert.equal(out[0].qualityLabel, 'FHD');
  assert.equal(out[0].url, 'fhd');
  /* Playback order: FHD, HD, unlabelled/SD, HEVC last. */
  assert.deepEqual(out[0].variants.map((v) => v.qualityLabel),
    ['FHD', 'HD', 'SD', 'HEVC']);
  D.cycleVariant(out[0]);
  assert.equal(out[0].qualityLabel, 'HD');
  assert.equal(out[0].url, 'hd');
  D.selectVariant(out[0], 3);
  assert.equal(out[0].qualityLabel, 'HEVC');
  /* Idempotent: re-dedupe does not duplicate variants. */
  assert.equal(D.dedupe(out)[0].variants.length, 4);
});

test('poster card: clean title, quality badge, contained logo CSS', () => {
  const [c] = D.dedupe([
    { name: 'FI| YLE TV1 HD', group: 'Finland', country: 'FI',
      logo: 'https://cdn.example.org/yle.png' },
    { name: 'FI| YLE TV1 FHD', group: 'Finland', country: 'FI' }]);
  const html = Poster.cardHtml(c, {});
  assert.ok(html.includes('>YLE TV1<'));
  assert.ok(html.includes('qualityBadge'));
  assert.ok(html.includes('2 qualities'));
  assert.ok(!html.includes('FI|'));
  const tvCss = fs.readFileSync(path.join(root, 'apps/webos/css/style.css'), 'utf8');
  const pwa = fs.readFileSync(path.join(root, 'apps/pwa/index.html'), 'utf8');
  for (const css of [tvCss, pwa]) {
    assert.ok(css.includes('aspect-ratio:16/9'));
    assert.ok(css.includes('object-fit:contain'));
    assert.ok(!/(^|\n)\.posterImg\{[^}]*object-fit:cover/.test(css)); /* live logos contained; portrait VOD art covers */
  }
  assert.ok(tvCss.includes('flex:0 0 242px')); /* 6-7 visible on TV */
  assert.match(pwa, /channel-display\.js\?v=2026\.12\.26\.\d+/);
  const appinfo = JSON.parse(fs.readFileSync(
    path.join(root, 'apps/webos/appinfo.json'), 'utf8'));
  assert.equal(appinfo.version, '0.6.75');
  /* Shared modules verbatim across clients. */
  for (const f of ['channel-display.js', 'poster.js']) {
    const webos = fs.readFileSync(path.join(root, 'apps/webos/js', f), 'utf8');
    assert.equal(fs.readFileSync(path.join(root, 'apps/pwa/js', f), 'utf8'), webos);
    assert.equal(fs.readFileSync(path.join(root, 'apps/tizen/js', f), 'utf8'), webos);
  }
});

test('same channel across groups combines globally, kind separates', () => {
  const out = D.dedupe([
    { name: 'FI| YLE TV1 HD', group: 'FI| FINLAND', country: 'FI',
      streamUrlTemplate: '/live/{username}/{password}/1.m3u8' },
    { name: 'YLE TV1 HEVC', group: 'FINLAND HD & HEVC', country: 'FI',
      streamUrlTemplate: '/live/{username}/{password}/2.m3u8' },
    { name: 'FIN| YLE TV1', group: 'FINLAND PLAY+ RAW', country: 'FI',
      streamUrlTemplate: '/live/{username}/{password}/3.m3u8' },
    { name: 'YLE TV1', group: 'Movies', country: 'FI',
      streamUrlTemplate: '/movie/{username}/{password}/9.mp4' },
    { name: 'YLE TV1 HD', group: 'SE| SWEDEN', country: 'SE',
      streamUrlTemplate: '/live/{username}/{password}/4.m3u8' }
  ]);
  assert.equal(out.length, 3); // FI live combined + FI movie + SE live
  assert.equal(out[0].variants.length, 3);
  assert.equal(out[0].qualityLabel, 'HD'); // HD before SD/HEVC
  assert.deepEqual(out[0].variants.map((v) => v.group),
    ['FI| FINLAND', 'FINLAND PLAY+ RAW', 'FINLAND HD & HEVC']);
});

test('TV icons are SVG + country code badges, hero Play stays visible', () => {
  const html = fs.readFileSync(path.join(root, 'apps/webos/index.html'), 'utf8');
  const css = fs.readFileSync(path.join(root, 'apps/webos/css/style.css'), 'utf8');
  const js = fs.readFileSync(path.join(root, 'apps/webos/js/app.js'), 'utf8');
  assert.ok((html.match(/<svg class="icon"/g) || []).length >= 8);
  assert.doesNotMatch(html, /[⌂▣▶▦⌕▤⚙🌐▾]/);
  assert.doesNotMatch(js, /c\.flag|\\uD83C\\uDF10|\\u25b6|\\u2605/);
  assert.match(js, /countryBadge\(c\.code\)/);
  assert.match(css, /\.countryBadge\{/);
  assert.match(css, /\.heroPlay,\.heroPlay\.focused[^{]*\{background:#fff!important/);
  assert.match(css, /\.groupBar\{position:relative;z-index:3/);
  assert.match(css, /\.home\{position:relative;z-index:1;padding-top:18px/);
  // Quality picker + remembered choice + diagnostics overlay.
  assert.match(html, /id="qualityPicker"/);
  assert.match(html, /id="streamDiag"/);
  assert.match(js, /openQualityPicker/);
  assert.match(js, /kanalisto\.qualityChoices/);
  assert.match(js, /proxy TS/);
  assert.match(js, /startTimeout\(vodPlay,progressSeen,cand\.proxy\)/);
  assert.match(js, /Media error/);
});

test('0.6.7 Continue Watching dedupes by combined key + migrates', () => {
  const fs = require('node:fs'); const path = require('node:path');
  const app = fs.readFileSync(path.join(__dirname, '../../webos/js/app.js'), 'utf8');
  for (const needle of ['function migrateRecent', 'recentKey(c)',
    'key:key', 'migrateRecent().forEach'])
    assert.ok(app.includes(needle), needle);
  // RTP 1 HD/SD combine to one displayKey (the duplicate source).
  const rows = D.dedupe([
    { name: 'PT| RTP 1 HD', group: 'PT| HD', streamUrlTemplate: '/live/{username}/{password}/1.m3u8' },
    { name: 'PT| RTP 1 SD', group: 'PT| SD', streamUrlTemplate: '/live/{username}/{password}/2.m3u8' }]);
  assert.equal(rows.length, 1);
});

test('0.6.13 dedupe 40k rows is indexed, not O(n^2) main-thread freeze', () => {
  const rows = [];
  for (let i = 0; i < 40000; i++)
    rows.push({ name: 'CH ' + i + (i % 3 ? ' HD' : ''), group: 'G' + (i % 50),
      country: i % 5 ? 'FI' : 'OTHER',
      streamUrlTemplate: '/live/{username}/{password}/' + i + '.m3u8' });
  rows.push({ name: 'PT| RTP 1 HD', group: 'PT| VODAFONE', country: 'PT',
    streamUrlTemplate: '/live/{username}/{password}/a.m3u8' });
  rows.push({ name: 'RTP 1', group: 'GENERALISTAS', country: 'OTHER',
    streamUrlTemplate: '/live/{username}/{password}/b.m3u8' });
  const t0 = Date.now();
  const out = D.dedupe(rows);
  const ms = Date.now() - t0;
  assert.ok(ms < 3000, 'dedupe 40k took ' + ms + 'ms');
  const rtp = out.filter((c) => c.displayName === 'RTP 1');
  assert.equal(rtp.length, 1);
  assert.equal(rtp[0].variants.length, 2);
  assert.equal(rtp[0].country, 'PT');
});
