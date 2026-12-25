'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..', '..', '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const display = require('../../webos/js/channel-display.js');
const poster = require('../../webos/js/poster.js');

test('0.6.24 one entry per movie/series across providers', () => {
  const out = display.dedupe([
    { name: '[EN] Dune Part One (2021) 4K', kind: 'movie', country: 'EN', group: '|EN| SCIENCE FICTION/FANTASTY' },
    { name: 'PT - Dune: Part One (2021)', kind: 'movie', country: 'PT', group: 'TOP IMDB/OSCAR MOVIES' },
    { name: 'Dune Part One (1984)', kind: 'movie', country: 'PT', group: '|EN| DRAMA' },
    { name: '[EN] After Life (2019)', kind: 'series', country: 'EN', group: '|EN| DRAMA' },
    { name: 'After Life (2019) HD', kind: 'series', country: 'OTHER', group: 'Series Drama' },
  ]);
  assert.equal(out.length, 3);
  assert.equal(out[0].displayName, 'Dune Part One (2021)');
  assert.equal(out[0].variants.length, 2);
  assert.equal(out[2].variants.length, 2);
});

test('0.6.24 clean genre filter names', () => {
  assert.equal(display.cleanGenre('|EN| BROADWAY/MUSICAL'), 'Musical');
  assert.equal(display.cleanGenre('|EN| SCIENCE FICTION/FANTASTY'), 'Sci-Fi & Fantasy');
  assert.equal(display.cleanGenre('TOP IMDB/OSCAR MOVIES'), 'Top rated');
  assert.equal(display.cleanGenre('|EN| DRAMA'), 'Drama');
});

test('0.6.24 portrait poster card with sources label', () => {
  const html = poster.cardHtml(
    { name: 'Dune Part One (2021)', displayName: 'Dune Part One (2021)',
      variants: [{}, {}, {}], qualityLabel: '4K' },
    { portrait: true, variantLabel: 'sources', meta: 'Sci-Fi & Fantasy' });
  assert.match(html, /posterPortrait/);
  assert.match(html, /3 sources/);
  const css = read('apps/webos/css/style.css');
  assert.match(css, /\.posterPortrait \.posterArt\{width:242px;height:363px/);
  assert.match(css, /\.posterPortrait \.posterImg\{padding:0;object-fit:cover\}/);
});

test('0.6.24 VOD chrome: no country, centred search, hero Home only', () => {
  const app = read('apps/webos/js/app.js');
  const css = read('apps/webos/css/style.css');
  assert.match(app, /countryBtn'\)\.classList\.toggle\('hidden',vod\)/);
  assert.match(app, /classList\.toggle\('vodToolbar',vod\)/);
  assert.match(css, /\.toolbar\.vodToolbar\{justify-content:center/);
  assert.match(app, /hero'\)\.classList\.toggle\('hidden',!hero\)/);
  assert.match(app, /var hero=section==='home'/);
  assert.match(app, /quality \/ source/);
  const appinfo = JSON.parse(read('apps/webos/appinfo.json'));
  assert.equal(appinfo.version, '0.6.27');
});

test('0.6.24 shared modules verbatim across clients', () => {
  for (const f of ['channel-display.js', 'poster.js']) {
    const webos = read('apps/webos/js/' + f);
    assert.equal(read('apps/tizen/js/' + f), webos);
    assert.equal(read('apps/pwa/js/' + f), webos);
  }
});
