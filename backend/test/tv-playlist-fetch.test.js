'use strict';
// TV-side playlist fetch module (webOS + Tizen copies must stay identical).
// Fake provider/credentials only — no real URLs.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
// TV-local provider hash convention: sha256(':' + host). Never sent to
// the backend (zero catalogue metadata); computed here independently.
const providerHash = (host) => crypto.createHash('sha256').update(`:${host}`).digest('hex');

const webosPath = path.join(__dirname, '..', '..', 'apps', 'webos', 'js', 'playlist-fetch.js');
const tizenPath = path.join(__dirname, '..', '..', 'apps', 'tizen', 'js', 'playlist-fetch.js');
const PlaylistFetch = require(webosPath);

const M3U = [
  '#EXTM3U',
  '#EXTINF:-1 tvg-id="fi1" tvg-logo="https://provider.invalid/logo.png" group-title="Finland",Finland One',
  'https://provider.invalid:8080/live/fake-user-1/fake-pass-1/1.m3u8',
  '#EXTINF:-1 group-title="Sports",Sports One',
  'https://provider.invalid:8080/live/fake-user-1/fake-pass-1/2.m3u8?token=abc',
  '#EXTINF:-1 group-title="News",News One',
  'https://provider.invalid:8080/get.php?username=fake-user-1&password=fake-pass-1&stream=3',
].join('\n');
const PAYLOAD = {
  playlistUrl: 'https://provider.invalid:8080/get.php?username=fake-user-1&password=fake-pass-1&type=m3u_plus',
  providerBase: 'https://provider.invalid:8080',
  username: 'fake-user-1',
  password: 'fake-pass-1',
};

test('webOS and Tizen playlist-fetch copies are identical', () => {
  assert.equal(fs.readFileSync(webosPath, 'utf8'), fs.readFileSync(tizenPath, 'utf8'));
});

test('parseToMetadata strips host + credentials; logo is path template only', () => {
  const channels = PlaylistFetch.parseToMetadata(M3U, 'fake-user-1', 'fake-pass-1');
  assert.equal(channels.length, 3);
  assert.equal(channels[0].streamUrlTemplate, '/live/{username}/{password}/1.m3u8');
  assert.equal(channels[2].streamUrlTemplate, '/get.php?username={username}&password={password}&stream=3');
  assert.equal(channels[0].logoPathTemplate, '/logo.png');
  const stored = JSON.stringify(channels);
  for (const secret of ['fake-user-1', 'fake-pass-1', 'provider.invalid']) {
    assert.ok(!stored.includes(secret), `metadata leaked ${secret}`);
  }
  // Full logo URL is device-local only, never part of uploaded channels.
  assert.equal(PlaylistFetch.parseToMetadata.lastLocalLogos['finland one|finland'],
    'https://provider.invalid/logo.png');
});

test('fetchAndParse: TV downloads M3U, returns metadata + local credentials', async () => {
  const seen = [];
  const fakeFetch = async (url) => {
    seen.push(url);
    return { ok: true, status: 200, text: async () => M3U };
  };
  const result = await PlaylistFetch.fetchAndParse(PAYLOAD, fakeFetch);
  assert.deepEqual(seen, [PAYLOAD.playlistUrl]); // only the provider sees the URL
  assert.equal(result.channels.length, 3);
  assert.equal(result.providerBase, 'https://provider.invalid:8080');
  assert.equal(result.username, 'fake-user-1');
  // Hash matches the backend/phone convention without sending the hostname.
  assert.equal(result.providerHash, providerHash('provider.invalid:8080'));
});

test('fetchAndParse: CORS/network failure gives upload/paste guidance', async () => {
  const blocked = async () => { throw new TypeError('Failed to fetch'); };
  await assert.rejects(() => PlaylistFetch.fetchAndParse(PAYLOAD, blocked),
    /upload\/paste it instead/);
  const http403 = async () => ({ ok: false, status: 403, text: async () => '' });
  await assert.rejects(() => PlaylistFetch.fetchAndParse(PAYLOAD, http403), /HTTP 403/);
  const notM3u = async () => ({ ok: true, status: 200, text: async () => '<html>login</html>' });
  await assert.rejects(() => PlaylistFetch.fetchAndParse(PAYLOAD, notM3u), /did not return an M3U/);
});

test('extractFromUrl recovers provider base + credentials from playlist URL', () => {
  assert.deepEqual(PlaylistFetch.extractFromUrl(PAYLOAD.playlistUrl), {
    providerBase: 'https://provider.invalid:8080',
    username: 'fake-user-1',
    password: 'fake-pass-1',
  });
});
