'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { PairingService } = require('../src/services/pairing-service');
const { RemoteService } = require('../src/services/remote-service');
const { InMemoryDeviceRepository } = require('../src/repositories/in-memory-device-repository');

// Composition helper: services wired with in-memory repositories (DI).
function buildServices(opts = {}) {
  const deviceRepository = new InMemoryDeviceRepository();
  return {
    deviceRepository,
    pairing: new PairingService({ deviceRepository, ...opts }),
    remote: new RemoteService({ deviceRepository, now: opts.now }),
  };
}

function pairedStore(opts) {
  const { pairing: pairingSvc, remote, deviceRepository } = buildServices(opts);
  const pairing = pairingSvc.createPairing({ deviceName: 'Living room TV', platform: 'webos' });
  const claim = pairingSvc.claimPairing(pairing.pairingCode, { controllerName: 'Phone', userId: 'user-1' });
  return { store: pairingSvc, remote, deviceRepository, pairing, claim };
}

test('pairing code is single-use', () => {
  const { pairing: store } = buildServices();
  const { pairingCode } = store.createPairing({});
  assert.throws(() => store.claimPairing(pairingCode, {}), /Sign in/);
  const claim = store.claimPairing(pairingCode, { userId: 'user-1' });
  assert.ok(claim.controllerToken);
  assert.throws(() => store.claimPairing(pairingCode, { userId: 'user-1' }), /Invalid pairing code/);
});

test('pairing code expires', () => {
  let now = 1_000_000;
  const { pairing: store } = buildServices({ now: () => now, codeTtlMs: 5 * 60 * 1000 });
  const { pairingCode } = store.createPairing({});
  now += 5 * 60 * 1000 + 1;
  assert.throws(() => store.claimPairing(pairingCode, { userId: 'user-1' }), /expired/);
});

test('claim failures are rate-limited', () => {
  const { pairing: store } = buildServices();
  store.createPairing({});
  for (let i = 0; i < 10; i++) {
    assert.throws(() => store.claimPairing('ZZZZZZ', { sourceKey: '1.2.3.4', userId: 'user-1' }), /Invalid/);
  }
  assert.throws(() => store.claimPairing('ZZZZZZ', { sourceKey: '1.2.3.4', userId: 'user-1' }), /Too many/);
});

test('device and controller tokens have separate roles; only hashes stored', () => {
  const { store, deviceRepository, pairing, claim } = pairedStore();
  assert.equal(store.authenticate(pairing.deviceId, pairing.deviceToken), 'device');
  assert.equal(store.authenticate(pairing.deviceId, claim.controllerToken), 'controller');
  assert.equal(store.authenticate(pairing.deviceId, 'wrong'), null);
  const stored = JSON.stringify([...deviceRepository.devices.values()]);
  assert.ok(!stored.includes(pairing.deviceToken), 'raw device token must not be stored');
  assert.ok(!stored.includes(claim.controllerToken), 'raw controller token must not be stored');
});

test('command queue: encrypted + plaintext transport, poll, ack', async () => {
  const { remote: store, pairing } = pairedStore();
  const encryptedCommand = {
    algorithm: 'ECDH-ES+A256GCM',
    ephemeralPublicKeyJwk: { kty: 'EC', crv: 'P-256', x: 'AAAA', y: 'BBBB' },
    iv: 'AAAA', ciphertext: 'Q0lQSEVSVEVYVA',
  };
  const cmd = store.enqueueCommand(pairing.deviceId, { encryptedCommand });
  store.enqueueCommand(pairing.deviceId, { type: 'pause' });
  store.enqueueCommand(pairing.deviceId, { type: 'request_snapshot' });
  const pending = store.pendingCommands(pairing.deviceId);
  assert.equal(pending.length, 3);
  // TV poll returns commands exactly as stored: ciphertext only.
  assert.deepEqual(pending[0].encryptedCommand.ciphertext, 'Q0lQSEVSVEVYVA');
  assert.equal(pending[0].type, undefined);
  assert.ok(!JSON.stringify(pending).includes('Sports One'));
  assert.ok(store.ackCommand(pairing.deviceId, cmd.id));
  assert.deepEqual(store.pendingCommands(pairing.deviceId).map((c) => c.type),
    ['pause', 'request_snapshot']);
  // Long-poll resolves immediately when commands are already pending.
  await store.waitForCommands(pairing.deviceId, 1000);
});

test('commands reject plaintext play/favourite/channel/title metadata', () => {
  const { remote: store, pairing } = pairedStore();
  for (const bad of [
    { type: 'play', channel: { name: 'Sports One' } },
    { type: 'play' },
    { type: 'favourite', channel: { id: 'x' } },
    { type: 'pause', title: 'Sports One' },
    { type: 'pause', favourite: 'x' },
    { type: 'volume_up' },
    { encryptedCommand: { algorithm: 'ECDH-ES+A256GCM', iv: 'AAAA', ciphertext: 'AAAA' } },
    { type: 'pause', encryptedCommand: { algorithm: 'RSA-OAEP-256+A256GCM', wrappedKey: 'AAAA', iv: 'AAAA', ciphertext: 'AAAA' } },
    { encryptedCommand: { algorithm: 'RSA-OAEP-256+A256GCM', wrappedKey: 'AAAA', iv: 'AAAA', ciphertext: 'AAAA', title: 'X' } },
  ]) {
    assert.throws(() => store.enqueueCommand(pairing.deviceId, bad),
      /not allowed|not accepted|either|ephemeral|Unknown|must be/, JSON.stringify(bad));
  }
  assert.throws(() => store.enqueueCommand(pairing.deviceId,
    { type: 'pause', password: 'secret' }), /Credential field/);
  assert.equal(store.pendingCommands(pairing.deviceId).length, 0);
});

test('device state report: status only, nowPlaying/favourites rejected', () => {
  const { remote: store, pairing, deviceRepository } = pairedStore();
  const state = store.reportState(pairing.deviceId, { status: 'playing' });
  assert.equal(state.status, 'playing');
  assert.equal(state.nowPlaying, undefined);
  assert.equal(state.favourites, undefined);
  assert.throws(() => store.reportState(pairing.deviceId,
    { status: 'playing', nowPlaying: { name: 'Sports One' } }), /status only/);
  assert.throws(() => store.reportState(pairing.deviceId,
    { status: 'playing', favourites: ['abc'] }), /status only/);
  assert.throws(() => store.reportState(pairing.deviceId,
    { status: 'bogus' }), /status must be/);
  assert.throws(() => store.reportState(pairing.deviceId,
    { status: 'playing', username: 'alice' }), /Credential field/);
  const stored = JSON.stringify([...deviceRepository.devices.values()]);
  for (const banned of ['nowPlaying', 'favourites', 'catalogueId', 'Sports One']) {
    assert.ok(!stored.includes(banned), `device storage leaked ${banned}`);
  }
});

test('authenticateAny + device trending consent default off', () => {
  const { store, pairing } = pairedStore();
  assert.equal(store.authenticateAny(pairing.deviceToken).id, pairing.deviceId);
  assert.equal(store.authenticateAny('wrong'), null);
  assert.equal(store.getShareTrending(pairing.deviceId), false);
  assert.deepEqual(store.setShareTrending(pairing.deviceId, true),
    { deviceId: pairing.deviceId, shareTrending: true });
  assert.equal(store.getShareTrending(pairing.deviceId), true);
  assert.throws(() => store.setShareTrending(pairing.deviceId, 'yes'), /boolean/);
});

test('services depend on repository interface, not concrete storage (DI)', () => {
  // Minimal fake repository implementing only the documented interface.
  const devices = new Map(); const codes = new Map(); const failures = new Map();
  const fakeRepo = {
    saveDevice: (d) => devices.set(d.id, d) && d,
    getDevice: (id) => devices.get(id) || null,
    countDevices: () => devices.size,
    saveCode: (c, e) => codes.set(c, e),
    getCode: (c) => codes.get(c) || null,
    deleteCode: (c) => codes.delete(c),
    listDevicesByOwner: (u) => [...devices.values()].filter((d) => d.ownerUserId === u),
    deleteDevice: (id) => devices.delete(id),
    deleteCodesForDevice: (id) => { for (const [c, e] of codes) if (e.deviceId === id) codes.delete(c); },
    getClaimFailures: (k) => failures.get(k) || [],
    saveClaimFailures: (k, v) => failures.set(k, v),
  };
  const pairing = new PairingService({ deviceRepository: fakeRepo });
  const remote = new RemoteService({ deviceRepository: fakeRepo });
  const p = pairing.createPairing({});
  const claim = pairing.claimPairing(p.pairingCode, { userId: 'user-1' });
  assert.equal(pairing.authenticate(p.deviceId, claim.controllerToken), 'controller');
  remote.enqueueCommand(p.deviceId, { type: 'pause' });
  assert.equal(remote.pendingCommands(p.deviceId).length, 1);
  assert.throws(() => new PairingService({}), /requires a deviceRepository/);
  assert.throws(() => new RemoteService({}), /requires a deviceRepository/);
});
