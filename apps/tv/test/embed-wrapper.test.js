'use strict';
/* YouTube Error 153 (0.6.75): TV local file origin sends no
   Referer, so direct youtube.com/embed iframes are refused. TV
   rewrites embeds at play time to the hosted wrapper
   (/embed/#v=ID — fragment, zero backend metadata), which iframes
   the player with strict-origin referrer. Fake ids only. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..', '..', '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

test('version 0.6.75 / PWA .65', () => {
  assert.equal(JSON.parse(read('apps/webos/appinfo.json')).version, '0.6.75');
  assert.ok(read('apps/pwa/index.html').includes('Kanalisto build 2026.12.26.65'));
});

test('both TVs rewrite YouTube/Twitch embeds to hosted wrapper', () => {
  for (const app of [read('apps/webos/js/app.js'), read('apps/tizen/js/app.js')]) {
    assert.ok(app.includes('function embedWrapperUrl(c)'));
    assert.ok(app.includes("apiBase()+'/embed/#v='+yt[1]"));
    assert.ok(app.includes("apiBase()+'/embed/#channel='+tw[1]"));
    assert.ok(app.includes('referrerpolicy="strict-origin"'));
    // No direct player iframe src left in showEmbed.
    assert.equal(app.includes('String(c.embedUrl).replace'), false);
  }
  assert.equal(read('apps/webos/js/app.js'), read('apps/tizen/js/app.js'));
});

test('wrapper page: strict-origin, validated ids, fragment only', () => {
  const html = read('web/embed/index.html');
  assert.ok(html.includes('<meta name="referrer" content="strict-origin">'));
  assert.ok(html.includes("frame.setAttribute('referrerpolicy', 'strict-origin')"));
  assert.ok(html.includes('https://www.youtube.com/embed/'));
  assert.ok(html.includes('https://player.twitch.tv/?channel='));
  assert.ok(html.includes('location.hash'));
  assert.ok(html.includes('/^[A-Za-z0-9_-]{6,20}$/'));
  // No arbitrary-URL embed parameter.
  assert.equal(html.includes('params.url'), false);
  assert.equal(html.includes('params.src'), false);
});
