'use strict';
/* 0.6.64: Home Continue watching squeezed movie posters into
   180x101 landscape thumbs; channel cards nearly touched. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..', '..', '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

test('0.6.64 VOD is portrait in every rail, both TVs identical', () => {
  const webos = read('apps/webos/js/app.js');
  assert.equal(read('apps/tizen/js/app.js'), webos);
  assert.match(webos,
    /var itemPortrait=!!portrait\|\|channelKind\(it\.channel\)==='movies'\|\|/);
  assert.match(webos, /portrait:itemPortrait/);
  assert.match(webos, /colPitch:268/);
  assert.match(webos, /gridRowPitch\(\)\{return isVodSection\(\)\?466:234;\}/);
});

test('0.6.64 bigger Home cards, full-bleed portrait, wider gaps', () => {
  for (const app of ['webos', 'tizen']) {
    const css = read('apps/' + app + '/css/style.css');
    assert.match(css, /\.railRow\{gap:26px;padding:20px 22px 30px/);
    assert.match(css, /\.railCompact \.railRow\{gap:24px/);
    assert.match(css,
      /\.railCompact \.poster\{width:220px;min-width:220px;max-width:220px/);
    assert.match(css,
      /\.railCompact \.posterArt\{width:220px;height:124px/);
    assert.match(css,
      /\.railCompact \.posterPortrait \.posterArt\{width:242px;height:363px/);
    assert.match(css,
      /\.railCompact \.posterPortrait \.posterImg\{padding:0;object-fit:cover\}/);
    assert.match(css, /\.results\{gap:30px 26px/);
    assert.match(css, /\.poolGrid\{width:1582px\}/);
    // 6 columns at colPitch 268: last card ends inside the pool.
    assert.ok(5 * 268 + 242 <= 1582, app + ' grid fits');
  }
  assert.equal(read('apps/tizen/css/style.css'),
    read('apps/webos/css/style.css'));
});

test('version 0.6.64', () => {
  assert.equal(JSON.parse(read('apps/webos/appinfo.json')).version, '0.6.93');
  assert.match(read('apps/tizen/config.xml'), /version="0\.6\.93"/);
  assert.equal(JSON.parse(read(
    'apps/webos-service/com.kanalisto.app.service/package.json')).version,
    '0.6.93');
});
