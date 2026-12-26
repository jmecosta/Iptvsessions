'use strict';
/* Sending sources must be obvious: Pair/Remote tab highlighted with a
   spinner on phone + TV, professional pair icon (no emoji/crude rect). */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..', '..', '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

test('phone Pair/Remote tab busy spinner while sending sources/playlist', () => {
  const pwa = read('apps/pwa/index.html');
  assert.match(pwa, /id="remoteTabBtn"/);
  assert.match(pwa, /class="busyBadge"/);
  assert.match(pwa, /id="pairBusy"[^>]*role="status"/);
  assert.match(pwa, /function setPairBusy\(delta, label\)/);
  assert.match(pwa, /tab\.classList\.toggle\("busy", busy\)/);
  assert.match(pwa, /card\.classList\.toggle\("busy", busy\)/);
  /* Both send paths raise and always clear busy (finally). */
  assert.match(pwa, /setPairBusy\(1, "Sending playlist to TV/);
  assert.match(pwa, /setPairBusy\(1, configs\.length > 1/);
  assert.equal((pwa.match(/setPairBusy\(-1\)/g) || []).length, 2);
  /* Professional SVG pair icon, no TV emoji. */
  assert.match(pwa, /class="pairIcon" viewBox="0 0 24 24" fill="none" stroke="currentColor"/);
  assert.doesNotMatch(pwa, /📺/);
});

test('TV Pair tab busy spinner + professional icon both platforms', () => {
  for (const app of ['webos', 'tizen']) {
    const html = read('apps/' + app + '/index.html');
    const css = read('apps/' + app + '/css/style.css');
    const js = read('apps/' + app + '/js/app.js');
    assert.match(html, /class="icon pairIcon" viewBox="0 0 24 24" fill="none" stroke="currentColor"/, app);
    assert.doesNotMatch(html, /M7 2h10v20H7z/, app + ' crude pair rect gone');
    assert.match(css, /\.sideBtn\.busy::after\{[^}]*animation:pairSpin/, app);
    assert.match(css, /\.pairSpinner\{[^}]*animation:pairSpin/, app);
    assert.match(js, /function setPairStatus\(text,busy\)/, app);
    assert.match(js, /pairBtn\.classList\.toggle\('busy',!!busy\)/, app);
    assert.match(js, /Receiving sources from your phone/, app);
    assert.match(js, /aria-busy/, app);
  }
});

test('success overrides stale playlist error phone + TV', () => {
  const pwa = read('apps/pwa/index.html');
  assert.match(pwa, /function markPlaylistSuccess\(channelCount\)/);
  assert.match(pwa, /if\(snapshotTotal>0\) markPlaylistSuccess\(snapshotTotal\)/);
  assert.match(pwa, /checking if channels arrived/);
  assert.match(pwa, /Date\.now\(\) - errorSince < 30000/);
  for (const app of ['webos', 'tizen']) {
    const js = read('apps/' + app + '/js/app.js');
    assert.match(js, /Channels arrived despite the error: success wins/, app);
    assert.match(js, /catalogue\.length>250/, app);
  }
  const backend = read('backend/src/services/onboarding-service.js');
  assert.match(backend, /if \(device\.onboardingStatus === 'ready'\) return this\.status\(deviceId\)/);
});
