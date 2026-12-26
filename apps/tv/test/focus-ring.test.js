'use strict';
/* 0.6.64: quality picker showed a weird double border — red
   selected border + square offset white outline. Focus is now a
   single rounded box-shadow ring everywhere (dialogs, cards,
   chips, player, side rail, seek bar); outline is disabled and
   the element border goes transparent on focus. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..', '..', '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

test('0.6.64 single clean focus ring, both TVs identical', () => {
  assert.equal(read('apps/tizen/css/style.css'),
    read('apps/webos/css/style.css'));
  const css = read('apps/webos/css/style.css');
  const ring = css.slice(css.indexOf('/* 0.6.64 clean focus ring'));
  assert.ok(ring.length > 0, 'focus ring section present');
  // No outline ring can stack on top of the element border.
  assert.match(ring, /outline:none!important;outline-offset:0!important/);
  assert.doesNotMatch(ring, /outline:\d/);
  // Generic focus: transparent border + one rounded ring.
  assert.match(ring,
    /button\.focused,button:focus,input\.focused,input:focus,\ntextarea\.focused,textarea:focus\{\n border-color:transparent!important;\n box-shadow:0 0 0 4px #fff\}/);
  // Quality/subtitle/episode/exit dialog rows: current choice is
  // background only, focused row gets a single INSET ring — the
  // scrolling .qualityList clipped an outer ring at its edges,
  // leaving weird white corner fragments (0.6.73).
  assert.match(ring, /\.qualityOption\{border-color:transparent\}/);
  assert.match(ring, /\.qualityOption\.on\{border-color:transparent\}/);
  assert.match(ring,
    /\.qualityOption\.focused,\.qualityOption:focus\{\n border-color:transparent!important;background:#24365a;\n box-shadow:inset 0 0 0 4px #fff\}/);
  assert.match(ring,
    /\.qualityCard button\.focused,\.qualityCard button:focus\{\n border-color:transparent!important;box-shadow:inset 0 0 0 4px #fff\}/);
  // No outer (non-inset) ring anywhere in the picker rules.
  const picker = ring.slice(ring.indexOf('.qualityOption{'),
    ring.indexOf('/* Cards:'));
  assert.doesNotMatch(picker, /box-shadow:0 0 0/);
  assert.match(ring,
    /\.qualityOption\.on\.focused,\.qualityOption\.on:focus\{background:#3a1626\}/);
  // Cards: ring hugs artwork, not title/meta; no button shadow.
  assert.match(ring,
    /\.poster\.focused,\.poster:focus\{box-shadow:none!important/);
  assert.match(ring,
    /\.poster\.focused \.posterArt,\.poster:focus \.posterArt\{\n box-shadow:0 0 0 4px #fff/);
  // Side rail, player buttons, seek bar, hero, chips, search.
  assert.match(ring, /\.sideBtn\.focused\{box-shadow:inset 0 0 0 3px #fff\}/);
  assert.match(ring,
    /\.playerBtn\.focused,\.playerBtn:focus\{\n border-color:transparent!important;box-shadow:0 0 0 4px #fff\}/);
  assert.match(ring, /\.seekBar\.focused,\.seekBar:focus\{box-shadow:0 0 0 4px #fff\}/);
  assert.match(ring, /\.channelRow\.focused,\.channelRow:focus\{box-shadow:none!important\}/);
  assert.match(ring, /\.chip\.on\.focused,\.chip\.on:focus\{border-color:transparent!important\}/);
});

test('version 0.6.64', () => {
  assert.equal(JSON.parse(read('apps/webos/appinfo.json')).version, '0.6.81');
  assert.match(read('apps/tizen/config.xml'), /version="0\.6\.81"/);
  assert.equal(JSON.parse(read(
    'apps/webos-service/com.kanalisto.app.service/package.json')).version,
    '0.6.81');
});
