'use strict';
/* Zero backend catalogue metadata, end to end: after a full phone<->TV
   flow (pair, encrypted-import relay, encrypted prefs, sync prefs,
   snapshot chunks, encrypted + plaintext commands, status, blinded
   trending), every stored JSON document is scanned for catalogue
   metadata field names and fake title/group/favourite/provider
   values. The allowlisted country/topic/order sync subset is the
   sole plaintext preference record and carries no titles. */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { buildServer } = require('../server');
const { enableTotp } = require('./totp-helper');

const ENC = {
  algorithm: 'ECDH-ES+A256GCM',
  ephemeralPublicKeyJwk: { kty: 'EC', crv: 'P-256', x: 'AAAA', y: 'BBBB' },
  iv: 'AAAA', ciphertext: 'Q0lQSEVSVEVYVA',
};
const BANNED_VALUES = [
  'Finland One', 'Sports One', 'provider.invalid', 'fake-user-1',
  'fake-pass-1', '/live/{username}/{password}/',
];
const BANNED_FIELDS = [
  '"catalogueId"', '"providerHash"', '"channels"', '"favourites"',
  '"nowPlaying"', '"hiddenGroups"', '"title"',
  '"group"', '"lastPlayedAt"', '"streamUrlTemplate"',
];

function assertZeroMetadata(label, stored) {
  for (const v of [...BANNED_VALUES, ...BANNED_FIELDS]) {
    assert.ok(!stored.includes(v), `${label} leaked ${v}`);
  }
}

test('full flow stores zero catalogue metadata; delete cascades blobs', async (t) => {
  const app = buildServer({
    passwordParams: { N: 1024, r: 8, p: 1 }, trendingSecret: 'test-secret',
  });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  t.after(() => app.server.close());
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const call = async (method, path, body, token) => {
    const res = await fetch(base + path, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, json: await res.json().catch(() => ({})) };
  };

  const reg = await call('POST', '/auth/register',
    { email: 'zero@example.fi', password: 'long-password-1' });
  const token = reg.json.token;
  await enableTotp(base, token);
  const pairing = await call('POST', '/pairing', {
    deviceName: 'LG TV', platform: 'webos',
    publicKeyJwk: { kty: 'EC', crv: 'P-256', x: 'TV_X', y: 'TV_Y' },
  });
  const { deviceId, deviceToken, pairingCode } = pairing.json;
  assert.equal((await call('POST', '/pairing/claim', { code: pairingCode }, token)).status, 200);
  await call('PUT', '/auth/me/phone-key',
    { publicKeyJwk: { kty: 'EC', crv: 'P-256', x: 'PHONE_X', y: 'PHONE_Y' } }, token);

  // Encrypted-import relay (catalogue inside ciphertext only).
  assert.equal((await call('POST', `/devices/${deviceId}/playlist`,
    { mode: 'encrypted-import', encryptedCredentials: ENC }, token)).status, 201);
  // Sync preferences: country/topic/order subset only.
  assert.equal((await call('PUT', '/auth/me/sync-preferences', {
    preferences: {
      defaultCountry: 'PT', visibleCountries: ['PT'],
      countryOrder: ['PT', 'FI'], hideOtherCountries: true,
      hiddenTopics: ['Kids'], topicOrder: ['Sports', 'Movies'],
    },
  }, token)).status, 200);
  assert.equal((await call('PUT', '/auth/me/sync-preferences', {
    preferences: { defaultCountry: 'PT', favourites: ['Finland One'] },
  }, token)).status, 400);
  // Encrypted preferences + snapshot chunk.
  assert.equal((await call('PUT', `/devices/${deviceId}/preferences`,
    { encryptedPreferences: ENC }, token)).status, 200);
  assert.equal((await call('POST', `/devices/${deviceId}/snapshot/chunks`, {
    snapshotId: 'snap-1', chunkIndex: 0, totalChunks: 1, ...ENC,
  }, deviceToken)).status, 201);
  // Commands: encrypted play + plaintext pause; plaintext play rejected.
  assert.equal((await call('POST', `/devices/${deviceId}/commands`,
    { encryptedCommand: ENC }, token)).status, 201);
  assert.equal((await call('POST', `/devices/${deviceId}/commands`,
    { type: 'pause' }, token)).status, 201);
  assert.equal((await call('POST', `/devices/${deviceId}/commands`,
    { type: 'play', channel: { name: 'Finland One', group: 'Finland' } }, token)).status, 400);
  const poll = await call('GET', `/devices/${deviceId}/commands`, null, deviceToken);
  assert.equal(poll.json.commands.length, 2);
  assertZeroMetadata('command poll', JSON.stringify(poll.json));
  // State: status only.
  assert.equal((await call('POST', `/devices/${deviceId}/state`,
    { status: 'playing' }, deviceToken)).status, 200);
  assert.equal((await call('POST', `/devices/${deviceId}/state`,
    { status: 'playing', nowPlaying: { name: 'Finland One' } }, deviceToken)).status, 400);
  assert.equal((await call('POST', `/devices/${deviceId}/state`,
    { status: 'playing', favourites: ['Finland One'] }, deviceToken)).status, 400);
  // Blinded trending with consent.
  await call('PUT', '/auth/me/trending-consent', { enabled: true }, token);
  const trending = await call('GET', '/trending', null, token);
  const blinded = crypto.createHash('sha256')
    .update(trending.json.epochKey + 'finland one').digest('hex');
  assert.equal((await call('POST', '/trending/play',
    { epochId: trending.json.epochId, token: blinded }, token)).status, 201);

  // Scan every stored document the backend holds.
  const stored = JSON.stringify({
    users: [...app.userRepository.users.values()],
    sessions: [...app.sessionRepository.sessions.values()],
    devices: [...app.deviceRepository.devices.values()],
    relays: app.relayRepository.snapshot(),
    blobs: app.blobRepository.snapshot(),
    trending: app.trendingRepository.snapshot(),
    identities: [...app.identityRepository.identities.values()],
    syncPreferences: app.syncPreferencesRepository.snapshot(),
  });
  assertZeroMetadata('stored JSON', stored);
  assert.ok(!stored.includes('zero@example.fi'), 'plaintext email stored');

  // Export + device list/state/info carry no catalogue metadata either.
  const exp = await call('GET', '/auth/me/export', null, token);
  assertZeroMetadata('export', JSON.stringify(exp.json));
  assert.equal(exp.json.account.shareTrending, true);
  assert.equal(exp.json.devices[0].encryptedPreferences.encrypted, true);
  assert.equal(exp.json.syncPreferences.preferences.defaultCountry, 'PT');
  const devices = await call('GET', '/devices', null, token);
  assertZeroMetadata('device list', JSON.stringify(devices.json));
  const state = await call('GET', `/devices/${deviceId}/state`, null, token);
  assertZeroMetadata('device state', JSON.stringify(state.json));
  const info = await call('GET', `/devices/${deviceId}/info`, null, deviceToken);
  assertZeroMetadata('device info', JSON.stringify(info.json));

  // Account deletion cascades devices, relays, and blobs.
  assert.ok(app.blobRepository.snapshot().length > 0);
  assert.equal((await call('DELETE', '/auth/me',
    { password: 'long-password-1' }, token)).status, 200);
  assert.equal(app.deviceRepository.countDevices(), 0);
  assert.equal(app.relayRepository.snapshot().length, 0);
  assert.equal(app.blobRepository.snapshot().length, 0);
  assert.equal(app.syncPreferencesRepository.snapshot().length, 0);
  assert.equal(app.userRepository.countUsers(), 0);
});

test('retired catalogue surface is 410 for every method/shape', async (t) => {
  const app = buildServer({ passwordParams: { N: 1024, r: 8, p: 1 } });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  t.after(() => app.server.close());
  const base = `http://127.0.0.1:${app.server.address().port}`;
  for (const [method, path] of [
    ['GET', '/catalogues'], ['POST', '/catalogues'],
    ['POST', '/catalogues/metadata'], ['GET', '/catalogues/sample'],
    ['GET', '/catalogues/sample/groups'], ['GET', '/catalogues/sample/search?q=x'],
    ['GET', '/catalogues/sample/playlist.m3u'],
    ['GET', '/devices/some-id/catalogue'],
    ['POST', '/devices/some-id/catalogue'],
    ['GET', '/devices/some-id/catalogue/summary'],
    ['GET', '/devices/some-id/catalogue/search?q=x'],
    ['POST', '/devices/some-id/playlist/fetch'],
  ]) {
    const res = await fetch(base + path, { method });
    assert.equal(res.status, 410, `${method} ${path}`);
    assert.equal((await res.json()).errorCode, 'catalogue_gone');
  }
  const health = await (await fetch(`${base}/health`)).json();
  assert.equal(health.catalogues, 0);
});

test('ephemeral relay discard: ack deletes command, delivery wipes relay ciphertext', async (t) => {
  const app = buildServer({ passwordParams: { N: 1024, r: 8, p: 1 } });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  t.after(() => app.server.close());
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const call = async (method, path, body, token) => {
    const res = await fetch(base + path, {
      method,
      headers: { 'content-type': 'application/json',
        ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, json: await res.json().catch(() => ({})) };
  };
  const reg = await call('POST', '/auth/register',
    { email: 'relay@example.com', password: 'long-password-1' });
  const token = reg.json.token;
  await enableTotp(base, token);
  const pairing = await call('POST', '/pairing', {
    deviceName: 'Relay TV', platform: 'webos',
    publicKeyJwk: { kty: 'EC', crv: 'P-256', x: 'TV_X', y: 'TV_Y' },
  });
  const { deviceId, deviceToken, pairingCode } = pairing.json;
  assert.equal((await call('POST', '/pairing/claim',
    { code: pairingCode }, token)).status, 200);

  const cmd = await call('POST', `/devices/${deviceId}/commands`,
    { encryptedCommand: ENC }, token);
  assert.equal(cmd.status, 201);
  const pending = await call('GET', `/devices/${deviceId}/commands`,
    null, deviceToken);
  assert.equal(pending.json.commands.length, 1);
  const ack = await call('POST',
    `/devices/${deviceId}/commands/${cmd.json.id}/ack`, {}, deviceToken);
  assert.equal(ack.status, 200);
  const stored = JSON.stringify([...app.deviceRepository.devices.values()]);
  assert.ok(!stored.includes(ENC.ciphertext),
    'acked command ciphertext must be discarded, not retained');

  await call('POST', `/devices/${deviceId}/credential-relay`,
    { purpose: 'tv-fetch', ...ENC }, token);
  const fetched = await call('GET', `/devices/${deviceId}/credential-relay`,
    null, deviceToken);
  assert.equal(fetched.json.ciphertext, ENC.ciphertext);
  const relayStored = JSON.stringify(app.relayRepository.snapshot());
  assert.ok(!relayStored.includes(ENC.ciphertext),
    'delivered relay ciphertext must be wiped from storage');
});
