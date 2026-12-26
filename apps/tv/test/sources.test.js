/* Bring-your-own sources (0.6.64): adapters with fake data only.
   Rows must never contain the token/password — {sourceToken}
   placeholder only, injected on the TV at play time. */
const test = require('node:test');
const assert = require('node:assert');
const S = require('../../webos/js/sources.js');

test('normalize validates per type, generic errors', () => {
  assert.throws(() => S.normalizeConfig({ type: 'plex', url: 'http://nas:32400' }),
    /source_token/);
  assert.throws(() => S.normalizeConfig({ type: 'jellyfin', url: 'http://nas:8096' }),
    /source_login/);
  const tw = S.normalizeConfig({ type: 'twitch', url: 'https://twitch.tv/Some_Channel' });
  assert.equal(tw.channel, 'Some_Channel');
  assert.equal(S.youtubeFeedUrl('https://youtube.com/channel/UCabcdefghijkl'),
    'https://www.youtube.com/feeds/videos.xml?channel_id=UCabcdefghijkl');
});

test('youtube/rss/fast/dlna parsers', () => {
  const yt = S.parseYoutubeFeed(S.normalizeConfig(
    { type: 'youtube', url: 'UCabcdefghijkl', name: 'YT' }),
    '<feed><entry><yt:videoId>abc123</yt:videoId><title>Fake Video</title>' +
    '<media:thumbnail url="https://i.ytimg.com/x.jpg"/></entry></feed>');
  assert.equal(yt[0].embedUrl.includes('/embed/abc123'), true);
  const rss = S.parseRss(S.normalizeConfig(
    { type: 'rss', url: 'https://example.org/feed.xml', name: 'Pod' }),
    '<rss><item><title>Ep 1</title>' +
    '<enclosure url="https://example.org/ep1.mp4"/></item></rss>');
  assert.equal(rss[0].streamUrlTemplate, 'https://example.org/ep1.mp4');
  const fast = S.parseM3u(S.normalizeConfig(
    { type: 'fast', url: 'https://example.org/fast.m3u', name: 'FAST' }),
    '#EXTM3U\n#EXTINF:-1 tvg-logo="https://example.org/l.png",Fake News\n' +
    'https://example.org/news.m3u8\n');
  assert.equal(fast[0].kind, 'live');
  const dlna = S.parseDlna(S.normalizeConfig(
    { type: 'dlna', url: 'http://nas:8200/ctl', name: 'NAS' }),
    '<Result>&lt;DIDL-Lite&gt;&lt;item&gt;&lt;dc:title&gt;Home Movie' +
    '&lt;/dc:title&gt;&lt;res&gt;http://nas:8200/v/1.mp4&lt;/res&gt;' +
    '&lt;/item&gt;&lt;/DIDL-Lite&gt;</Result>');
  assert.equal(dlna[0].name, 'Home Movie');
});

test('plex/jellyfin rows carry placeholder, never token', async () => {
  const plex = S.normalizeConfig({ type: 'plex',
    url: 'http://nas:32400', token: 'SECRETTOKEN', name: 'Plex' });
  const rows = S.plexRows(plex, [{ title: 'Fake Film', type: 'movie',
    year: 2024, ratingKey: '1', thumb: '/t.jpg',
    Media: [{ Part: [{ key: '/library/parts/1/file.mkv' }] }] }]);
  assert.equal(JSON.stringify(rows).includes('SECRETTOKEN'), false);
  assert.equal(rows[0].streamUrlTemplate.includes('{sourceToken}'), true);

  const jf = S.normalizeConfig({ type: 'jellyfin',
    url: 'http://nas:8096', username: 'u', password: 'p', name: 'JF' });
  let tokenSeen = '';
  const fakeFetch = (url) => Promise.resolve({
    ok: true,
    json: () => Promise.resolve(url.includes('AuthenticateByName')
      ? { AccessToken: 'JFTOKEN', User: { Id: 'u1' } }
      : { Items: [{ Id: 'm1', Name: 'Fake Movie', Type: 'Movie',
          ProductionYear: 2023 }] })
  });
  const jfRows = await S.fetchSource(jf, fakeFetch,
    (t) => { tokenSeen = t; });
  assert.equal(tokenSeen, 'JFTOKEN');
  assert.equal(JSON.stringify(jfRows).includes('JFTOKEN'), false);
  assert.equal(jfRows[0].kind, 'movie');
});

test('twitch row is embed-only live', async () => {
  const cfg = S.normalizeConfig({ type: 'twitch', url: 'somechannel' });
  const rows = await S.fetchSource(cfg, null);
  assert.equal(rows[0].kind, 'live');
  assert.equal(rows[0].embedUrl.includes('player.twitch.tv'), true);
});

test('plex free providers: vod hubs + epg live, no owned server', async () => {
  const vod = S.normalizeConfig({ type: 'plex', provider: 'vod',
    url: 'https://vod.provider.plex.tv', token: 'SECRETTOKEN',
    clientId: 'client-1', name: 'Plex Free' });
  assert.equal(vod.provider, 'vod');
  const epg = S.normalizeConfig({ type: 'plex',
    url: 'https://epg.provider.plex.tv', token: 'SECRETTOKEN' });
  assert.equal(epg.provider, 'epg');
  const fake = (url, opts) => {
    assert.equal(opts.headers['X-Plex-Token'], 'SECRETTOKEN');
    let body = { MediaContainer: {} };
    if (url.includes('vod.provider') && url.includes('/hubs'))
      body = { MediaContainer: { Hub: [{ Metadata: [
        { title: 'Fake Free Film', type: 'movie', ratingKey: 'm1',
          year: 2020, thumb: 'https://img.example/m1.jpg',
          Genre: [{ tag: 'Drama' }] },
        { title: 'Fake Free Show', type: 'show', ratingKey: 's1' }] }] } };
    else if (url.includes('/metadata/s1/children'))
      body = { MediaContainer: { Metadata: [
        { title: 'Pilot', type: 'episode', ratingKey: 'e1',
          grandparentTitle: 'Fake Free Show' }] } };
    else if (url.includes('epg.provider') && url.includes('/hubs'))
      body = { MediaContainer: { Hub: [{ Metadata: [
        { title: 'Fake News Channel', type: 'channel',
          ratingKey: 'ch1', thumb: '/ch1.png' }] }] } };
    else if (url.includes('/grid'))
      body = { MediaContainer: { Metadata: [
        { title: 'Morning Show', type: 'episode',
          Channel: [{ title: 'Fake News Channel', ratingKey: 'ch1' }] },
        { title: 'Cooking', type: 'episode',
          Channel: [{ title: 'Fake Food Channel', ratingKey: 'ch2',
            thumb: '/ch2.png' }] }] } };
    return Promise.resolve({ ok: true,
      json: () => Promise.resolve(body) });
  };
  const vodRows = await S.fetchSource(vod, fake);
  assert.deepEqual(vodRows.map(r => r.kind).sort(), ['movie', 'series']);
  assert.ok(vodRows.every(r => r.streamUrlTemplate.includes('{sourceToken}')));
  assert.ok(vodRows.some(r => r.streamUrlTemplate.includes(
    '/video/:/transcode/universal/start.m3u8')));
  const liveRows = await S.fetchSource(epg, fake);
  assert.deepEqual(liveRows.map(r => r.name).sort(),
    ['Fake Food Channel', 'Fake News Channel']);
  assert.ok(liveRows.every(r => r.kind === 'live' &&
    r.streamUrlTemplate.includes('/library/parts/') &&
    r.streamUrlTemplate.includes('.m3u8')));
  assert.equal(JSON.stringify([vodRows, liveRows])
    .includes('SECRETTOKEN'), false);
});

test('plex provider error is visible, not silent source_empty', async () => {
  const cfg = S.normalizeConfig({ type: 'plex', name: 'Plex Free',
    url: 'https://vod.provider.plex.tv', token: 'fake-token',
    provider: 'vod' });
  const deny = () => Promise.resolve({ ok: false, status: 401 });
  await assert.rejects(S.fetchSource(cfg, deny),
    e => e.code === 'source_http_401');
  const empty = () => Promise.resolve({ ok: true, status: 200,
    json: () => Promise.resolve({ MediaContainer: {} }) });
  await assert.rejects(S.fetchSource(cfg, empty),
    e => e.code === 'source_empty');
});

test('plex provider follows hub keys, never sections 404', async () => {
  const cfg = S.normalizeConfig({ type: 'plex', name: 'Plex Free',
    url: 'https://vod.provider.plex.tv', token: 'fake-token',
    provider: 'vod' });
  const seen = [];
  const fake = (url, opts) => {
    seen.push(url);
    assert.equal(opts.headers['X-Plex-Device'], 'TV');
    assert.equal(opts.headers['X-Plex-Language'], 'en');
    if (url.includes('/library/sections'))
      return Promise.resolve({ ok: false, status: 404 });
    if (url.includes('/hubs/promoted'))
      return Promise.resolve({ ok: true, json: () => Promise.resolve(
        { MediaContainer: { Hub: [{ title: 'Shelf', type: 'movie',
          key: '/hubs/shelf1', size: 2 }] } }) });
    if (url.includes('/hubs/shelf1'))
      return Promise.resolve({ ok: true, json: () => Promise.resolve(
        { MediaContainer: { Metadata: [
          { title: 'Fake Shelf Film', type: 'movie',
            ratingKey: 'm9' }] } }) });
    return Promise.resolve({ ok: true,
      json: () => Promise.resolve({ MediaContainer: {} }) });
  };
  const rows = await S.fetchSource(cfg, fake);
  assert.deepEqual(rows.map(r => r.name), ['Fake Shelf Film']);
  assert.equal(seen.some(u => u.includes('/library/sections')), false);
  assert.ok(seen[0].includes('contentDirectoryID=movies'));
});

test('twitch metadata row: live thumbnail/game/viewers, embed parent', async () => {
  const cfg = S.normalizeConfig({ type: 'twitch', url: 'bob',
    name: 'Bob', broadcasterId: '2', live: true,
    liveTitle: 'Live now', liveGame: 'Chess', viewers: 123,
    startedAt: '2026-12-26T10:00:00Z',
    thumbnail: 'https://img.example/640x360.jpg',
    profileImage: 'https://img.example/b.png' });
  const rows = await S.fetchSource(cfg, async () => { throw new Error('no fetch'); });
  assert.equal(rows[0].kind, 'live');
  assert.equal(rows[0].logo, 'https://img.example/640x360.jpg');
  assert.equal(rows[0].group, 'Chess');
  assert.equal(rows[0].views, 123);
  assert.ok(rows[0].description.includes('Live now'));
  assert.ok(rows[0].embedUrl.includes('parent=kanalisto.onrender.com'));
  assert.ok(rows[0].embedUrl.includes('autoplay=true'));
  const off = S.normalizeConfig({ type: 'twitch', url: 'alice',
    name: 'Alice', profileImage: 'https://img.example/a.png' });
  const offRows = S.twitchRows(off);
  assert.equal(offRows[0].logo, 'https://img.example/a.png');
  assert.equal(offRows[0].description, 'Offline');
});

test('plex kinds: movie/show/season/episode/channel/clip + hub airing channel', () => {
  const cfg = S.normalizeConfig({ type: 'plex', url: 'https://vod.provider.plex.tv',
    token: 'fake', provider: 'vod' });
  const rows = S.plexHubRows(cfg, { MediaContainer: {
    Hub: [{ Metadata: [
      { title: 'Airing Show', type: 'episode', ratingKey: 'a1',
        Channel: [{ title: 'Plex Live One', ratingKey: 'c1' }] },
      { title: 'Film One', type: 'movie', ratingKey: 'm1', year: 2024,
        Genre: [{ tag: 'Drama' }] },
      { title: 'Show One', type: 'show', ratingKey: 's1' },
      { title: 'Season 1', type: 'season', ratingKey: 'se1',
        parentTitle: 'Show One' },
      { title: 'Ep One', type: 'episode', ratingKey: 'e1',
        grandparentTitle: 'Show One' },
      { title: 'Clip One', type: 'clip', ratingKey: 'cl1' }] }],
    Metadata: [{ title: 'Chan Two', type: 'channel', ratingKey: 'c2' }] } });
  const byName = Object.fromEntries(rows.map(r => [r.name, r]));
  assert.equal(byName['Plex Live One'].kind, 'live');
  assert.equal(byName['Chan Two'].kind, 'live');
  assert.equal(byName['Film One'].kind, 'movie');
  assert.equal(byName['Film One'].group, 'Drama');
  assert.equal(byName['Show One'].kind, 'series');
  assert.equal(byName['Show One'].streamUrlTemplate, '');
  assert.equal(byName['Season 1'].kind, 'series');
  assert.equal(byName['Season 1'].streamUrlTemplate, '');
  assert.equal(byName['Show One — Ep One'].kind, 'series');
  assert.equal(byName['Clip One'].kind, 'video');
  assert.ok(rows.every(r => r.sourceType === 'plex'));
});
