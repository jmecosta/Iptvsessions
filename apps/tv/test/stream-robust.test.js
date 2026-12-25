'use strict';
/* 0.6.26 requirement #1: streams must not fail. DAZN sat on
   Reconnecting because a stalled proxy candidate reloaded itself,
   then the watchdog skipped the channel's remaining candidates —
   direct playback was never tried. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '../../..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const P = require(path.join(root, 'apps/webos/js/player.js'));

test('0.6.26 recovery: live never reloads same candidate, never skips channel', () => {
  assert.equal(P.STALL_MS, 10000);
  assert.equal(P.recoveryAction({ started: true, consecutive: 0, reason: 'buffering >10s' }), 'soft');
  assert.equal(P.recoveryAction({ started: true, consecutive: 1, reason: 'buffering >10s' }), 'next-candidate');
  assert.equal(P.recoveryAction({ started: true, consecutive: 0, reason: 'media error' }), 'next-candidate');
  assert.equal(P.recoveryAction({ started: true, consecutive: 0, reason: 'ended' }), 'next-candidate');
  assert.equal(P.recoveryAction({ started: false, consecutive: 0, reason: 'media error' }), 'fail');
  // VOD keeps resume reloads, then next candidate.
  assert.equal(P.recoveryAction({ vod: true, started: true, consecutive: 1, reason: 'buffering >30s' }), 'reload');
  assert.equal(P.recoveryAction({ vod: true, started: true, consecutive: 4, reason: 'buffering >30s' }), 'next-candidate');
  const js = read('apps/webos/js/app.js');
  assert.doesNotMatch(js, /nextVariantIndex\(list,idx/);
  assert.match(js, /action==='next-candidate'/);
});

test('0.6.36 candidate order: probe winner first, proxy fallback', () => {
  const js = read('apps/webos/js/app.js');
  const profile = js.slice(js.indexOf('function profileCandidates'),
    js.indexOf('function fallbackCandidates'));
  const order = ['direct native (', 'proxy native (',
    'direct original native (']
    .map((s) => profile.indexOf(s));
  assert.ok(order.every((i) => i >= 0), 'all live candidates present');
  assert.deepEqual(order, order.slice().sort((a, b) => a - b),
    'direct transformed -> proxy -> direct original, native only');
  const fb = js.slice(js.indexOf('function fallbackCandidates'),
    js.indexOf('function buildAndPlay'));
  assert.ok(fb.indexOf("c.engine==='native'") >= 0 &&
    fb.indexOf("c.engine==='native'") < fb.indexOf("label:'proxy HLS native'"),
    'fallback direct HLS native before proxy');
  // Diagnostics name the candidate being tried.
  assert.match(js, /'Candidate: '\+\(cand\.proxy\?'proxy':'direct'\)/);
});

test('0.6.26 connection limit: old stream freed, probe cache invalidated', () => {
  const js = read('apps/webos/js/app.js');
  const start = js.slice(js.indexOf('function startPlayback'),
    js.indexOf('var variants='));
  assert.match(start, /teardownVideo\(v\);/,
    'previous stream stopped before probe/play');
  // Exhausted candidates re-probe even when the winner was fresh.
  assert.match(js, /if\(probeProfile&&!probeReprobed&&/);
  assert.doesNotMatch(js, /probeProfile&&probeCached&&!probeReprobed/);
  // Fresh probe connection released before playing.
  assert.match(js, /result\.cached\)buildAndPlay\(probeProfile\)/);
  const probe = read('apps/webos-service/com.kanalisto.app.service/lib/stream-probe.js');
  assert.match(probe, /prototype\.invalidate = function/);
  assert.match(probe, /if \(options\.force\) this\.invalidate\(parts\);/);
});

test('0.6.26 proxy: 2 upstream sockets, playlist rewrite variants', async () => {
  const proxySrc = read('apps/webos-service/com.kanalisto.app.service/lib/stream-proxy.js');
  assert.match(proxySrc, /maxSockets: 1/);
  assert.doesNotMatch(proxySrc, /maxSockets: 4/);
  const { StreamProxy } = require(path.join(root,
    'apps/webos-service/com.kanalisto.app.service/lib/stream-proxy.js'));
  const proxy = new StreamProxy();
  await proxy.start();
  try {
    const base = 'http://provider.example/live/u/p/1.m3u8';
    const text = ['#EXTM3U',
      '#EXT-X-KEY:METHOD=AES-128,URI=\'key.bin\'',
      '#EXT-X-MAP:URI="init.m4s"',
      '#EXT-X-STREAM-INF:BANDWIDTH=1', 'variant.m3u8',
      '#EXTINF:6,', 'seg1.ts', '#EXTINF:6,', '/abs/seg2.m4s'].join('\n');
    const out = proxy.rewritePlaylist(text, base);
    const lines = out.split('\n');
    assert.ok(lines.every((l) => !/provider\.example/.test(l) ||
      l.includes('127.0.0.1')), 'no raw provider URL left');
    assert.match(out, /URI="http:\/\/127\.0\.0\.1:\d+\/p\/[a-f0-9]+/);
    assert.match(out, /\.m4s\?u=/, 'm4s segment keeps extension');
    assert.equal(lines.filter((l) => l.includes('/p/')).length, 5);
  } finally { proxy.stop(); }
  // Starfish seamless adaptive playback.
  assert.match(P.sourceType('x.m3u8'), /mediaOption=/);
  const opt = JSON.parse(decodeURI(P.mediaOption('HLS')));
  assert.equal(opt.option.adaptiveStreaming.seamlessPlay, true);
  assert.equal(opt.option.adaptiveStreaming.adaptiveResolution, true);
  const appinfo = JSON.parse(read('apps/webos/appinfo.json'));
  assert.equal(appinfo.version, '0.6.51');
});

test('0.6.26 prefs sync: enforce before search, content-change poll, counters', () => {
  const js = read('apps/webos/js/app.js');
  assert.match(js, /function search\(\)\{enforceCountrySelection\(\);/);
  assert.match(js, /var changed=data\.updatedAt!==prefsUpdatedAt\|\|/);
  assert.match(js, /prefsDiag\.ownerKnown=data\.ownerKnown/);
  assert.match(js, /' shown /);
  const svc = read('backend/src/services/preferences-service.js');
  assert.match(svc, /ownerKnown: !!ownerId/);
  const pwa = read('apps/pwa/index.html');
  assert.match(pwa, /saved\.source/);
});

test('0.6.26 pairing persistence: no demo when configured, pending re-pair', () => {
  const js = read('apps/webos/js/app.js');
  assert.match(js, /kanalistoConfigured/);
  assert.match(js, /pendingInitialRows=kanalistoConfigured\?\[\]:/);
  assert.match(js, /lostDeviceFailures<3/);
  assert.doesNotMatch(js, /function recoverLostDevice\(\)\{[^}]*removeItem\('kanalisto\.deviceId'\)/);
  assert.match(js, /pendingPairing=\{deviceId:data\.deviceId/);
  assert.match(js, /function adoptPendingPairing\(\)/);
  assert.match(js, /Playlist and settings preserved/);
  assert.match(js, /never demo channels mixed with real trending/);
  const svc = read('apps/webos-service/com.kanalisto.app.service/service.js');
  assert.match(svc, /hasCredentials: !!job\.credentials/);
});

test('0.6.47 VOD watchdog never kills playing, proxy fallback fast', () => {
  const now = 1000000;
  /* Stale media error while advancing: healthy. */
  assert.equal(P.stallReason({ vod: true, error: true,
    lastAdvanceAt: now - 1000, bufferingSince: now - 60000 }, now), null);
  assert.equal(P.stallReason({ vod: true, error: true,
    lastAdvanceAt: now - 60000 }, now), 'media error');
  /* One reload, then next candidate (proxy), not 4 reloads. */
  assert.equal(P.recoveryAction({ vod: true, started: true,
    consecutive: 1, reason: 'media error' }), 'reload');
  assert.equal(P.recoveryAction({ vod: true, started: true,
    consecutive: 2, reason: 'media error' }), 'next-candidate');
  const app = fs.readFileSync(path.join(root,
    'apps/webos/js/app.js'), 'utf8');
  assert.match(app, /recoveryStartedAt>45000/);
  assert.match(app, /wdLastAdvanceAt<5000/);
});
