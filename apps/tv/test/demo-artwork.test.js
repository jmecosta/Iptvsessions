'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..', '..', '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
global.KanalistoDemoArt = require('../../webos/js/demo-art.js');
const poster = require('../../webos/js/poster.js');
const sample = require('../../webos/js/sample-data.js');

test('demo catalogue: 32 invented cards, unique image per card, all sources', () => {
  assert.equal(sample.length, 32);
  assert.equal(new Set(sample.map((c) => c.name)).size, 32, 'unique names');
  assert.equal(new Set(sample.map((c) => c.scene)).size, 32, 'unique scenes');
  const urls = sample.map((c) => poster.demoArtUrl(c));
  assert.ok(urls.every((u) => /^data:image\/jpeg;base64,/.test(u)));
  assert.equal(new Set(urls).size, 32, 'no duplicated demo image anywhere');
  const groups = [...new Set(sample.map((c) => c.group))];
  for (const g of ['Your playlist · example', 'YouTube · example',
    'Twitch · example', 'Plex · example', 'Jellyfin · example',
    'FAST · example', 'RSS · example', 'DLNA / NAS · example'])
    assert.ok(groups.includes(g), 'demo group ' + g);
  for (const c of sample) {
    assert.equal(c.sample, true);
    assert.match(c.tvgId, /\.fake$/);
    assert.match(c.url, /^https:\/\/example\.com\//);
    assert.equal(poster.demoSceneName(c), c.scene);
  }
  // Real user channels never get demo artwork.
  assert.equal(poster.demoArtUrl({ name: 'User Channel', group: 'News' }), '');
  assert.match(poster.artHtml(sample[0]), /posterArt hasLogo demoArt/);
  assert.doesNotMatch(poster.artHtml(sample[0]), /logoCard/);
  assert.doesNotMatch(read('apps/webos/js/poster.js'), /data:image\/svg/);
});

test('demo artwork scenes are embedded JPEGs, all distinct', () => {
  const scenes = Object.keys(global.KanalistoDemoArt.images);
  assert.equal(scenes.length, 32);
  assert.equal(new Set(Object.values(global.KanalistoDemoArt.images)).size, 32);
  for (const scene of scenes) {
    const url = global.KanalistoDemoArt.images[scene];
    assert.match(url, /^data:image\/jpeg;base64,/);
    const bytes = Buffer.from(url.split(',')[1], 'base64');
    assert.equal(bytes[0], 0xff); assert.equal(bytes[1], 0xd8); // JPEG SOI
    assert.ok(bytes.length > 5000 && bytes.length < 60000, scene + ' size');
  }
});

test('demo reaches PWA, landing and both TV apps at 0.6.62', () => {
  for (const rel of ['apps/pwa/js/poster.js', 'apps/webos/js/poster.js', 'apps/tizen/js/poster.js']) {
    assert.match(read(rel), /Real-image demo artwork/);
    assert.match(read(rel), /demoArtUrl/);
  }
  assert.equal(read('apps/webos/js/poster.js'), read('apps/tizen/js/poster.js'));
  assert.equal(read('apps/webos/js/poster.js'), read('apps/pwa/js/poster.js'));
  for (const f of ['demo-art.js', 'sample-data.js']) {
    assert.equal(read('apps/webos/js/' + f), read('apps/tizen/js/' + f), f);
    assert.equal(read('apps/webos/js/' + f), read('apps/pwa/js/' + f), f);
  }
  assert.equal(read('apps/webos/js/demo-art.js'), read('web/landing/js/demo-art.js'));
  for (const rel of ['apps/webos/index.html', 'apps/tizen/index.html', 'apps/pwa/index.html']) {
    const html = read(rel);
    assert.ok(html.indexOf('js/demo-art.js') > -1 &&
      html.indexOf('js/demo-art.js') < html.indexOf('js/poster.js'),
      rel + ' loads demo-art before poster');
    assert.ok(html.indexOf('js/sample-data.js') > -1, rel + ' loads sample-data');
  }
  assert.match(read('apps/pwa/index.html'), /\.posterArt\.demoArt \.posterImg/);
  assert.match(read('apps/pwa/index.html'), /\.posterArt\.demoArt::after/);
  assert.match(read('apps/pwa/index.html'), /32 invented examples/);
  assert.match(read('apps/pwa/sw.js'), /sample-data\.js/);
  assert.match(read('apps/webos/css/style.css'), /\.posterArt\.demoArt::after/);
  const landing = read('web/landing/index.html');
  assert.match(landing, /class="demo-poster"/);
  assert.match(landing, /js\/demo-art\.js/);
  assert.match(landing, /no real channels, logos, posters, faces/);
  const landingScenes = [...landing.matchAll(/data-scene="([a-z]+)"/g)].map((m) => m[1]);
  assert.equal(landingScenes.length, 8);
  assert.equal(new Set(landingScenes).size, 8, 'landing demo images unique');
  for (const label of ['YouTube · example', 'Twitch · example', 'Plex · example',
    'Jellyfin · example', 'FAST · example', 'RSS · example', 'DLNA / NAS · example'])
    assert.ok(landing.includes(label), 'landing shows ' + label);
  for (const rel of ['apps/webos/js/app.js', 'apps/tizen/js/app.js']) {
    assert.match(read(rel), /KanalistoPoster\.demoArtUrl\(c,opts\)/);
    assert.match(read(rel), /one rail per example source/);
  }
  assert.equal(JSON.parse(read('apps/webos/appinfo.json')).version, '0.6.62');
});
