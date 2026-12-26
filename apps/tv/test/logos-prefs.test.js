'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..', '..', '..');
const Poster = require(path.join(root, 'apps/webos/js/poster.js'));
const Display = require(path.join(root, 'apps/webos/js/channel-display.js'));
const app = fs.readFileSync(path.join(root, 'apps/webos/js/app.js'), 'utf8');
const pwa = fs.readFileSync(path.join(root, 'apps/pwa/index.html'), 'utf8');
const installer = fs.readFileSync(
  path.join(root, 'scripts/install-kanalisto-tv.sh'), 'utf8');

test('0.6.13 installer is install-only: no verify, no launch', () => {
  assert.doesNotMatch(installer, /listApps|applicationManager\/launch|Launch attempt/);
  assert.match(installer, /Open Kanalisto from the TV app row/);
});

test('0.6.13 poster logo via name-only index and variant key', () => {
  const ch = { name: 'RTP 1 HD', group: 'PT| VODAFONE HD',
    variants: [{ name: 'RTP 1', group: 'PT| GENERALISTAS' }] };
  const opts = { localLogos: { 'rtp 1|pt| generalistas': 'https://cdn.example/rtp.png' },
    localLogosByName: { 'rtp 1': 'https://cdn.example/rtp.png' } };
  assert.equal(Poster.logoUrl(ch, opts), 'https://cdn.example/rtp.png');
  assert.ok(Poster.artHtml(ch, opts).includes('posterImg'));
  assert.doesNotMatch(Poster.artHtml(ch, opts), /loading="lazy"/);
});

test('0.6.13 dedupe preserves logo template across variants', () => {
  const rows = Display.dedupe([
    { name: 'RTP 1', group: 'PT| GENERALISTAS', kind: 'live',
      logoPathTemplate: '/logos/rtp.png', streamUrlTemplate: '/live/{username}/{password}/1' },
    { name: 'RTP 1 HD', group: 'PT| VODAFONE HD', kind: 'live',
      logoPathTemplate: '', streamUrlTemplate: '/live/{username}/{password}/2' },
  ]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].logoPathTemplate, '/logos/rtp.png');
});

test('0.6.13 TV loads local logos behind Home on boot, merges', () => {
  for (const needle of ['loadLogosBehind', 'mergeLogos', 'rebuildLogoIndex',
    'localLogosByName', 'getLocalLogosPage(offset,5000)']) {
    assert.ok(app.includes(needle), needle);
  }
  assert.match(app, /function bootBrowse\(rows\)\{\s*loadLogosBehind\(\);/);
});

test('0.6.13 browser Customize propagates live to TV', () => {
  // PWA resolves current TV (stale duplicate after re-pair) before save.
  assert.match(pwa, /best\.deviceId!==paired\.deviceId/);
  assert.match(pwa, /stale pairing/);
  // TV: single 5s poll loop, changed default/hidden country switches.
  assert.match(app, /prefsPolling/);
  assert.match(app, /window\.setTimeout\(tick,5000\)/);
  assert.match(app, /preferredCountry\(\)!==prevDefault/);
  assert.match(app, /enforceCountrySelection/);
});

test('0.6.13 flat combined grid, no group/provider rails', () => {
  assert.doesNotMatch(app, /byGroup|byCountry|byTopic/);
  assert.match(app, /renderPool\(gridPool,win\)/);
  assert.match(app, /esc\(cardMeta\(c\)\)/);
  // Home is rails only (0.6.36): Recent/Favourites/Continue/Trending.
  assert.match(app, /\['Popular in your list',trendItems\.slice\(0,14\)\]/);
  assert.match(app, /'Continue watching'/);
});
