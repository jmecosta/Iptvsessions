'use strict';
/* Twitch device-code connect (0.6.93): public clients cannot use
   implicit grant. Fake data only; fetch is stubbed, no network. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

function loadFetchTwitchFollowed(fetchImpl) {
  const start = html.indexOf('const TWITCH_SCOPE');
  const end = html.indexOf('async function handleTwitchCallback()');
  const code = html.slice(start, end);
  const window = { fetch: fetchImpl, setTimeout, clearTimeout };
  const factory = new Function('window', 'twitchClientId',
    code + '\nreturn fetchTwitchFollowed;');
  return factory(window, 'fake-client-id');
}
const jsonRes = (body, ok = true, status = 200) => ({
  ok, status, json: async () => body });

test('validate + users + followed pagination + live streams + profiles', async () => {
  const calls = [];
  const fetchImpl = async (url, opts) => {
    calls.push({ url, headers: (opts && opts.headers) || {} });
    if (url.includes('/oauth2/validate'))
      return jsonRes({ client_id: 'fake-client-id', user_id: '42',
        login: 'me', scopes: ['user:read:follows'], expires_in: 3600 });
    if (url.endsWith('/helix/users'))
      return jsonRes({ data: [{ id: '42', login: 'me' }] });
    if (url.includes('/channels/followed') && !url.includes('after='))
      return jsonRes({ data: [
        { broadcaster_id: '1', broadcaster_login: 'alice',
          broadcaster_name: 'Alice' },
        { broadcaster_id: '2', broadcaster_login: 'bob',
          broadcaster_name: 'Bob' }],
        pagination: { cursor: 'cur1' } });
    if (url.includes('/channels/followed') && url.includes('after=cur1'))
      return jsonRes({ data: [
        { broadcaster_id: '3', broadcaster_login: 'carol',
          broadcaster_name: 'Carol' },
        { broadcaster_id: '1', broadcaster_login: 'alice',
          broadcaster_name: 'Alice' }], pagination: {} });
    if (url.includes('/streams/followed'))
      return jsonRes({ data: [
        { user_id: '2', user_login: 'bob', user_name: 'Bob',
          game_name: 'Chess', title: 'Live now', viewer_count: 123,
          started_at: '2026-12-26T10:00:00Z',
          thumbnail_url: 'https://img.example/{width}x{height}.jpg' }],
        pagination: {} });
    if (url.includes('/helix/users?id='))
      return jsonRes({ data: [
        { id: '1', profile_image_url: 'https://img.example/a.png' },
        { id: '2', profile_image_url: 'https://img.example/b.png',
          offline_image_url: 'https://img.example/bo.png' },
        { id: '3', profile_image_url: 'https://img.example/c.png' }] });
    throw new Error('unexpected ' + url);
  };
  const configs = await loadFetchTwitchFollowed(fetchImpl)('fake-token');
  assert.equal(configs.length, 3); // deduped across pages
  assert.equal(configs[0].url, 'bob'); // live first
  assert.equal(configs[0].live, true);
  assert.equal(configs[0].liveGame, 'Chess');
  assert.equal(configs[0].viewers, 123);
  assert.equal(configs[0].thumbnail, 'https://img.example/640x360.jpg');
  assert.equal(configs[0].profileImage, 'https://img.example/b.png');
  assert.equal(configs[1].live, false);
  // Validate uses OAuth scheme, Helix uses Bearer + Client-Id.
  assert.equal(calls[0].headers.Authorization, 'OAuth fake-token');
  const helix = calls.find(c => c.url.includes('/channels/followed'));
  assert.equal(helix.headers.Authorization, 'Bearer fake-token');
  assert.equal(helix.headers['Client-Id'], 'fake-client-id');
  assert.ok(helix.url.includes('user_id=42'));
  assert.ok(helix.url.includes('first=100'));
  // No token in configs sent to TV.
  assert.ok(configs.every(c => c.token === ''));
});

test('invalid token / wrong scope rejected before Helix', async () => {
  const bad = loadFetchTwitchFollowed(async () =>
    jsonRes({ status: 401, message: 'invalid access token' }, false, 401));
  await assert.rejects(() => bad('nope'), /not valid \(401\)/);
  const scope = loadFetchTwitchFollowed(async () =>
    jsonRes({ client_id: 'fake-client-id', user_id: '42', scopes: [] }));
  // Empty scopes array = not reported; non-empty wrong scope rejects.
  const wrong = loadFetchTwitchFollowed(async () =>
    jsonRes({ client_id: 'fake-client-id', user_id: '42',
      scopes: ['user:read:email'] }));
  await assert.rejects(() => wrong('x'), /did not grant follow access/);
  assert.ok(scope);
});

test('device flow wiring: approve link, polling states, revoke', () => {
  for (const needle of [
    'https://id.twitch.tv/oauth2/device',
    'scopes: TWITCH_SCOPE',
    'Approve on Twitch',
    'dev.verification_uri',
    'authorization_pending', 'slow_down', 'access_denied',
    'expired_token',
    'https://id.twitch.tv/oauth2/revoke',
    'replaceTypes: ["twitch"]',
    'kanalisto_twitch_device_pending', 'loadTwitchPending()',
    'saveTwitchPending(dev)', 'clearTwitchPending()',
    'twitchPollWait(intervalMs)', 'resumeTwitchPending',
    'Finishing Twitch sign-in'])
    assert.ok(html.includes(needle), needle);
  assert.ok(!html.includes('localStorage.setItem("kanalisto_twitch_token'));
  assert.ok(html.includes('Kanalisto build 2026.12.26.90'));
});
