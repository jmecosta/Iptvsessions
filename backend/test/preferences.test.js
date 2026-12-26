'use strict';
// Encrypted preferences + snapshot relay + phone key: ciphertext only.
// Plaintext preferences/catalogue metadata are rejected and never stored.
const test = require('node:test');
const assert = require('node:assert/strict');
const { EncryptedBlobService } = require('../src/services/encrypted-blob-service');
const { InMemoryEncryptedBlobRepository } = require('../src/repositories/in-memory-encrypted-blob-repository');
const { buildServer } = require('../server');

const ENC = {
  algorithm: 'ECDH-ES+A256GCM',
  ephemeralPublicKeyJwk: { kty: 'EC', crv: 'P-256', x: 'AAAA', y: 'BBBB' },
  iv: 'AAAA', ciphertext: 'Q0lQSEVSVEVYVA',
};

test('encrypted preferences: put/get/status, plaintext rejected', () => {
  const repo = new InMemoryEncryptedBlobRepository();
  const svc = new EncryptedBlobService({ blobRepository: repo });
  assert.deepEqual(svc.preferencesStatus('d1'),
    { deviceId: 'd1', encrypted: true, updatedAt: null });
  assert.equal(svc.getPreferencesForDevice('d1'), null);
  const put = svc.putPreferences('d1', 'u1', { encryptedPreferences: ENC });
  assert.equal(put.encrypted, true);
  assert.ok(put.updatedAt);
  const got = svc.getPreferencesForDevice('d1');
  assert.equal(got.encryptedPreferences.ciphertext, ENC.ciphertext);
  // Session status never carries ciphertext or plaintext.
  const status = svc.preferencesStatus('d1');
  assert.deepEqual(Object.keys(status).sort(), ['deviceId', 'encrypted', 'updatedAt']);
  for (const bad of [
    { preferences: { visibleCountries: ['FI'], favourites: ['x'] } },
    { visibleCountries: ['FI'] },
    { encryptedPreferences: { ...ENC, favourites: ['x'] } },
    { encryptedPreferences: { ...ENC, hiddenGroups: ['FI: Adult'] } },
    { encryptedPreferences: { algorithm: 'none', iv: 'AAAA', ciphertext: 'AAAA' } },
    {},
  ]) {
    assert.throws(() => svc.putPreferences('d1', 'u1', bad),
      /not accepted|required|algorithm/, JSON.stringify(bad));
  }
  const stored = JSON.stringify(repo.snapshot());
  for (const banned of ['visibleCountries', 'favourites', 'hiddenGroups']) {
    assert.ok(!stored.includes(banned), `blob storage leaked ${banned}`);
  }
});

test('snapshot chunks: manifest, chunk query, replace older, ack delete', () => {
  let now = 1_000_000;
  const repo = new InMemoryEncryptedBlobRepository();
  const svc = new EncryptedBlobService({ blobRepository: repo, now: () => now });
  const chunk = (snapshotId, chunkIndex, totalChunks = 2) => ({
    snapshotId, chunkIndex, totalChunks, ...ENC,
    ciphertext: `Q0hVTks${chunkIndex}`,
  });
  assert.equal(svc.getSnapshot('d1'), null);
  let r = svc.putSnapshotChunk('d1', 'u1', chunk('snap-1', 1));
  assert.deepEqual([r.received, r.complete], [1, false]);
  r = svc.putSnapshotChunk('d1', 'u1', chunk('snap-1', 0));
  assert.deepEqual([r.received, r.complete], [2, true]);
  const snap = svc.getSnapshot('d1');
  assert.equal(snap.snapshotId, 'snap-1');
  assert.equal(snap.chunks.length, 2);
  assert.equal(snap.chunks[0].chunkIndex, 0); // sorted
  assert.equal(svc.getSnapshot('d1', { chunk: 1 }).chunk.ciphertext, 'Q0hVTks1');
  assert.equal(svc.getSnapshot('d1', { chunk: 9 }).chunk, null);
  // Newer snapshot replaces the older one for the device.
  svc.putSnapshotChunk('d1', 'u1', chunk('snap-2', 0, 1));
  const snap2 = svc.getSnapshot('d1');
  assert.equal(snap2.snapshotId, 'snap-2');
  assert.equal(snap2.received, 1);
  // Validation: caps + plaintext fields.
  assert.throws(() => svc.putSnapshotChunk('d1', 'u1', chunk('s', 0, 129)), /totalChunks/);
  assert.throws(() => svc.putSnapshotChunk('d1', 'u1', chunk('s', 2, 2)), /chunkIndex/);
  assert.throws(() => svc.putSnapshotChunk('d1', 'u1',
    { ...chunk('s', 0, 1), ciphertext: 'A'.repeat(400001) }), /max 400000/);
  assert.throws(() => svc.putSnapshotChunk('d1', 'u1',
    { ...chunk('s', 0, 1), channels: [{ name: 'X' }] }), /not accepted/);
  // Ack deletes; TTL prunes.
  assert.equal(svc.deleteSnapshot('d1'), 1);
  assert.equal(svc.getSnapshot('d1'), null);
  svc.putSnapshotChunk('d1', 'u1', chunk('snap-3', 0, 1));
  now += 24 * 60 * 60 * 1000 + 1;
  assert.equal(svc.getSnapshot('d1'), null);
  assert.equal(repo.snapshot().length, 0);
});

test('blob cascades: deleteForDevice / deleteForOwner', () => {
  const repo = new InMemoryEncryptedBlobRepository();
  const svc = new EncryptedBlobService({ blobRepository: repo });
  svc.putPreferences('d1', 'u1', { encryptedPreferences: ENC });
  svc.putSnapshotChunk('d1', 'u1', {
    snapshotId: 's1', chunkIndex: 0, totalChunks: 1, ...ENC,
  });
  svc.putPreferences('d2', 'u2', { encryptedPreferences: ENC });
  assert.equal(svc.deleteForDevice('d1'), 2);
  assert.equal(repo.snapshot().length, 1);
  assert.equal(svc.deleteForOwner('u2'), 1);
  assert.equal(repo.snapshot().length, 0);
});

test('HTTP encrypted prefs + snapshot + phone key are owner/device scoped', async (t) => {
  const app = buildServer({ passwordParams: { N: 1024, r: 8, p: 1 } });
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
    { email: 'a@example.fi', password: 'long-password-1' });
  const token = reg.json.token;
  await require('./totp-helper').enableTotp(base, token);
  const pairing = await call('POST', '/pairing', { deviceName: 'LG TV', platform: 'webos' });
  const { deviceId, deviceToken, pairingCode } = pairing.json;
  assert.equal((await call('POST', '/pairing/claim', { code: pairingCode }, token)).status, 200);

  // Phone key: register, TV reads it, private material rejected.
  assert.equal((await call('GET', `/devices/${deviceId}/phone-key`, null, deviceToken)).status, 404);
  const phoneJwk = { kty: 'EC', crv: 'P-256', x: 'PHONE_X', y: 'PHONE_Y' };
  assert.equal((await call('PUT', '/auth/me/phone-key',
    { publicKeyJwk: { ...phoneJwk, d: 'secret' } }, token)).status, 400);
  assert.equal((await call('PUT', '/auth/me/phone-key',
    { publicKeyJwk: phoneJwk }, token)).status, 200);
  const phoneKey = await call('GET', `/devices/${deviceId}/phone-key`, null, deviceToken);
  assert.equal(phoneKey.json.publicKeyJwk.x, 'PHONE_X');
  assert.equal((await call('GET', `/devices/${deviceId}/phone-key`, null, token)).status, 401);

  // Preferences: plaintext rejected, encrypted stored, TV gets ciphertext,
  // session gets status only.
  assert.equal((await call('PUT', `/devices/${deviceId}/preferences`,
    { preferences: { favourites: ['x'] } }, token)).status, 400);
  const put = await call('PUT', `/devices/${deviceId}/preferences`,
    { encryptedPreferences: ENC }, token);
  assert.equal(put.status, 200);
  assert.equal(put.json.encrypted, true);
  const tvPrefs = await call('GET', `/devices/${deviceId}/preferences`, null, deviceToken);
  assert.equal(tvPrefs.json.encryptedPreferences.ciphertext, ENC.ciphertext);
  const phonePrefs = await call('GET', `/devices/${deviceId}/preferences`, null, token);
  assert.equal(phonePrefs.json.encrypted, true);
  assert.ok(phonePrefs.json.updatedAt);
  assert.equal(phonePrefs.json.encryptedPreferences, undefined);
  assert.equal((await call('GET', `/devices/${deviceId}/preferences`)).status, 401);

  // Snapshot: TV uploads chunks, phone reads manifest, ack deletes.
  assert.equal((await call('GET', `/devices/${deviceId}/snapshot`, null, token)).status, 404);
  const up = await call('POST', `/devices/${deviceId}/snapshot/chunks`, {
    snapshotId: 'snap-1', chunkIndex: 0, totalChunks: 1, ...ENC,
  }, deviceToken);
  assert.equal(up.status, 201);
  assert.equal(up.json.complete, true);
  // Session cannot upload as the TV; TV cannot read as the phone.
  assert.equal((await call('POST', `/devices/${deviceId}/snapshot/chunks`, {
    snapshotId: 'snap-1', chunkIndex: 0, totalChunks: 1, ...ENC,
  }, token)).status, 401);
  const snap = await call('GET', `/devices/${deviceId}/snapshot`, null, token);
  assert.equal(snap.json.chunks[0].ciphertext, ENC.ciphertext);
  const one = await call('GET', `/devices/${deviceId}/snapshot?chunk=0`, null, token);
  assert.equal(one.json.chunk.chunkIndex, 0);
  assert.equal((await call('DELETE', `/devices/${deviceId}/snapshot`, null, token)).json.deleted, 1);
  assert.equal((await call('GET', `/devices/${deviceId}/snapshot`, null, token)).status, 404);

  // Stored blobs: ciphertext only, no metadata field names.
  const stored = JSON.stringify(app.blobRepository.snapshot());
  for (const banned of ['favourites', 'visibleCountries', 'hiddenGroups', 'channels']) {
    assert.ok(!stored.includes(banned), `blob storage leaked ${banned}`);
  }
  // Revoking the device cascades its blobs.
  await call('PUT', `/devices/${deviceId}/preferences`, { encryptedPreferences: ENC }, token);
  assert.ok(app.blobRepository.snapshot().length > 0);
  assert.equal((await call('DELETE', `/devices/${deviceId}`, null, token)).status, 200);
  assert.equal(app.blobRepository.snapshot().length, 0);
});
