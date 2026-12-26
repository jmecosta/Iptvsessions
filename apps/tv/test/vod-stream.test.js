'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const P = require('../../webos/js/player.js');
const root = path.join(__dirname, '..', '..', '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');

test('0.6.24 VOD watchdog tolerant: 30s, ended is not a stall', () => {
  const now = 1000000;
  assert.equal(P.VOD_STALL_MS, 30000);
  assert.equal(P.MAX_RECOVERIES_VOD, 4);
  // Burst buffering that killed movies at 6s is fine for VOD.
  assert.equal(P.stallReason(
    { vod: true, bufferingSince: now - 20000, lastAdvanceAt: now - 20000 },
    now), null);
  assert.equal(P.stallReason(
    { vod: true, bufferingSince: now - 30001, lastAdvanceAt: now - 60000 }, now),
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
    { bufferingSince: now - 10001, lastAdvanceAt: now - 60000 }, now),
    'buffering >10s');
});

test('0.6.52 VOD proxy file first, direct fallback, resume position', () => {
  const js = read('apps/webos/js/app.js');
  const profile = js.slice(js.indexOf('function profileCandidates'),
    js.indexOf('function fallbackCandidates'));
  const directAt = profile.indexOf("direct file native (");
  const proxyAt = profile.indexOf("proxy file native (");
  assert.ok(proxyAt >= 0 && directAt > proxyAt,
    'proxy file before direct file (headers/buffer/Range-resume)');
  // Live playlist order (0.6.74): proxy first (only it sends the
  // probe-winning UA/Referer), direct fallback.
  assert.ok(profile.indexOf("proxy native (") <
    profile.indexOf("direct native ("));
  const fb = js.slice(js.indexOf('function fallbackCandidates'),
    js.indexOf('function buildAndPlay'));
  assert.ok(fb.indexOf('proxy file native') <
    fb.indexOf('direct file native'), 'fallback proxy before direct');
  // Watchdog knows it is VOD; recovery captures + restores position.
  assert.match(js, /vod:vodPlay,bufferingSince/);
  assert.match(js, /resumeAt=engineTime\(\)/);
  assert.match(js, /v\.onloadedmetadata=function\(\)\{[\s\S]*?v\.currentTime=resumeAt/);
  assert.match(js, /recoveryAction/);
  // Exhausted VOD candidate tries next candidate (direct->proxy),
  // it does not skip the whole variant.
  assert.match(js, /action==='next-candidate'/);
  // Tolerant cover + load timeout for movies.
  assert.match(js, /vodPlay\?10000:2500/);
  assert.match(js, /startTimeout\(vodPlay,progressSeen,cand\.proxy\)/);
  const html = read('apps/webos/index.html');
  assert.match(html, /<video id="video"[^>]*preload="auto"/);
});

test('0.6.24 proxy file: identity encoding, long inactivity, abort EOF', () => {
  const proxy = read(
    'apps/webos-service/com.kanalisto.app.service/lib/stream-proxy.js');
  assert.match(proxy, /Accept-Encoding'\] = 'identity'/);
  assert.match(proxy, /25000/);
  assert.match(proxy, /upstream\.on\('aborted'/);
  assert.match(proxy, /res\.destroy\(\)/);
  assert.match(proxy, /status === 206 && upstreamHeaders\['content-range'\]/);
  assert.match(proxy, /req\.method === 'HEAD' && isFileTarget\(target\)/);
  const appinfo = JSON.parse(read('apps/webos/appinfo.json'));
  assert.equal(appinfo.version, '0.6.74');
});

test('0.6.24 country flags dropdown/chips, code badge fallback', () => {
  const C = require('../../webos/js/country.js');
  assert.equal(C.flag('PT'), '\u{1F1F5}\u{1F1F9}');
  assert.equal(typeof C.supportsFlagEmoji(), 'boolean');
  assert.equal(C.flagOrCode('OTHER'), 'ALL');
  assert.equal(C.flagOrCode(null), 'ALL');
  // All shared copies verbatim.
  const copies = ['apps/webos/js/country.js', 'apps/pwa/js/country.js',
    'apps/webos-service/com.kanalisto.app.service/lib/country.js'].map(read);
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

test('0.6.38 VOD probe uses movie/series path, never live, fast fail', async () => {
  const probeLib = require(
    '../../webos-service/com.kanalisto.app.service/lib/stream-probe.js');
  // Explicit movie path stays movie; labels are literal path styles.
  const movie = probeLib.parseStreamUrl(
    'https://provider.example/movie/demo-user/demo-pass/303.mkv');
  assert.equal(movie.kind, 'movie');
  assert.equal(movie.pathStyle, 'movie');
  const combos = probeLib.candidateCombos(movie, null);
  assert.ok(combos.length <= 16);
  assert.ok(combos.every((c) => c.pathStyle !== 'live'));
  assert.equal(probeLib.buildUrl(movie, combos[0]),
    'https://provider.example/movie/demo-user/demo-pass/303.mkv');
  assert.equal(probeLib.buildUrl(movie, combos[1]),
    'http://provider.example/movie/demo-user/demo-pass/303.mkv');
  // Bare VOD URL + catalogue kind hint: bare original first, then
  // canonical /movie/ — never /live/ (the HTTP 551 screenshot).
  const bare = probeLib.parseStreamUrl(
    'https://provider.example/demo-user/demo-pass/303.mkv', 'movie');
  assert.equal(bare.kind, 'movie');
  assert.equal(bare.pathStyle, 'bare');
  const bareCombos = probeLib.candidateCombos(bare, null);
  assert.equal(probeLib.buildUrl(bare, bareCombos[0]),
    'https://provider.example/demo-user/demo-pass/303.mkv');
  assert.ok(bareCombos.some((c) => c.pathStyle === 'movie'));
  assert.ok(bareCombos.every((c) => c.pathStyle !== 'live'));
  // Prefixed panel path keeps prefix, kind segment not duplicated.
  const prefixed = probeLib.parseStreamUrl(
    'https://provider.example/panel/movie/demo-user/demo-pass/303.mkv');
  assert.equal(prefixed.prefix, '/panel');
  assert.equal(probeLib.buildUrl(prefixed,
    probeLib.candidateCombos(prefixed, null)[0]),
    'https://provider.example/panel/movie/demo-user/demo-pass/303.mkv');
  // Probe actually requests /movie/ and caches pathStyle movie.
  const seen = [];
  const probe = new probeLib.StreamProbe({
    requestSample: async (url) => {
      seen.push(url);
      return { status: 200, contentType: 'video/mp4', kind: 'mp4',
        bytes: 100, redirects: 0, code: 'ok', text: '' };
    } });
  const out = await probe.probe(
    'https://provider.example/demo-user/demo-pass/303.mp4',
    { kind: 'movie' });
  assert.ok(seen[0].includes('/demo-user/demo-pass/303.mp4'));
  assert.ok(!seen.some((u) => u.includes('/live/')));
  assert.equal(out.profile.streamKind, 'movie');
  assert.notEqual(out.profile.pathStyle, 'live');
  assert.equal(out.attempts[0].variant, 'https bare .mp4');
  // Transform: legacy cached VOD profile labelled live is repaired.
  assert.equal(P.transformStreamUrl(
    'https://provider.example/movie/demo-user/demo-pass/303.mkv',
    { scheme: 'http', pathStyle: 'live', ext: '.mkv',
      origExt: '.mkv', streamKind: 'movie' }, 'movie'),
    'http://provider.example/movie/demo-user/demo-pass/303.mkv');
  assert.equal(P.transformStreamUrl(
    'https://provider.example/demo-user/demo-pass/303.mkv',
    { scheme: 'http', pathStyle: 'movie', ext: '.mkv',
      origExt: '.mkv', streamKind: 'movie' }, 'movie'),
    'http://provider.example/movie/demo-user/demo-pass/303.mkv');
  // Fast-fail budgets: no 10s/25s candidates, no ~60s chain.
  assert.equal(P.startTimeout(true, false), 6000);
  assert.equal(P.startTimeout(true, true), 12000);
  assert.equal(P.startBudget(true), 24000);
  const js = read('apps/webos/js/app.js');
  assert.match(js, /startBudget\(vodPlay\)/);
  assert.match(js, /ordered\.slice\(0,vodPlay\?8:12\)/);
  assert.match(js, /\.slice\(0,3\)\.forEach\(function\(fv\)/);
  assert.match(js, /probeStream\(buildStreamUrl\(variants\[0\]\|\|channel\),force,\s*\n\s*channelKind\(channel\)==='movies'\?'movie':/);
  const tvSvc = read('apps/webos/js/tv-service.js');
  assert.match(tvSvc, /kind: kind \|\| undefined \}, 30000\)/);
  assert.match(tvSvc, /'hls' \}, 4000\)/);
});

test('0.6.38 Back hides visible player controls before exiting', () => {
  const js = read('apps/webos/js/app.js');
  const back = js.slice(js.indexOf('function handleBack()'),
    js.indexOf("$('exitStayBtn').onclick"));
  const listAt = back.indexOf('if(channelListOpen)');
  const controlsAt = back.indexOf(
    'if(playerOpen()&&overlayVisible){hidePlayerOverlay();return;}');
  const exitAt = back.indexOf('if(playerOpen()){closePlayer();return;}');
  assert.ok(listAt >= 0 && controlsAt > listAt && exitAt > controlsAt,
    'list, then controls, then exit player');
});
