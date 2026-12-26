'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..', '..', '..');
const S = require(path.join(root, 'apps/webos/js/stream-url.js'));
const Poster = require(path.join(root, 'apps/webos/js/poster.js'));

test('live Xtream candidates: HLS first, then TS, then no extension', () => {
  const urls = S.candidates('http://provider.example/live/u/p/101.ts')
    .map((c) => c.url);
  assert.deepEqual(urls, [
    'http://provider.example/live/u/p/101.m3u8',
    'http://provider.example/live/u/p/101.ts',
    'http://provider.example/live/u/p/101',
  ]);
  // Already-HLS and extension-less live URLs get the same ordering.
  assert.equal(S.candidates('http://h/live/u/p/1.m3u8')[0].url, 'http://h/live/u/p/1.m3u8');
  assert.equal(S.candidates('http://h/live/u/p/1')[0].url, 'http://h/live/u/p/1.m3u8');
  assert.equal(S.candidates('http://h/live/u/p/1.ts?x=1')[0].url, 'http://h/live/u/p/1.m3u8?x=1');
});

test('candidate MIME types for <source> elements', () => {
  const [hls, ts] = S.candidates('http://h/live/u/p/1.ts');
  assert.equal(hls.type, 'application/vnd.apple.mpegurl');
  assert.equal(ts.type, 'video/mp2t');
  assert.equal(hls.label, 'HLS');
});

test('VOD/series containers untouched', () => {
  assert.deepEqual(S.candidates('http://h/movie/u/p/303.mkv').map((c) => c.url),
    ['http://h/movie/u/p/303.mkv']);
  assert.deepEqual(S.candidates('http://h/series/u/p/404.mp4').map((c) => c.url),
    ['http://h/series/u/p/404.mp4']);
  assert.deepEqual(S.candidates(''), []);
});

test('stream-url + poster modules verbatim across TV/PWA; players use fallback', () => {
  for (const mod of ['stream-url.js', 'poster.js']) {
    const webos = fs.readFileSync(path.join(root, 'apps/webos/js', mod), 'utf8');
    assert.equal(fs.readFileSync(path.join(root, 'apps/tizen/js', mod), 'utf8'), webos, mod);
    if (mod === 'poster.js') {
      assert.equal(fs.readFileSync(path.join(root, 'apps/pwa/js', mod), 'utf8'), webos, mod);
    }
  }
  for (const app of ['apps/webos/js/app.js', 'apps/tizen/js/app.js']) {
    const src = fs.readFileSync(path.join(root, app), 'utf8');
    assert.ok(src.includes('KanalistoStreamUrl.candidates'), app);
    assert.ok(src.includes("createElement('source')"), app);
  }
});

test('poster initials until logo loads, fallback on error, no broken outline', () => {
  const withLogo = Poster.artHtml(
    { name: 'CANAL 11', group: 'PT', logo: 'https://cdn.example/c11.png' }, {});
  assert.ok(withLogo.includes('posterArt hasLogo'));
  assert.ok(withLogo.includes('posterInitials">C1<')); /* until load */
  assert.ok(withLogo.includes("classList.add('loaded')"));
  assert.ok(withLogo.includes("previousElementSibling.style.display='none'"));
  assert.ok(withLogo.includes("classList.remove('hasLogo')")); // error -> fallback
  const noLogo = Poster.artHtml({ name: 'YLE TV1', group: 'FI' }, {});
  assert.ok(!noLogo.includes('hasLogo'));
  assert.ok(noLogo.includes('posterInitials">YT<'));
  for (const css of ['apps/webos/css/style.css', 'apps/tizen/css/style.css', 'apps/pwa/index.html']) {
    assert.ok(fs.readFileSync(path.join(root, css), 'utf8')
      .includes('.posterArt.hasLogo .posterInitials'), css);
  }
});

test('TV Settings + phone account show account/device/catalogue/storage, no credentials', () => {
  const tvHtml = fs.readFileSync(path.join(root, 'apps/webos/index.html'), 'utf8');
  const tvApp = fs.readFileSync(path.join(root, 'apps/webos/js/app.js'), 'utf8');
  assert.ok(tvHtml.includes('id="accountInfo"'));
  assert.ok(tvApp.includes("'/devices/'+deviceId+'/info'"));
  assert.ok(tvApp.includes('Server storage:'));
  assert.ok(tvApp.includes('TV service:'));
  const pwa = fs.readFileSync(path.join(root, 'apps/pwa/index.html'), 'utf8');
  assert.ok(pwa.includes('id="accountInfo"'));
  assert.ok(pwa.includes('refreshAccountInfo'));
  assert.ok(pwa.includes('Server storage:'));
});

test('0.6.2 player: strict non-HEVC first, Starfish mediaOption, diag', () => {
  const P = require(path.join(root, 'apps/webos/js/player.js'));
  const channel = { variantIndex: 0, variants: [
    { name: 'CANAL 11 HEVC', qualityLabel: 'HEVC', hevc: true, playbackRank: 5 },
    { name: 'CANAL 11', qualityLabel: 'SD', hevc: false, playbackRank: 35 },
    { name: 'CANAL 11 HD', qualityLabel: 'HD', hevc: false, playbackRank: 45 },
  ] };
  // Remembered/current HEVC must not jump the queue.
  assert.deepEqual(P.orderVariants(channel, false).map((v) => v.qualityLabel),
    ['HD', 'SD', 'HEVC']);
  // Explicit picker choice may.
  assert.equal(P.orderVariants(channel, true)[0].qualityLabel, 'HEVC');
  // Only-HEVC channel still plays HEVC.
  assert.equal(P.orderVariants({ variants: [channel.variants[0]] }, false)
    .length, 1);
  const type = P.sourceType('http://127.0.0.1:9/p/abc.m3u8?u=x');
  assert.ok(type.startsWith('application/vnd.apple.mpegurl;mediaOption='));
  const opt = JSON.parse(decodeURI(type.split('mediaOption=')[1]));
  assert.equal(opt.mediaTransportType, 'HLS');
  assert.equal(opt.option.adaptiveStreaming.maxWidth, 1920);
  assert.ok(!('drm' in opt.option)); // clear streams: no Widevine block
  assert.match(P.sourceType('http://h/live/u/p/1.ts'), /^video\/mp2t;mediaOption=/);
  assert.match(P.formatProxyDiag(null), /unavailable/);
  assert.match(P.formatProxyDiag({ requests: 0, code: 'prepared' }),
    /not requested proxy yet/);
  assert.match(P.formatProxyDiag({ status: 403, code: 'http_status_403',
    contentType: 'text/plain', requests: 1, playlists: 0, segments: 0,
    bytes: 0 }), /HTTP 403.*http_status_403/);
  assert.match(P.TEST_STREAM_URL, /^https:\/\/test-streams\.mux\.dev\/.+\.m3u8$/);
  const html = fs.readFileSync(path.join(root, 'apps/webos/index.html'), 'utf8');
  const js = fs.readFileSync(path.join(root, 'apps/webos/js/app.js'), 'utf8');
  assert.ok(html.includes('js/player.js'));
  assert.ok(!html.includes('js/vendor/hls.light.min.js')); // native-only 0.6.34
  assert.ok(html.includes('id="testStreamBtn"'));
  assert.ok(!fs.existsSync(path.join(root, 'apps/webos/js/vendor')),
    'unused hls.js vendor removed (0.6.70, see THIRD-PARTY-NOTICES.md)');
  assert.match(js, /proxy HLS native/);
  assert.doesNotMatch(js, /proxy HLS MSE|new Hls\(/);
  assert.match(js, /formatProxyDiag/);
  assert.match(js, /orderVariants\(channel,!!explicitQuality\)/);
});

test('0.6.2 cards: fixed 242x136 geometry home + results, ellipsis', () => {
  for (const cssPath of ['apps/webos/css/style.css', 'apps/tizen/css/style.css']) {
    const css = fs.readFileSync(path.join(root, cssPath), 'utf8');
    assert.ok(css.includes('.poster{width:242px;min-width:242px;max-width:242px'), cssPath);
    assert.ok(css.includes('.posterArt{width:242px;height:136px'), cssPath);
    assert.ok(css.includes('.results{grid-template-columns:repeat(6,242px)'), cssPath);
    assert.ok(css.includes('.results .posterArt{width:242px;height:136px'), cssPath);
    assert.match(css, /\.posterTitle,\.posterMeta\{width:242px[^}]*text-overflow:ellipsis/);
  }
});

test('0.6.2 probe diag formatting + profile transform', () => {
  const P = require(path.join(root, 'apps/webos/js/player.js'));
  assert.match(P.formatUserInfo({ allowedOutputFormats: ['ts'],
    maxConnections: 1, activeCons: 1, status: 'Active', auth: true }),
    /formats ts.*max_conn 1.*active 1/);
  const lines = P.formatProbeAttempts([
    { variant: 'http live .m3u8', ua: 'smartone', headers: 'referer',
      status: 200, kind: 'playlist', contentType: 'application/vnd.apple.mpegurl',
      bytes: 120, redirects: 1, code: 'ok', segmentStatus: 403,
      segmentKind: 'html' },
    { variant: 'http live .ts', ua: 'vlc', headers: 'minimal',
      status: 200, kind: 'ts', contentType: 'video/mp2t', bytes: 376,
      redirects: 0, code: 'ok' },
  ], { scheme: 'http', pathStyle: 'live', ext: '.ts', uaId: 'vlc',
    headerProfile: 'minimal', kind: 'ts' }, false);
  assert.match(lines[0], /Probe winner: http live \.ts · UA vlc/);
  assert.match(lines[1], /seg HTTP 403 html/);
  assert.match(lines[2], /probe 2: http live \.ts UA vlc\/minimal -> HTTP 200 ts/);
  assert.match(P.formatProxyAttempts([
    { kind: 'proxy-ts', ua: 'vlc', headers: 'minimal', status: 403,
      code: 'http_status_403', requests: 1, playlists: 0, segments: 0, bytes: 0 },
  ])[0], /proxy 1: proxy-ts UA vlc\/minimal -> HTTP 403/);
  assert.equal(P.transformStreamUrl('http://h:8080/live/u/p/101.m3u8',
    { scheme: 'https', pathStyle: 'bare', ext: '' }),
    'https://h:8080/u/p/101');
  assert.equal(P.transformStreamUrl('http://h/movie/u/p/303.mkv',
    { scheme: 'https', pathStyle: 'bare', ext: '.ts' }),
    'http://h/movie/u/p/303.mkv');
  const js = fs.readFileSync(path.join(root, 'apps/webos/js/app.js'), 'utf8');
  assert.match(js, /probeStream\(buildStreamUrl/);
  assert.match(js, /formatProbeAttempts/);
  assert.match(js, /formatProxyAttempts/);
  const svc = fs.readFileSync(path.join(root,
    'apps/webos-service/com.kanalisto.app.service/services.json'), 'utf8');
  assert.ok(svc.includes('probeStream'));
});

test('0.6.50 diagnostics off by default, small error only, clean bar', () => {
  const js = fs.readFileSync(path.join(root, 'apps/webos/js/app.js'), 'utf8');
  const html = fs.readFileSync(path.join(root, 'apps/webos/index.html'), 'utf8');
  assert.match(js, /showDiagnostics=localStorage\.getItem\('kanalisto\.showDiagnostics'\)==='1'/);
  assert.match(html, /id="diagnosticsToggle"[^>]*>Diagnostics: off</);
  assert.match(html, /id="streamDiag" class="streamDiag hidden"/);
  assert.match(js, /toggle\('hidden',!el\.textContent\|\|!showDiagnostics\)/);
  assert.doesNotMatch(js, /forceShow/);
  assert.match(js, /\$\('playNote'\)\.textContent='Playback failed \\u2014 try another source';/);
  assert.doesNotMatch(js, /Back returns to channels/);
  assert.doesNotMatch(js, /Probing provider…/);
});

test('0.6.3 player overlay icons auto-hide, no bottom bar/native controls', () => {
  const js = fs.readFileSync(path.join(root, 'apps/webos/js/app.js'), 'utf8');
  const html = fs.readFileSync(path.join(root, 'apps/webos/index.html'), 'utf8');
  const css = fs.readFileSync(path.join(root, 'apps/webos/css/style.css'), 'utf8');
  // No native controls, no bottom bar; SVG icon overlay instead.
  assert.doesNotMatch(html, /<video[^>]*\bcontrols\b/);
  assert.doesNotMatch(html + css, /playerbar/);
  assert.match(html, /id="playerOverlay" class="playerOverlay"/);
  for (const id of ['closePlayer', 'playerPrev', 'playerPlayPause',
    'playerNext', 'playerFav', 'playerQuality']) {
    assert.match(html, new RegExp('id="' + id +
      '" class="focusable playerBtn[^"]*" data-nav-row="player"'));
  }
  assert.equal((html.match(/<svg class="icon"/g) || []).length >= 13, true);
  assert.match(html, /id="iconPause"/);
  assert.match(html, /id="iconPlay" class="hidden"/);
  // Auto-hide after 4s only while actually playing; wake on key/move.
  assert.match(js, /overlayTimer=window\.setTimeout\(function\(\)\{[\s\S]*?\},4000\)/);
  assert.match(js, /!v\.paused&&!v\.ended&&v\.readyState>=3/);
  assert.match(js, /document\.addEventListener\('mousemove'/);
  assert.match(js, /wasHidden&&\(e\.keyCode===13/);
  assert.match(js, /showPlayerOverlay\(focusId\|\|'playerPlayPause'\)/);
  // Actions: back, zap, play/pause, favourite, quality; remote reuses zap.
  assert.match(js, /\$\('closePlayer'\)\.onclick=minimizePlayer;/);
  assert.match(js, /\$\('playerPrev'\)\.onclick=function\(\)\{zapChannel\(-1/);
  assert.match(js, /\$\('playerNext'\)\.onclick=function\(\)\{zapChannel\(1/);
  assert.match(js, /\$\('playerPlayPause'\)\.onclick=togglePlayPause;/);
  assert.match(js, /toggleFavourite\(current\);showPlayerOverlay\('playerFav'\)/);
  assert.match(js, /cmd\.type==='channel_up'\)zapChannel\(1\)/);
  assert.match(js, /e\.keyCode===427/);
  assert.match(js, /e\.keyCode===10252/);
  // Overlay CSS: gradient, circular glass buttons, hidden state.
  assert.match(css, /\.playerOverlay\.overlayHidden\{opacity:0/);
  assert.match(css, /\.playerBtn\{width:104px;height:104px[^}]*border-radius:50%/);
  assert.match(css, /video\{position:absolute;inset:0;width:100vw;height:100vh/);
  const appinfo = JSON.parse(fs.readFileSync(
    path.join(root, 'apps/webos/appinfo.json'), 'utf8'));
  assert.equal(appinfo.version, '0.6.92');
});

test('0.6.5 stream watchdog: stall detect, backoff, next variant', () => {
  const P = require('../../webos/js/player.js');
  const now = 100000;
  // Healthy / user-paused / already-recovering: no recovery.
  assert.equal(P.stallReason({ lastAdvanceAt: now - 1000 }, now), null);
  assert.equal(P.stallReason(
    { userPaused: true, ended: true, lastAdvanceAt: 0 }, now), null);
  assert.equal(P.stallReason(
    { recovering: true, error: true, lastAdvanceAt: 0 }, now), null);
  // Death modes.
  assert.equal(P.stallReason({ ended: true, lastAdvanceAt: now }, now),
    'ended');
  assert.equal(P.stallReason({ error: true, lastAdvanceAt: now - 60000 }, now),
    'media error');
  assert.equal(P.stallReason(
    { bufferingSince: now - 10001, lastAdvanceAt: now - 60000 }, now),
    'buffering >10s');
  assert.equal(P.stallReason(
    { bufferingSince: now - 10000, lastAdvanceAt: now }, now), null);
  assert.equal(P.stallReason({ lastAdvanceAt: now - 10001 }, now),
    'currentTime frozen >10s');
  // Exponential backoff, capped.
  assert.deepEqual([1, 2, 3, 4, 5, 9].map(P.backoffDelay),
    [500, 1000, 2000, 4000, 4000, 4000]);
  assert.equal(P.MAX_RECOVERIES, 2);
  // Exhausted variant: skip its remaining engines, next quality wins.
  const list = [{ variantKey: 'a' }, { variantKey: 'a' },
    { variantKey: 'b' }, { variantKey: 'b' }];
  assert.equal(P.nextVariantIndex(list, 1, 'a'), 2);
  assert.equal(P.nextVariantIndex(list, 3, 'b'), 4);
  // App wiring guards: watchdog, same-variant reload, live edge,
  // clean overlay, recovery count in diagnostics.
  const js = fs.readFileSync(path.join(root, 'apps/webos/js/app.js'), 'utf8');
  assert.match(js, /startWatchdog\(cand,recover/);
  assert.match(js, /KanalistoPlayer\.stallReason\(/);
  assert.match(js, /KanalistoPlayer\.recoveryAction\(/);
  assert.match(js, /action==='next-candidate'/);
  assert.match(js, /refreshProxy\(\)\.then\(function\(fresh\)/);
  assert.match(js, /prep\(cand\.upstream,cand\.profile\|\|null\)/);
  assert.match(js, /v\.oncanplay=function\(\)\{markTiming\('canplayMs'\);noteProgress\(\);\s+if\(isRecovery&&!vodPlay\)seekLiveEdge\(\);/);
  assert.doesNotMatch(js, /activeHls/);
  assert.match(js, /'Watchdog recoveries: '\+recoveries/);
  assert.match(js, /textContent='Reconnecting/);
  assert.doesNotMatch(js, /ev==='waiting'\)showPlayerOverlay/);
  assert.match(js, /if\(ev==='pause'&&userPaused\)showPlayerOverlay\(\)/);
  const appinfo = JSON.parse(fs.readFileSync(
    path.join(root, 'apps/webos/appinfo.json'), 'utf8'));
  assert.equal(appinfo.version, '0.6.92');
});

test('0.6.5 movies/series + topics + nav perf guards', () => {
  const fs = require('node:fs'); const path = require('node:path');
  const app = fs.readFileSync(path.join(__dirname, '../../webos/js/app.js'), 'utf8');
  assert.match(app, /country='All'/);
  assert.match(app, /openEpisodePicker/);
  assert.match(app, /getSeriesInfo/);
  assert.match(app, /refreshPlaylist/);
  assert.match(app, /requestAnimationFrame/);
  assert.match(app, /catalogueIndex\.query\(/);
  assert.match(app, /hiddenTopics/);
  const topics = require('../../webos/js/topics.js');
  assert.equal(topics.topicOf({ group: 'FI: URHEILU', name: 'x' }), 'Sports');
  assert.equal(topics.topicOf({ kind: 'series', group: 'Drama' }), 'Series');
});

test('0.6.7 series file sourceType mediaOption + transform + variants', () => {
  const P = require(path.join(root, 'apps/webos/js/player.js'));
  for (const ext of ['mp4', 'mkv', 'avi', 'mov']) {
    const t = P.sourceType('http://127.0.0.1:9/p/abc.' + ext + '?u=x');
    assert.match(t, /^video\/mp4;mediaOption=/, ext);
    assert.equal(JSON.parse(decodeURI(t.split('mediaOption=')[1]))
      .mediaTransportType, 'URI');
  }
  assert.equal(P.transformStreamUrl('https://h/series/u/p/71.mp4',
    { scheme: 'http', ext: '.mkv', origExt: '.mp4', streamKind: 'series' }),
    'http://h/series/u/p/71.mkv');
  const variants = P.fileUrlVariants('https://h/series/u/p/71.mp4');
  assert.equal(variants[0].url, 'https://h/series/u/p/71.mp4');
  assert.equal(variants[1].url, 'http://h/series/u/p/71.mp4');
  assert.ok(variants.some((v) => v.ext === '.mkv'));
  const js = fs.readFileSync(path.join(root, 'apps/webos/js/app.js'), 'utf8');
  assert.match(js, /proxy file native \(/);
  assert.match(js, /fileUrlVariants/);
});

test('0.6.7 boot loading-only, pair only unpaired, back/exit, sections', () => {
  const html = fs.readFileSync(path.join(root, 'apps/webos/index.html'), 'utf8');
  const js = fs.readFileSync(path.join(root, 'apps/webos/js/app.js'), 'utf8');
  assert.match(html, /id="bootSplash" class="bootSplash"/);
  assert.match(html, /id="view-pair" class="view pairView"/);
  assert.ok(!html.includes('Connecting…'));
  assert.match(js, /hasLocalConfig/);
  assert.match(js, /bootHomeUnavailable/);
  assert.match(js, /function handleBack\(\)/);
  assert.match(js, /playerFullscreen\(\)\)\{minimizePlayer\(\);return;\}/);
  assert.match(js, /exitConfirm/);
  assert.match(js, /popstate/);
  assert.match(js, /freezeFrame/);
  assert.match(js, /seamless resume/);
  // Home rails only, compact rails, empty state.
  assert.match(js, /\['Recent',recentItems\('live'\)\]/);
  assert.match(js, /railCompact/);
  assert.match(js, /kindCounts\(\)\[section\]===0/);
  assert.match(js, /emptyRefreshBtn/);
  // Declutter + perf caps.
  const css = fs.readFileSync(path.join(root, 'apps/webos/css/style.css'), 'utf8');
  assert.match(css, /header \.stats\{display:none\}/);
  assert.match(css, /\.countryRow\{position:absolute/);
  assert.match(js, /filtered\.slice\(win\.start,win\.rendered\)/);
  assert.match(js, /homeRails/);
  assert.match(js, /poolGrid|renderPool/);
});

test('0.6.7 global combine RTP1 across groups/countries', () => {
  const D = require(path.join(root, 'apps/webos/js/channel-display.js'));
  assert.equal(D.cleanName('PT| RTP 1 HD HEVC'), 'RTP 1');
  const out = D.dedupe([
    { name: 'PT| RTP 1', group: 'PT| GENERALISTAS', country: 'PT', kind: 'live',
      streamUrlTemplate: '/live/{username}/{password}/1.m3u8' },
    { name: 'RTP 1 HD', group: 'PT| VODAFONE', country: 'OTHER', kind: 'live',
      streamUrlTemplate: '/live/{username}/{password}/2.m3u8' },
    { name: 'RTP 1 FHD', group: 'Portugal', country: 'PT', kind: 'live',
      streamUrlTemplate: '/live/{username}/{password}/3.m3u8' },
  ]);
  assert.equal(out.length, 1);
  assert.equal(out[0].displayName, 'RTP 1');
  assert.equal(out[0].variants.length, 3);
});
