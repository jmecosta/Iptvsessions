'use strict';
/* All IPTV channels stopped (0.6.75, SmartOne worked): 0.6.73 cut
   live start timeouts to 4s/7s, gated re-probe on !overBudget so
   a slow first chain failed with no rescue, tried header-less
   direct before the proxy that sends the probe-winning UA/Referer,
   and deferred start on rAF alone. Streams must not fail. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..', '..', '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const P = require(path.join(root, 'apps/webos/js/player.js'));

test('live timeouts: direct reverted, proxy gets real time', () => {
  assert.equal(P.startTimeout(false, false), 5000);
  assert.equal(P.startTimeout(false, true), 10000);
  assert.equal(P.startTimeout(false, false, true), 5000);
  assert.equal(P.startTimeout(false, true, true), 10000);
  assert.equal(P.startBudget(false), 20000);
});

test('both TVs: direct-first fast path restored, rescue chains, background pause', () => {
  for (const app of [read('apps/webos/js/app.js'), read('apps/tizen/js/app.js')]) {
    // Proxy before direct in profile + fallback live chains.
    const prof = app.slice(app.indexOf('function profileCandidates'));
    assert.ok(prof.indexOf("direct(url,'direct native") <
      prof.indexOf("proxy('proxy native"));
    const fb = app.slice(app.indexOf('function fallbackCandidates'));
    assert.ok(fb.indexOf('KanalistoPlayer.isHls(c.url)&&c.engine') <
      fb.indexOf("label:'proxy HLS native'"));
    // Re-probe + fallback never gated on budget; fresh budget each.
    assert.equal(app.includes('!probeReprobed&&!overBudget'), false);
    assert.ok(app.includes('fallbackTried'));
    assert.ok(app.includes('buildAndPlay(null);return;}'));
    assert.ok(app.includes('budgetStartedAt=Date.now()'));
    assert.ok(app.includes('localStorage.removeItem(localProfileKey())'));
    // Synchronous fast start; no deferred rAF start.
    assert.ok(app.includes('startPlayback(c,explicitQuality);'));
    assert.equal(app.includes('deferPlay'), false);
    // Source refresh + snapshot pause during playback.
    assert.ok(app.includes('sourcesRefreshPending=true'));
    assert.ok(app.includes('snapshotPending=true'));
    assert.ok(app.includes('startTimeout(vodPlay,progressSeen,cand.proxy)'));
  }
  assert.equal(read('apps/webos/js/app.js'), read('apps/tizen/js/app.js'));
  assert.equal(read('apps/webos/js/player.js'), read('apps/tizen/js/player.js'));
});
