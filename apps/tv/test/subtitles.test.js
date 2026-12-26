'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..', '..', '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const Subs = require('../../webos/js/subtitles.js');
const svcSubs = require(
  '../../webos-service/com.kanalisto.app.service/lib/subtitles.js');
const xtream = require(
  '../../webos-service/com.kanalisto.app.service/lib/xtream.js');

test('0.6.39 preference: PT default, EN fallback, stored wins, off stays', () => {
  const tracks = [
    { language: 'en', label: 'English' },
    { language: 'es', label: 'Spanish' },
    { language: 'pt', label: 'Portuguese' },
  ];
  assert.equal(Subs.pickPreferred(tracks, 'pt').language, 'pt');
  assert.equal(Subs.pickPreferred(tracks.slice(0, 2), 'pt').language, 'en');
  assert.equal(Subs.pickPreferred(tracks, 'es').language, 'es');
  assert.equal(Subs.pickPreferred(tracks, 'off'), null);
  assert.equal(Subs.pickPreferred([tracks[1]], 'pt'), null);
  assert.deepEqual(Subs.sortTracks(tracks).map((t) => t.language),
    ['pt', 'en', 'es']);
  assert.equal(Subs.langOf('por'), 'pt');
  assert.equal(Subs.langOf('pt-BR'), 'pt');
  assert.equal(Subs.langOf('English'), 'en');
});

test('0.6.39 external parse: shapes, templated credentials, no host leak', () => {
  const creds = { providerBase: 'http://provider.example:8080',
    username: 'demo-user', password: 'demo-pass' };
  const out = svcSubs.parseExternal([
    { language: 'por', url: 'http://provider.example:8080/subs/demo-user/demo-pass/pt.srt' },
    { lang: 'eng', file: '/subs/en.vtt' },
    'https://cdn.example/subs/movie-es.srt',
  ], creds);
  assert.equal(out.length, 3);
  assert.equal(out[0].language, 'pt');
  assert.equal(out[0].urlTemplate, '/subs/{username}/{password}/pt.srt');
  assert.equal(out[1].urlTemplate, '/subs/en.vtt');
  assert.equal(out[2].language, 'es');
  const json = JSON.stringify(out);
  assert.ok(!json.includes('demo-pass'));
  assert.ok(!json.includes('provider.example'));
  const map = svcSubs.fromVodInfo(
    { info: { subtitles: { pt: '/s/pt.srt', en: '/s/en.srt' } } }, creds);
  assert.deepEqual(map.map((t) => t.language), ['pt', 'en']);
});

test('0.6.39 SRT converts to WebVTT, VTT passes through', () => {
  const vtt = svcSubs.srtToVtt(
    '1\n00:00:01,000 --> 00:00:03,500\nOla mundo\n\n' +
    '2\n00:00:04,000 --> 00:00:05,000\nSegunda linha\n');
  assert.match(vtt, /^WEBVTT/);
  assert.match(vtt, /00:00:01\.000 --> 00:00:03\.500/);
  assert.match(vtt, /Ola mundo/);
  assert.equal(svcSubs.srtToVtt('WEBVTT\n\nx'), 'WEBVTT\n\nx');
});

test('0.6.39 episode subtitles parsed, movie info fetched by service', async () => {
  const creds = { providerBase: 'http://provider.example',
    username: 'demo-user', password: 'demo-pass' };
  const eps = xtream.parseEpisodes({ episodes: { 1: [{
    id: 42, episode_num: 1, container_extension: 'mkv',
    info: { subtitles: [{ language: 'pt', url: '/subs/ep-pt.srt' }] },
  }] } }, creds);
  assert.equal(eps[0].subtitles[0].language, 'pt');
  assert.equal(eps[0].subtitles[0].urlTemplate, '/subs/ep-pt.srt');
  const result = await xtream.getVodSubtitles(creds, 7, {
    fetchJson: async (url) => {
      assert.match(url, /action=get_vod_info/);
      assert.match(url, /vod_id=7/);
      return { info: { subtitles: [
        { language: 'en', url: '/subs/en.srt' }] } };
    },
  });
  assert.equal(result.subtitles[0].language, 'en');
});

test('0.6.39 picker wiring: embedded+external, auto PT/EN, Back focus', () => {
  const app = read('apps/webos/js/app.js');
  const html = read('apps/webos/index.html');
  assert.match(html, /js\/subtitles\.js/);
  assert.match(app, /function openSubtitlePicker\(\)/);
  assert.match(app, /t\.external\?'External':'Embedded'/);
  assert.match(app, /pickPreferred\(\s*subtitleTracks\(\),subtitlePref\(\)\)/);
  assert.match(app, /kanalisto\.subtitleLang/);
  assert.match(app, /subtitleSidecars\(ref\)/);
  assert.match(app, /subtitleTextOf\(t\.urlTemplate\)/);
  assert.match(app, /data-kanalisto-external/);
  assert.match(app, /pickerMode==='subs'\?'playerSubs'/);
  assert.match(app, /\$\('playerSubs'\)\.classList\.toggle\('hidden',!vod\)/);
  const svc = read('apps/webos-service/com.kanalisto.app.service/service.js');
  assert.match(svc, /register\('getSubtitles'/);
  assert.match(svc, /register\('getSubtitleText'/);
});

test('0.6.40 labels: bare codes/generic read as language, PT accents', () => {
  assert.equal(Subs.langOf('Português'), 'pt');
  assert.equal(Subs.labelOf({ language: 'pt', label: 'pt' }), 'Portuguese');
  assert.equal(Subs.labelOf({ language: 'en', label: 'Subs 1' }), 'English');
  assert.equal(Subs.labelOf({ language: 'pt', label: 'Portuguese forced' }),
    'Portuguese forced');
  assert.equal(svcSubs.langOf('Português (BR)'), 'pt');
  /* get_vod_info spots merge instead of first-nonempty winning. */
  const creds = { providerBase: 'http://provider.example',
    username: 'demo-user', password: 'demo-pass' };
  const merged = svcSubs.fromVodInfo({
    subtitles: [{ language: 'en', url: '/s/en.srt' }],
    info: { subtitles: [{ language: 'pt', url: '/s/pt.srt' },
      { language: 'en', url: '/s/en.srt' }] },
  }, creds);
  assert.deepEqual(merged.map((t) => t.language), ['en', 'pt']);
  /* Singular episode subtitle field shape. */
  const eps = xtream.parseEpisodes({ episodes: { 1: [{
    id: 9, episode_num: 1, container_extension: 'mkv',
    info: { subtitle: [{ language: 'pt', url: '/subs/ep-pt.srt' }] },
  }] } }, creds);
  assert.equal(eps[0].subtitles[0].language, 'pt');
});

test('0.6.40 picker/default survive late tracks and fetch races', () => {
  const app = read('apps/webos/js/app.js');
  /* Embedded tracks appearing after loadedmetadata auto-apply. */
  assert.match(app, /'loadeddata','canplay'/);
  assert.match(app, /textTracks\.addEventListener\('addtrack'/);
  /* Chosen embedded track re-shown after candidate teardown. */
  assert.match(app, /cur\.track\.mode!=='showing'/);
  /* Empty get_vod_info never erases known sidecars; picker
     opened before the fetch landed refreshes with the list. */
  assert.match(app, /mergeSubtitleTracks\(\(r&&r\.subtitles\)\|\|\[\],forChannel\)/);
  assert.match(app, /pickerMode==='subs'&&/);
  /* Default preference still PT, picker always visible for VOD. */
  assert.match(app, /getItem\('kanalisto\.subtitleLang'\)\|\|'pt'/);
  assert.match(app, /\$\('playerSubs'\)\.classList\.toggle\('hidden',!vod\)/);
});

test('0.6.40 CC badge only when subtitles known, learned on open', () => {
  const Poster = require('../../webos/js/poster.js');
  const movie = { name: 'Harbour Lights (2026)', kind: 'movie',
    group: 'Drama', streamUrlTemplate: '/movie/{username}/{password}/1.mkv' };
  assert.match(Poster.cardHtml(movie, { cc: true }), /ccBadge[^>]*>CC</);
  assert.doesNotMatch(Poster.cardHtml(movie, {}), /ccBadge/);
  assert.doesNotMatch(Poster.cardHtml(movie, { cc: false }), /ccBadge/);
  /* Verbatim poster copies stay identical. */
  const poster = read('apps/webos/js/poster.js');
  assert.equal(read('apps/tizen/js/poster.js'), poster);
  assert.equal(read('apps/pwa/js/poster.js'), poster);
  const app = read('apps/webos/js/app.js');
  /* Known = catalogue row/variant subtitles or learned cache;
     live never badges, unknown never guesses. */
  assert.match(app, /function hasKnownSubtitles\(c\)/);
  assert.match(app, /channelKind\(c\)==='live'\)return false/);
  assert.match(app, /v\.subtitles&&v\.subtitles\.length/);
  assert.match(app, /kanalisto\.subtitleKnown/);
  /* Cards in rails pass cc; pool grid/results bind cc in poolBind. */
  assert.equal((app.match(/cc:hasKnownSubtitles\(/g) || []).length, 1);
  assert.match(app, /hasKnownSubtitles\(c\)\s*\n?\s*\?' <b class="ccBadge"/);
  /* Learned on open/detail: movie info, episode list, playback. */
  assert.match(app, /markSubtitlesKnown\(forChannel\)/);
  assert.match(app, /ep\.subtitles&&ep\.subtitles\.length/);
  assert.match(app, /subtitleTracks\(\)\.length\)markSubtitlesKnown\(current\)/);
});

test('0.6.46 own cue renderer: parse VTT/SRT, cues at time, clean text', () => {
  const cues = Subs.parseCues('WEBVTT\n\nNOTE ignore\n\n1\n' +
    '00:00:01.000 --> 00:00:03.500 align:center\n' +
    '<i>Hello</i> &amp; bye\nsecond line\n\n' +
    '00:04,500 --> 00:06,000\nNext cue\n\n' +
    'bad --> block\nnope\n');
  assert.equal(cues.length, 2);
  assert.deepEqual(cues[0], { start: 1, end: 3.5,
    text: 'Hello & bye\nsecond line' });
  assert.deepEqual(Subs.cuesAt(cues, 2), ['Hello & bye\nsecond line']);
  assert.deepEqual(Subs.cuesAt(cues, 3.5), []);
  assert.deepEqual(Subs.cuesAt(cues, 5), ['Next cue']);
  assert.equal(Subs.cleanCueText('<b>A</b> &lt;B&gt;'), 'A <B>');
});

test('0.6.46 detected track paints via overlay, native showing', () => {
  const app = read('apps/webos/js/app.js');
  const html = read('apps/webos/index.html');
  const css = read('apps/webos/css/style.css');
  assert.match(html, /id="subtitleCue" class="subtitleCue hidden"/);
  assert.match(css, /\.subtitleCue\{[^}]*pointer-events:none/);
  /* External/demux VTT parsed and drawn by us; Blob track hidden
     so a firmware that does paint cannot double-render. */
  assert.match(app, /parseCues\(vtt\)/);
  assert.match(app, /el\.track\.mode='hidden'/);
  /* Embedded native track stays showing (hidden unloads cues on
     webOS); empty activeCues falls back to scanning cues. */
  assert.match(app, /t\.track\.mode='showing'/);
  assert.match(app, /activeCues\.length/);
  assert.match(app, /:cur\.track\.cues/);
  assert.match(app, /window\.setInterval\(updateSubtitleCue,200\)/);
  assert.match(app, /updateSubtitleCue\(\);saveResumePosition/);
  /* Off/close/reset stop the renderer; empty track is honest. */
  assert.match(app, /stopSubtitleRenderer\(\);clearExternalTrackEl/);
  assert.match(app, /Subtitle track is empty/);
  /* Active label follows the chosen key, not native mode. */
  assert.match(app, /active:subKey\(t\)===activeSubKey/);
});

test('0.6.46 Back from movie restores exact grid scroll/focus', () => {
  const app = read('apps/webos/js/app.js');
  /* Snapshot before play from card, quality and episode picks. */
  assert.match(app, /captureBrowseState\(c\);play\(c\)/);
  assert.match(app, /var c=qualityChannel;captureBrowseState\(c\);/);
  assert.match(app, /captureBrowseState\(c\);closeQualityPicker\(\);playEpisode/);
  /* Snapshot carries focus, virtual grid window and scrolls. */
  assert.match(app, /gridStart:gridStart,focusId:focusId/);
  assert.match(app, /homeTop:.*scrollTop/);
  assert.match(app, /resultsTop:.*scrollTop/);
  assert.match(app, /cardDy:rect&&srect\?rect\.top-srect\.top:null/);
  /* Restore compensates layout shift (Recent rail) then refocuses
     the same card; fallback only when no snapshot/section changed. */
  assert.match(app, /scroller\.scrollTop\+= \(rect\.top-srect\.top\)-snap\.cardDy/);
  assert.match(app, /refreshNav\(el\?el\.getAttribute\('data-focus-id'\):snap\.focusId\)/);
  assert.match(app, /if\(!restoreBrowseState\(\)\)\{search\(\);refreshNav\(homeFocusId\(\)\);\}/);
  /* Zap/next-episode inside the player never overwrites snapshot. */
  assert.match(app, /if\(playerOpen\(\)&&browseSnapshot\)return;/);
  assert.equal(JSON.parse(read('apps/webos/appinfo.json')).version, '0.6.97');
});

test('0.6.46 visible test cue + diagnostics count/first/nearest', () => {
  const cues = Subs.parseCues('WEBVTT\n\n' +
    '00:00:10.000 --> 00:00:12.000\nHello\n\n' +
    '00:01:00.000 --> 00:01:03.000\nLater\n');
  assert.deepEqual(Subs.cueStats(cues, 11),
    { count: 2, first: 10, last: 63, active: 1, nearest: 0, time: 11 });
  assert.equal(Subs.cueStats(cues, 30).nearest, 18);
  assert.equal(Subs.formatClock(3661), '1:01:01');
  const app = read('apps/webos/js/app.js');
  const css = read('apps/webos/css/style.css');
  assert.match(app, /Subtitles on · /);
  assert.match(app, /subtitleTestUntil=Date\.now\(\)\+4000/);
  assert.match(app, /function subtitleDiagLine\(\)/);
  assert.match(app, /tracks .*cues /);
  /* Cue layer above controls gradient/diag/list, below picker. */
  assert.match(css, /\.subtitleCue\{[^}]*z-index:14/);
  /* Scan Luna-first + stable-gated + retried (0.6.50): no
     connection clash at open. */
  assert.match(app, /startDemuxScan/);
  assert.match(app, /queued-stable/);
  assert.match(app, /scanAttempt<2/);
  assert.match(app, /subtitleDiagLine\(\)/);
});
