'use strict';
/* 0.6.41: focused/hovered movie+series cards were cut on the left
   and bottom. Portrait scale overflowed scrollers whose left/bottom
   padding was 0-16px, and scrollIntoView 'nearest' aligned the
   unscaled box to the scroller edge with no scroll margin. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..', '..', '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const { scrollDelta } = require('../../webos/js/focus-nav.js');

test('0.6.41 scrollDelta nudges clipped card inside bounds', () => {
  const bounds = { top: 0, left: 0, bottom: 800, right: 1600 };
  // Bottom row aligned to the edge, scaled past it: scroll down.
  assert.deepEqual(
    scrollDelta({ top: 400, left: 100, bottom: 812, right: 342 }, bounds, 20),
    { x: 0, y: 32 });
  // First column cut on the left: scroll back.
  assert.deepEqual(
    scrollDelta({ top: 100, left: -8, bottom: 518, right: 234 }, bounds, 20),
    { x: -28, y: 0 });
  // Fully inside with margin: no movement.
  assert.deepEqual(
    scrollDelta({ top: 100, left: 100, bottom: 518, right: 342 }, bounds, 20),
    { x: 0, y: 0 });
});

test('0.6.41 scroller padding covers portrait scale + outline', () => {
  for (const app of ['webos', 'tizen']) {
    const css = read('apps/' + app + '/css/style.css');
    const scale = Number(css.match(
      /\.posterPortrait\.focused[^{]*\{transform:scale\(([\d.]+)\)\}/)[1]);
    // Card 242 wide, ~420 tall incl. title/meta; outline 4 + offset 2.
    const needX = 242 * (scale - 1) / 2 + 6;
    const needY = 420 * (scale - 1) / 2 + 6;
    const rail = css.match(/\.railRow\{padding:(\d+)px (\d+)px (\d+)px\}/g).pop()
      .match(/padding:(\d+)px (\d+)px (\d+)px/);
    assert.ok(Number(rail[2]) >= needX, app + ' rail left padding');
    assert.ok(Number(rail[3]) >= needY, app + ' rail bottom padding');
    const results = css.match(/\.results\{padding:(\d+)px (\d+)px (\d+)px/g).pop()
      .match(/padding:(\d+)px (\d+)px (\d+)px/);
    assert.ok(Number(results[2]) >= needX, app + ' grid left padding');
    assert.ok(Number(results[3]) >= needY, app + ' grid bottom padding');
    assert.match(css, /\.poster\{scroll-margin:/, app + ' scroll-margin');
    assert.match(css, /\.home\{[^}]*scroll-padding:/, app + ' scroll-padding');
  }
});

test('0.6.41 focus manager ensureVisible, verbatim across TVs', () => {
  const webos = read('apps/webos/js/focus-nav.js');
  assert.equal(read('apps/tizen/js/focus-nav.js'), webos);
  assert.match(webos, /if \(isCard\) this\.ensureVisible\(el\);/);
  assert.match(webos, /FocusManager\.prototype\.ensureVisible/);
});

test('version 0.6.52', () => {
  assert.equal(JSON.parse(read('apps/webos/appinfo.json')).version, '0.6.83');
  assert.match(read('apps/webos/js/app.js'), /APP_VERSION='0\.6\.83'/);
  assert.match(read('apps/webos/index.html'), /v0\.6\.83/);
  assert.equal(JSON.parse(read(
    'apps/webos-service/com.kanalisto.app.service/package.json')).version,
    '0.6.83');
});
