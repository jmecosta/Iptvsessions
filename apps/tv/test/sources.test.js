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
