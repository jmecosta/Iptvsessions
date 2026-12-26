'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..', '..', '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const poster = require('../../webos/js/poster.js');

test('premium demo artwork is invented inline SVG for fake channels only', () => {
  const demo = { name: 'Finland One', group: 'Finland', tvgId: 'finland-one.fake', sample: true };
  const url = poster.demoArtUrl(demo);
  assert.match(url, /^data:image\/svg\+xml;charset=utf-8,/);
  const svg = decodeURIComponent(url.split(',').slice(1).join(','));
  assert.match(svg, /DEMO/);
  assert.match(svg, /Finland One/);
  assert.doesNotMatch(svg, /https?:\/\/(?!www\.w3\.org)/);
  assert.equal(poster.demoArtUrl({ name: 'User Channel', group: 'News' }), '');
  assert.match(poster.artHtml(demo), /posterArt hasLogo demoArt/);
  assert.doesNotMatch(poster.artHtml(demo), /logoCard/);
});

test('demo artwork reaches PWA, landing and both TV apps at 0.6.58', () => {
  for (const rel of ['apps/pwa/js/poster.js', 'apps/webos/js/poster.js', 'apps/tizen/js/poster.js']) {
    assert.match(read(rel), /Premium invented demo artwork/);
    assert.match(read(rel), /demoArtUrl/);
  }
  assert.equal(read('apps/webos/js/poster.js'), read('apps/tizen/js/poster.js'));
  assert.match(read('apps/pwa/index.html'), /\.posterArt\.demoArt \.posterImg/);
  assert.match(read('web/landing/index.html'), /class="demo-poster"/);
  assert.match(read('web/landing/index.html'), /no real channels, logos, posters, faces/);
  for (const rel of ['apps/webos/js/app.js', 'apps/tizen/js/app.js']) {
    assert.match(read(rel), /KanalistoPoster\.demoArtUrl\(c,opts\)/);
    assert.match(read(rel), /demoArt/);
  }
  assert.equal(JSON.parse(read('apps/webos/appinfo.json')).version, '0.6.58');
});
