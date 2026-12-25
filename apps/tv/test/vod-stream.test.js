'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const P = require('../../webos/js/player.js');
const root = path.join(__dirname, '..', '..', '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');

test('0.6.23 VOD watchdog tolerant: 30s, ended is not a stall', () => {
  const now = 1000000;
  assert.equal(P.VOD_STALL_MS, 30000);
  assert.equal(P.MAX_RECOVERIES_VOD, 4);
  // Burst buffering that killed movies at 6s is fine for VOD.
  assert.equal(P.stallReason(
    { vod: true, bufferingSince: now - 20000, lastAdvanceAt: now - 20000 },
    now), null);
  assert.equal(P.stallReason(
    { vod: true, bufferingSince: now - 30001, lastAdvanceAt: now }, now),
    'buffering >30s');
  assert.equal(P.stallReason(
    { vod: true, lastAdvanceAt: now - 30001 }, now),
    'currentTime frozen >30s');
  // Natural movie end / next-episode path, not a reconnect.
  assert.equal(P.stallReason({ vod: true, ended: true, lastAdvanceAt: now },
    now), null);
  // Live unchanged.
  assert.equal(P.stallReason({ ended: true, lastAdvanceAt: now }, now),
    'ended');
  assert.equal(P.stallReason(
    { bufferingSince: now - 6001, lastAdvanceAt: now }, now),
    'buffering >6s');
});

test('0.6.23 VOD direct native first, proxy fallback, resume position', () => {
  const js = read('apps/webos/js/app.js');
  const profile = js.slice(js.indexOf('function profileCandidates'),
    js.indexOf('function fallbackCandidates'));
  const directAt = profile.indexOf("direct file native (original)");
  const proxyAt = profile.indexOf("proxy file native (");
  assert.ok(directAt >= 0 && proxyAt > directAt,
    'original direct file before proxy file');
  // Live playlist order untouched: proxy native before direct.
  assert.ok(profile.indexOf("proxy native (") <
    profile.indexOf("direct native ("));
  const fb = js.slice(js.indexOf('function fallbackCandidates'),
    js.indexOf('function buildAndPlay'));
  assert.ok(fb.indexOf('direct file native') <
    fb.indexOf('proxy file native'), 'fallback direct before proxy');
  // Watchdog knows it is VOD; recovery captures + restores position.
  assert.match(js, /vod:vodPlay,bufferingSince/);
  assert.match(js, /resumeAt=v\.currentTime/);
  assert.match(js, /v\.onloadedmetadata=function\(\)\{[\s\S]*?v\.currentTime=resumeAt/);
  assert.match(js, /MAX_RECOVERIES_VOD/);
  // Exhausted VOD candidate tries next candidate (direct->proxy),
  // it does not skip the whole variant.
  assert.match(js, /if\(!vodPlay\)\s*\n\s*idx=KanalistoPlayer\.nextVariantIndex/);
  // Tolerant cover + load timeout for movies.
  assert.match(js, /vodPlay\?10000:2500/);
  assert.match(js, /vodPlay\?30000:15000/);
  const html = read('apps/webos/index.html');
  assert.match(html, /<video id="video"[^>]*preload="auto"/);
});

test('0.6.23 proxy file: identity encoding, long inactivity, abort EOF', () => {
  const proxy = read(
    'apps/webos-service/com.kanalisto.app.service/lib/stream-proxy.js');
  assert.match(proxy, /Accept-Encoding'\] = 'identity'/);
  assert.match(proxy, /120000/);
  assert.match(proxy, /upstream\.on\('aborted'/);
  assert.match(proxy, /res\.destroy\(\)/);
  assert.match(proxy, /status === 206 && upstreamHeaders\['content-range'\]/);
  assert.match(proxy, /req\.method === 'HEAD' && isFileTarget\(target\)/);
  const appinfo = JSON.parse(read('apps/webos/appinfo.json'));
  assert.equal(appinfo.version, '0.6.23');
});

test('0.6.23 country flags dropdown/chips, code badge fallback', () => {
  const C = require('../../webos/js/country.js');
  assert.equal(C.flag('PT'), '\u{1F1F5}\u{1F1F9}');
  assert.equal(typeof C.supportsFlagEmoji(), 'boolean');
  assert.equal(C.flagOrCode('OTHER'), 'ALL');
  assert.equal(C.flagOrCode(null), 'ALL');
  // All shared copies verbatim.
  const copies = ['apps/webos/js/country.js', 'apps/pwa/js/country.js',
    'apps/webos-service/com.kanalisto.app.service/lib/country.js',
    'backend/src/country.js'].map(read);
  assert.ok(copies.every((c) => c === copies[0]));
  assert.match(copies[0], /measureText\(flag\('PT'\)\)/);
  assert.match(copies[0], /pair < single \* 1\.5/);
  // TV dropdown label + chips go through countryBadge -> flag/badge.
  const tv = read('apps/webos/js/app.js');
  assert.match(tv, /supportsFlagEmoji\(\)\)\s*\n\s*return '<span class="countryFlag"/);
  assert.match(tv, /countryBadge\(c\.code\)\+escHtml\(c\.name\)/);
  assert.match(tv, /countryBadge\(current\.code\)\+escHtml\(current\.name\)/);
  assert.match(read('apps/webos/css/style.css'), /\.countryFlag\{/);
  // PWA chips + default-country dropdown + customize fallback.
  const pwa = read('apps/pwa/index.html');
  assert.match(pwa, /countryFlagHtml\(c\.code,c\.flag\)/);
  assert.match(pwa, /flagOrCode\(c\.code\)\+" "\+c\.name\+" \("\+c\.code/);
  assert.match(pwa, /supportsFlagEmoji\(\)\?c\.flag/);
  assert.match(pwa, /\.countryFlag\{/);
});
