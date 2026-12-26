'use strict';
// Device-to-device sync: backend is ciphertext relay only.
// TV -> phone sync bundle (ack-delete, TTL) and phone -> TV
// device-sync relay purpose; plaintext sources/credentials rejected.
const test = require('node:test');
const assert = require('node:assert/strict');
const { EncryptedBlobService, SYNC_BUNDLE_TTL_MS } =
  require('../src/services/encrypted-blob-service');
const { CredentialRelayService, PURPOSES } =
  require('../src/services/credential-relay-service');
const { InMemoryEncryptedBlobRepository } =
  require('../src/repositories/in-memory-encrypted-blob-repository');
const { InMemoryRelayRepository } =
  require('../src/repositories/in-memory-relay-repository');
const { PLAINTEXT_COMMAND_TYPES } = require('../src/device-cleanup');

const ENC = {
  algorithm: 'ECDH-ES+A256GCM',
  ephemeralPublicKeyJwk: { kty: 'EC', crv: 'P-256', x: 'AAAA', y: 'BBBB' },
  iv: 'AAAA', ciphertext: 'Q0lQSEVSVEVYVA',
};

test('sync bundle: put/get/ack-delete, ciphertext only', () => {
  let now = 1_000_000;
  const repo = new InMemoryEncryptedBlobRepository();
  const svc = new EncryptedBlobService({ blobRepository: repo, now: () => now });
  assert.equal(svc.getSyncBundle('d1'), null);
  const put = svc.putSyncBundle('d1', 'u1', ENC);
  assert.equal(put.encrypted, true);
  const got = svc.getSyncBundle('d1');
  assert.equal(got.ciphertext, ENC.ciphertext);
  assert.equal(got.deviceId, 'd1');
  // Plaintext bundle fields are never accepted or stored.
  for (const bad of [
    { ...ENC, sourceConfigs: [{ type: 'plex', token: 'x' }] },
    { ...ENC, playlist: { username: 'u', password: 'p' } },
    { ...ENC, favourites: ['Channel One'] },
    { ...ENC, ciphertext: 'A'.repeat(524289) },
    { algorithm: 'none', iv: 'AAAA', ciphertext: 'AAAA' },
  ]) {
    assert.throws(() => svc.putSyncBundle('d1', 'u1', bad),
      /not accepted|max|algorithm/, JSON.stringify(Object.keys(bad)));
  }
  const stored = JSON.stringify(repo.snapshot());
  for (const banned of ['sourceConfigs', 'favourites', 'Channel One']) {
    assert.ok(!stored.includes(banned), `blob storage leaked ${banned}`);
  }
  // Ack deletes; a second ack is a no-op.
  assert.equal(svc.deleteSyncBundle('d1'), 1);
  assert.equal(svc.getSyncBundle('d1'), null);
  assert.equal(svc.deleteSyncBundle('d1'), 0);
  // TTL: expired bundle is deleted, never handed out.
  svc.putSyncBundle('d1', 'u1', ENC);
  now += SYNC_BUNDLE_TTL_MS + 1;
  assert.equal(svc.getSyncBundle('d1'), null);
  assert.equal(repo.snapshot().length, 0);
});

test('device-sync relay purpose: single delivery, ack-delete', () => {
  assert.ok(PURPOSES.includes('device-sync'));
  assert.ok(PLAINTEXT_COMMAND_TYPES.includes('request_sync_bundle'));
  const relays = new InMemoryRelayRepository();
  const devices = {
    getDevice: (id) => (id === 'd1'
      ? { id, ownerUserId: 'u1', publicKeyJwk: { kty: 'EC' } } : null),
  };
  const svc = new CredentialRelayService({
    relayRepository: relays, deviceRepository: devices,
  });
  const up = svc.upload('d1', 'u1', { purpose: 'device-sync', ...ENC });
  assert.equal(up.purpose, 'device-sync');
  assert.equal(svc.hasPending('d1'), true);
  assert.equal(svc.pendingPurpose('d1'), 'device-sync');
  const delivered = svc.fetch('d1');
  assert.equal(delivered.ciphertext, ENC.ciphertext);
  assert.throws(() => svc.fetch('d1'), /already delivered/);
  assert.equal(svc.ack('d1', delivered.relayId), true);
  assert.equal(svc.hasPending('d1'), false);
  // Plaintext credentials in a device-sync upload are rejected.
  assert.throws(() => svc.upload('d1', 'u1', {
    purpose: 'device-sync', ...ENC, password: 'secret',
  }), /not accepted|credential/i);
});
