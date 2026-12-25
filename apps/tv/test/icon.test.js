'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..', '..', '..');
const Icon = require(path.join(root, 'backend/scripts/generate-icons.js'));

test('0.6.13 icon is vector geometry, navy corners, no white fringe', () => {
  for (const [x, y] of [[2, 2], [510, 2], [2, 510], [510, 510]]) {
    assert.deepEqual(Icon.sample(x, y), [7, 11, 20, 255]);
  }
  const svg = Icon.iconSvg();
  assert.match(svg, /viewBox="0 0 512 512"/);
  assert.match(svg, /<rect x="24" y="24" width="464" height="464" rx="104"/);
  assert.equal((svg.match(/<line /g) || []).length, 6);
  assert.doesNotMatch(svg, /<image|base64/);
  const gen = fs.readFileSync(
    path.join(root, 'backend/scripts/generate-icons.js'), 'utf8');
  assert.doesNotMatch(gen, /require\('\.\/icon-source'\)|fillCorners/);
  assert.match(gen, /supersampl/);
});

test('0.6.13 splash uses inline SVG, not scaled 80px bitmap', () => {
  const html = fs.readFileSync(path.join(root, 'apps/webos/index.html'), 'utf8');
  assert.match(html, /<svg class="loadingIcon"[^>]*viewBox="0 0 512 512"/);
  assert.doesNotMatch(html, /<img class="loadingIcon"/);
  const appinfo = JSON.parse(fs.readFileSync(
    path.join(root, 'apps/webos/appinfo.json'), 'utf8'));
  assert.equal(appinfo.version, '0.6.37');
});

test('0.6.13 rendered PNG antialiased (intermediate edge values)', () => {
  const png = Icon.renderIcon(80);
  assert.equal(png.subarray(1, 4).toString(), 'PNG');
  assert.equal(png.readUInt32BE(16), 80);
  assert.equal(png.readUInt32BE(20), 80);
  /* Supersampled edges produce many distinct colours, unlike the
     old nearest-neighbour resize which aliased hard. */
  const zlib = require('node:zlib');
  let off = 8; const idat = [];
  while (off < png.length) {
    const len = png.readUInt32BE(off);
    if (png.toString('ascii', off + 4, off + 8) === 'IDAT') {
      idat.push(png.subarray(off + 8, off + 8 + len));
    }
    off += 12 + len;
  }
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const colours = new Set();
  for (let y = 0; y < 80; y++) {
    for (let x = 0; x < 80; x++) {
      const i = y * (80 * 4 + 1) + 1 + x * 4;
      colours.add(raw.readUInt32BE(i));
    }
  }
  assert.ok(colours.size > 100, `distinct colours ${colours.size}`);
});
