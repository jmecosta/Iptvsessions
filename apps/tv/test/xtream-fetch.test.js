'use strict';
/* Browser Xtream client (apps/webos/js/xtream-fetch.js, identical copy
   in apps/tizen/js/): fake fetch only, fake credentials/host. Stored
   metadata must carry {username}/{password} templates and never the
   real username, password or provider hostname. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..', '..', '..');

/* Load playlist-fetch first, as the TV apps do, so KanalistoXtream
   reuses its exported stripCredentials/toPathTemplate helpers. */
require('../../webos/js/playlist-fetch.js');
const Xtream = require('../../webos/js/xtream-fetch.js');

const CREDS = { providerBase: 'http://provider.example:8080',
  username: 'demo-user', password: 'demo-pass' };

function jsonRes(body, status) {
  return { ok: !status || (status >= 200 && status < 300),
    status: status || 200,
    text: () => Promise.resolve(
      typeof body === 'string' ? body : JSON.stringify(body)) };
}

/* Fake fetch routing on the player_api.php action; records calls.
   Handlers keyed by action ('' = auth); a handler may return a
   response, throw, or reject. Non-API URLs go to handlers.__url. */
function fakeFetch(handlers, calls) {
  return (url, opts) => {
    calls.push({ url, opts });
    let action = null;
    try { action = new URL(url).searchParams.get('action') || ''; }
    catch (e) { /* falls through to __url */ }
    const handler = url.includes('/player_api.php')
      ? handlers[action] : handlers.__url;
    if (!handler)
      return Promise.reject(new Error('unexpected fetch: ' + url));
    return Promise.resolve().then(() => handler(url, opts));
  };
}

function assertNoSecrets(value, label) {
  const json = typeof value === 'string' ? value : JSON.stringify(value);
  assert.ok(!json.includes('demo-user'), label + ' leaks username');
  assert.ok(!json.includes('demo-pass'), label + ' leaks password');
  assert.ok(!json.includes('provider.example'), label + ' leaks host');
}

test('webos and tizen xtream-fetch copies are identical', () => {
  const webos = fs.readFileSync(
    path.join(root, 'apps/webos/js/xtream-fetch.js'), 'utf8');
  const tizen = fs.readFileSync(
    path.join(root, 'apps/tizen/js/xtream-fetch.js'), 'utf8');
  assert.equal(tizen, webos);
  assert.equal(globalThis.KanalistoXtream, Xtream);
});

test('apiUrl builds player_api.php URL with encoded credentials', () => {
  assert.equal(
    Xtream.apiUrl('http://provider.example:8080/', 'demo-user', 'demo-pass'),
    'http://provider.example:8080/player_api.php' +
    '?username=demo-user&password=demo-pass');
  assert.equal(
    Xtream.apiUrl(CREDS.providerBase, 'demo-user', 'demo-pass',
      'get_series_info', { series_id: 42 }),
    'http://provider.example:8080/player_api.php' +
    '?username=demo-user&password=demo-pass' +
    '&action=get_series_info&series_id=42');
});

test('auth failure rejects http_status_401 without leaking secrets', async () => {
  const calls = [];
  const fetchImpl = fakeFetch({
    '': () => jsonRes({ user_info: { auth: 0 } }),
  }, calls);
  await assert.rejects(
    Xtream.loadCatalogue(CREDS, { fetchImpl }),
    (err) => {
      assert.equal(err.code, 'http_status_401');
      assertNoSecrets(err.message, 'auth error');
      return true;
    });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].opts.credentials, 'omit');
});

test('missing credentials reject invalid_url before any fetch', async () => {
  let fetched = false;
  await assert.rejects(
    Xtream.loadCatalogue({ providerBase: CREDS.providerBase },
      { fetchImpl: () => { fetched = true; } }),
    (err) => err.code === 'invalid_url');
  assert.equal(fetched, false);
});

const CATALOGUE = {
  '': () => jsonRes({ user_info: { auth: 1 } }),
  get_live_categories: () => jsonRes([
    { category_id: '1', category_name: 'News' }]),
  get_live_streams: () => jsonRes([
    { stream_id: 101, name: 'Channel One', category_id: '1',
      epg_channel_id: 'one.example',
      stream_icon: 'http://provider.example:8080/logos/demo-user/demo-pass/one.png' },
    { stream_id: 102, name: 'Channel Two', category_id: '9',
      stream_icon: '/logos/two.png' },
  ]),
  get_vod_categories: () => jsonRes([
    { category_id: '2', category_name: 'Drama' }]),
  get_vod_streams: () => jsonRes([
    { stream_id: 201, name: 'Movie One', category_id: '2',
      container_extension: 'mkv', cover: 'images/movie-one.jpg' },
  ]),
  get_series_categories: () => jsonRes([
    { category_id: '3', category_name: 'Comedy' }]),
  get_series: () => jsonRes([
    { series_id: 301, name: 'Series One', category_id: '3',
      cover: '//cdn.example/posters/series-one.jpg' },
  ]),
};

test('loadCatalogue maps live/vod/series to credential-free templates', async () => {
  const calls = [], stages = [];
  const out = await Xtream.loadCatalogue(CREDS, {
    fetchImpl: fakeFetch(CATALOGUE, calls),
    onStage: (stage, count) => stages.push([stage, count]),
  });
  assert.deepEqual(stages, [
    ['xtream_auth', 0], ['xtream_live', 0],
    ['xtream_vod', 2], ['xtream_series', 3],
  ]);
  assert.deepEqual(out.counts, { live: 2, vod: 1, series: 1 });
  assert.deepEqual(out.errors, {});
  assert.deepEqual(out.channels.map((c) => c.streamUrlTemplate), [
    '/live/{username}/{password}/101.m3u8',
    '/live/{username}/{password}/102.m3u8',
    '/movie/{username}/{password}/201.mkv',
    '/series/{username}/{password}/301.mp4',
  ]);
  assert.deepEqual(out.channels.map((c) => [c.kind, c.refId, c.group]), [
    ['live', '101', 'News'],
    ['live', '102', 'Live'],
    ['movie', '201', 'Drama'],
    ['series', '301', 'Comedy'],
  ]);
  assert.equal(out.channels[0].tvgId, 'one.example');
  assert.equal(out.channels[0].logoPathTemplate,
    '/logos/{username}/{password}/one.png');
  assert.equal(out.channels[1].logoPathTemplate, '/logos/two.png');
  assert.equal(out.channels[2].logoPathTemplate, '/images/movie-one.jpg');
  assert.equal(out.channels[3].logoPathTemplate,
    '/posters/series-one.jpg');
  /* Uploadable metadata: templates only, no real user/pass/host. */
  assertNoSecrets(out.channels, 'channels JSON');
  /* localLogos stay on the TV and keep the full playable logo URL. */
  assert.equal(out.localLogos['channel one|news'],
    'http://provider.example:8080/logos/demo-user/demo-pass/one.png');
  assert.equal(out.localLogos['series one|comedy'],
    'http://cdn.example/posters/series-one.jpg');
  assert.ok(calls.every((c) => c.opts.credentials === 'omit'));
});

test('loadCatalogue honours caps', async () => {
  const out = await Xtream.loadCatalogue(CREDS, {
    fetchImpl: fakeFetch(CATALOGUE, []),
    caps: { live: 1 }, /* partial caps merge over the defaults */
  });
  assert.deepEqual(out.counts, { live: 1, vod: 1, series: 1 });
  assert.deepEqual(Xtream.CAPS, { live: 30000, vod: 20000, series: 10000 });
});

test('vod failure is non-fatal, retried, and reported by safe code', async () => {
  const calls = [];
  const handlers = Object.assign({}, CATALOGUE, {
    /* Error text carries the URL: it must never reach errors/messages. */
    get_vod_streams: (url) => { throw new Error('CORS blocked ' + url); },
    get_series: () => jsonRes([]),
  });
  const out = await Xtream.loadCatalogue(CREDS,
    { fetchImpl: fakeFetch(handlers, calls) });
  assert.deepEqual(out.counts, { live: 2, vod: 0, series: 0 });
  assert.equal(out.errors.vod, 'network');
  assert.equal(out.errors.series, 'empty');
  assertNoSecrets(out.errors, 'errors');
  /* Whole-list attempt + one retry + per-category fallback. */
  const vodCalls = calls.filter((c) => c.url.includes('get_vod_streams'));
  assert.equal(vodCalls.length, 3);
  assert.ok(vodCalls[2].url.includes('category_id=2'));
});

test('getSeriesInfo returns sorted episodes with sidecar templates', async () => {
  const calls = [];
  const fetchImpl = fakeFetch({
    get_series_info: () => jsonRes({ episodes: {
      1: [
        { id: 902, episode_num: 2, season: 1, title: 'Second',
          container_extension: 'mkv' },
        { id: 901, episode_num: 1, season: 1, title: 'First',
          info: { subtitles: [
            { language: 'por',
              url: 'http://provider.example:8080/subs/demo-user/demo-pass/s01e01-pt.srt' },
            'https://cdn.example/subs/s01e01-en.srt',
          ] } },
      ],
      2: [{ stream_id: 1001, episode_num: 1, title: 'Return' }],
    } }),
  }, calls);
  const out = await Xtream.getSeriesInfo(CREDS, 301, { fetchImpl });
  assert.equal(out.seriesId, '301');
  assert.ok(calls[0].url.includes('action=get_series_info&series_id=301'));
  assert.deepEqual(out.episodes.map((e) => [
    e.season, e.episode, e.title, e.streamUrlTemplate]), [
    [1, 1, 'First', '/series/{username}/{password}/901.mp4'],
    [1, 2, 'Second', '/series/{username}/{password}/902.mkv'],
    [2, 1, 'Return', '/series/{username}/{password}/1001.mp4'],
  ]);
  assert.deepEqual(out.episodes[0].subtitles, [
    { language: 'pt', label: 'Portuguese',
      urlTemplate: '/subs/{username}/{password}/s01e01-pt.srt',
      external: true },
    { language: 'en', label: 'English',
      urlTemplate: 'https://cdn.example/subs/s01e01-en.srt',
      external: true },
  ]);
  assertNoSecrets(out.episodes, 'episodes JSON');
});

test('parseEpisodes works without playlist-fetch helpers loaded', () => {
  const saved = globalThis.KanalistoPlaylistFetch;
  delete globalThis.KanalistoPlaylistFetch;
  try {
    const episodes = Xtream.parseEpisodes({ episodes: [[
      { id: 7, episode_num: 1,
        subtitles: [{ lang: 'eng',
          url: 'http://provider.example:8080/s/demo-user/demo-pass/en.srt' }] },
    ]] }, CREDS);
    assert.equal(episodes[0].subtitles[0].urlTemplate,
      '/s/{username}/{password}/en.srt');
    assertNoSecrets(episodes, 'fallback episodes JSON');
  } finally {
    globalThis.KanalistoPlaylistFetch = saved;
  }
});

test('getVodSubtitles normalises get_vod_info sidecars', async () => {
  const fetchImpl = fakeFetch({
    get_vod_info: () => jsonRes({ info: { subtitles: {
      pt: '/subs/movie-pt.srt',
      en: 'http://provider.example:8080/subs/demo-user/demo-pass/movie-en.srt',
    } } }),
  }, []);
  const out = await Xtream.getVodSubtitles(CREDS, 201, { fetchImpl });
  assert.equal(out.vodId, '201');
  assert.deepEqual(out.subtitles.map((s) => [s.language, s.urlTemplate]), [
    ['pt', '/subs/movie-pt.srt'],
    ['en', '/subs/{username}/{password}/movie-en.srt'],
  ]);
  assertNoSecrets(out.subtitles, 'vod subtitles JSON');
});

test('fetchSubtitleText rebuilds URL on TV and converts SRT to VTT', async () => {
  const calls = [];
  const fetchImpl = fakeFetch({
    __url: () => jsonRes(
      '1\n00:00:01,000 --> 00:00:03,500\nOla mundo\n\n' +
      '2\n00:00:04,000 --> 00:00:05,000 X1:10 X2:600\nSegunda linha\n'),
  }, calls);
  const out = await Xtream.fetchSubtitleText(
    '/subs/{username}/{password}/pt.srt', CREDS, { fetchImpl });
  assert.equal(calls[0].url,
    'http://provider.example:8080/subs/demo-user/demo-pass/pt.srt');
  assert.equal(calls[0].opts.credentials, 'omit');
  assert.match(out.vtt, /^WEBVTT\n/);
  assert.match(out.vtt, /00:00:01\.000 --> 00:00:03\.500\nOla mundo/);
  assert.match(out.vtt, /00:00:04\.000 --> 00:00:05\.000\nSegunda linha/);
  assert.ok(!out.vtt.includes('X1:'));
});

test('fetchSubtitleText converts ASS sidecars and passes VTT through', async () => {
  const ass = [
    '[Script Info]', 'Title: Sample', '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    'Dialogue: 0,0:00:01.00,0:00:03.50,Default,,0,0,0,,{\\an8}Hello, world\\Nsecond line',
    'Dialogue: 0,0:01:04.25,0:01:06.00,Default,,0,0,0,,Bye\\hnow',
  ].join('\n');
  const fetchImpl = fakeFetch({ __url: () => jsonRes(ass) }, []);
  const out = await Xtream.fetchSubtitleText(
    'https://cdn.example/subs/movie-en.ass', CREDS, { fetchImpl });
  assert.match(out.vtt, /^WEBVTT\n/);
  assert.match(out.vtt,
    /00:00:01\.000 --> 00:00:03\.500\nHello, world\nsecond line/);
  assert.match(out.vtt, /00:01:04\.250 --> 00:01:06\.000\nBye now/);

  const vttFetch = fakeFetch(
    { __url: () => jsonRes('WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHi\n') },
    []);
  const passthrough = await Xtream.fetchSubtitleText(
    '/subs/en.vtt', CREDS, { fetchImpl: vttFetch });
  assert.equal(passthrough.vtt,
    'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHi\n');
  assert.equal(Xtream.srtToVtt('WEBVTT\n\nx'), 'WEBVTT\n\nx');
});

test('network and HTTP errors carry safe codes, never the URL', async () => {
  const rejecting = (url) => Promise.reject(new Error('failed ' + url));
  await assert.rejects(
    Xtream.getSeriesInfo(CREDS, 301, { fetchImpl: rejecting }),
    (err) => {
      assert.equal(err.code, 'network');
      assertNoSecrets(err.message, 'network error');
      return true;
    });
  await assert.rejects(
    Xtream.fetchSubtitleText('/subs/pt.srt', CREDS,
      { fetchImpl: () => Promise.resolve(jsonRes('nope', 403)) }),
    (err) => {
      assert.equal(err.code, 'http_status_403');
      assertNoSecrets(err.message, 'http error');
      return true;
    });
  await assert.rejects(
    Xtream.getVodSubtitles(CREDS, 201,
      { fetchImpl: () => Promise.resolve(jsonRes('<html>login</html>')) }),
    (err) => err.code === 'bad_content');
});

test('timeout rejects with code timeout', async () => {
  const hanging = () => new Promise(() => {});
  await assert.rejects(
    Xtream.getVodSubtitles(CREDS, 201,
      { fetchImpl: hanging, timeoutMs: 20 }),
    (err) => {
      assert.equal(err.code, 'timeout');
      assertNoSecrets(err.message, 'timeout error');
      return true;
    });
});
