'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..', '..', '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
global.KanalistoDemoArt = require('../../webos/js/demo-art.js');
const poster = require('../../webos/js/poster.js');

test('demo artwork is embedded real-image JPEG scenes for fake channels only', () => {
  const scenes = Object.keys(global.KanalistoDemoArt.images).sort();
  assert.deepEqual(scenes,
    ['alpine', 'balloons', 'cinema', 'city', 'coast', 'desert', 'lake', 'stadium']);
  for (const scene of scenes) {
    const url = global.KanalistoDemoArt.images[scene];
    assert.match(url, /^data:image\/jpeg;base64,/);
    const bytes = Buffer.from(url.split(',')[1], 'base64');
    assert.equal(bytes[0], 0xff); assert.equal(bytes[1], 0xd8); // JPEG SOI
    assert.ok(bytes.length > 8000 && bytes.length < 60000, scene + ' size');
  }
  const demo = { name: 'Finland One', group: 'Finland', tvgId: 'finland-one.fake', sample: true };
  assert.equal(poster.demoSceneName(demo), 'lake');
  assert.equal(poster.demoArtUrl(demo), global.KanalistoDemoArt.images.lake);
  assert.equal(poster.demoSceneName({ name: 'Sports One', group: 'Sports', sample: true }), 'stadium');
  assert.equal(poster.demoSceneName({ name: 'World News', group: 'News', sample: true }), 'city');
  assert.equal(poster.demoSceneName({ name: 'Kids Channel', group: 'Kids', sample: true }), 'balloons');
  assert.match(poster.demoSceneName({ name: 'Film Channel', group: 'Movies', sample: true }),
    /^(cinema|desert)$/);
  // Real user channels never get demo artwork.
  assert.equal(poster.demoArtUrl({ name: 'User Channel', group: 'News' }), '');
  assert.match(poster.artHtml(demo), /posterArt hasLogo demoArt/);
  assert.doesNotMatch(poster.artHtml(demo), /logoCard/);
  assert.doesNotMatch(read('apps/webos/js/poster.js'), /data:image\/svg/);
});

test('demo artwork reaches PWA, landing and both TV apps at 0.6.61', () => {
  for (const rel of ['apps/pwa/js/poster.js', 'apps/webos/js/poster.js', 'apps/tizen/js/poster.js']) {
    assert.match(read(rel), /Real-image demo artwork/);
    assert.match(read(rel), /demoArtUrl/);
  }
  assert.equal(read('apps/webos/js/poster.js'), read('apps/tizen/js/poster.js'));
  assert.equal(read('apps/webos/js/demo-art.js'), read('apps/tizen/js/demo-art.js'));
  assert.equal(read('apps/webos/js/demo-art.js'), read('apps/pwa/js/demo-art.js'));
  assert.equal(read('apps/webos/js/demo-art.js'), read('web/landing/js/demo-art.js'));
  for (const rel of ['apps/webos/index.html', 'apps/tizen/index.html', 'apps/pwa/index.html']) {
    const html = read(rel);
    assert.ok(html.indexOf('js/demo-art.js') > -1 &&
      html.indexOf('js/demo-art.js') < html.indexOf('js/poster.js'),
      rel + ' loads demo-art before poster');
  }
  assert.match(read('apps/pwa/index.html'), /\.posterArt\.demoArt \.posterImg/);
  assert.match(read('apps/pwa/index.html'), /\.posterArt\.demoArt::after/);
  assert.match(read('apps/webos/css/style.css'), /\.posterArt\.demoArt::after/);
  assert.match(read('web/landing/index.html'), /class="demo-poster"/);
  assert.match(read('web/landing/index.html'), /data-scene="lake"/);
  assert.match(read('web/landing/index.html'), /js\/demo-art\.js/);
  assert.match(read('web/landing/index.html'),
    /no real channels, logos, posters, faces/);
  for (const rel of ['apps/webos/js/app.js', 'apps/tizen/js/app.js']) {
    assert.match(read(rel), /KanalistoPoster\.demoArtUrl\(c,opts\)/);
    assert.match(read(rel), /demoArt/);
  }
  assert.equal(JSON.parse(read('apps/webos/appinfo.json')).version, '0.6.61');
});
