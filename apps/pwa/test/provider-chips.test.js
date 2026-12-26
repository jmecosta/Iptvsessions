'use strict';
/* 0.6.93 reports: "Now we dont even open twitch anymore" (device
   code left only an Approve link; click must open Twitch) and
   "no plex anywhere in the app" (411 Plex rows in Customize,
   buried under playlist titles with no provider filter). */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..', '..', '..');
const html = fs.readFileSync(path.join(root, 'apps/pwa/index.html'), 'utf8');
const tv = fs.readFileSync(path.join(root, 'apps/webos/js/app.js'), 'utf8');
const tizen = fs.readFileSync(path.join(root, 'apps/tizen/js/app.js'), 'utf8');

test('Connect Twitch opens Twitch in the click gesture', () => {
  assert.ok(html.includes('window.open("about:blank", "_blank")'));
  assert.ok(html.includes('approveWin.location.href = verifyUrl'));
  assert.ok(html.includes('await connectTwitch(approveWin)'));
  // unpaired verdict is visible on any tab, not buried in the form
  assert.ok(html.includes('showVerdict("Sign in and pair your TV first'));
});

test('phone App has provider chips filtering to Plex/Twitch/etc', () => {
  assert.ok(html.includes('id="sourceChips"'));
  assert.ok(html.includes('function renderSourceChips()'));
  assert.ok(html.includes('providerOf(c)!==activeProvider'));
  assert.ok(html.includes('activeProvider==="all"'));
});

test('TV groups include provider chips and predicate matches them', () => {
  assert.ok(tv.includes('Provider chips (0.6.93)'));
  assert.ok(tv.includes('(SOURCE_LABELS[c.sourceType]||c.sourceType)===group'));
  assert.equal(tv, tizen);
});

test('legacy merged source variants prune for every provider', () => {
  assert.ok(tv.includes('if(v.sourceType&&window.KanalistoDisplay&&display&&'));
  assert.ok(!tv.includes("v.sourceType==='twitch'||v.sourceType==='youtube'"));
});
