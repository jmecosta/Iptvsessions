'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { PairingService } = require('../src/services/pairing-service');
const { RemoteService } = require('../src/services/remote-service');
const { CatalogueService } = require('../src/services/catalogue-service');
const { InMemoryDeviceRepository } = require('../src/repositories/in-memory-device-repository');
const { InMemoryCatalogueRepository } = require('../src/repositories/in-memory-catalogue-repository');

// Composition helper: services wired with in-memory repositories (DI).
function buildServices(opts = {}) {
  const deviceRepository = new InMemoryDeviceRepository();
  return {
    deviceRepository,
    pairing: new PairingService({ deviceRepository, ...opts }),
    remote: new RemoteService({ deviceRepository, now: opts.now }),
  };
}
const { Catalogue } = require('../src/catalogue');
const { providerHash } = require('../src/parser');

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

test('command queue: enqueue, poll, ack removes from pending', async () => {
  const { remote: store, pairing } = pairedStore();
  const cmd = store.enqueueCommand(pairing.deviceId, {
    type: 'play',
    channel: { id: 'abc123', name: 'Sports One', group: 'Sports', streamUrlTemplate: '/live/{username}/{password}/42.m3u8' },
  });
  store.enqueueCommand(pairing.deviceId, { type: 'pause' });
  const pending = store.pendingCommands(pairing.deviceId);
  assert.equal(pending.length, 2);
  assert.equal(pending[0].channel.streamUrlTemplate, '/live/{username}/{password}/42.m3u8');
  assert.ok(store.ackCommand(pairing.deviceId, cmd.id));
  assert.deepEqual(store.pendingCommands(pairing.deviceId).map((c) => c.type), ['pause']);
  // Long-poll resolves immediately when commands are already pending.
  await store.waitForCommands(pairing.deviceId, 1000);
});

test('commands reject credentials and credentialed/host templates', () => {
  const { remote: store, pairing } = pairedStore();
  assert.throws(() => store.enqueueCommand(pairing.deviceId,
    { type: 'play', channel: { name: 'X', password: 'secret' } }), /Credential field/);
  assert.throws(() => store.enqueueCommand(pairing.deviceId,
    { type: 'play', channel: { name: 'X', streamUrlTemplate: 'https://provider.example/live/u/p/1.m3u8' } }), /path template/);
  assert.throws(() => store.enqueueCommand(pairing.deviceId,
    { type: 'play', channel: { name: 'X', streamUrlTemplate: '/live/realuser/realpass/1.m3u8' } }), /non-placeholder/);
  assert.throws(() => store.enqueueCommand(pairing.deviceId, { type: 'volume_up' }), /Unknown command/);
});

test('device state report: now playing + favourites, no credentials', () => {
  const { remote: store, pairing } = pairedStore();
  const state = store.reportState(pairing.deviceId, {
    status: 'playing',
    nowPlaying: { id: 'abc123', name: 'Sports One', group: 'Sports' },
    favourites: ['abc123'],
  });
  assert.equal(state.status, 'playing');
  assert.equal(state.nowPlaying.name, 'Sports One');
  assert.deepEqual(state.favourites, ['abc123']);
  assert.throws(() => store.reportState(pairing.deviceId, { status: 'playing', username: 'alice' }), /Credential field/);
});

test('credential-free catalogue: metadata ingest stores no host/credentials', () => {
  const hash = providerHash('https://provider.example:8080/get.php?username=alice&password=secret');
  assert.match(hash, /^[a-f0-9]{64}$/);
  assert.equal(hash, providerHash('provider.example:8080')); // stable, host-only
  const cat = Catalogue.fromMetadata('m', 'Meta', [
    { name: 'Sports One', group: 'Sports', tvgId: 's1', streamUrlTemplate: '/live/{username}/{password}/42.m3u8' },
  ], hash);
  const stored = JSON.stringify(cat.channels) + cat.providerHash;
  assert.ok(!stored.includes('provider.example'));
  assert.ok(!stored.includes('alice') && !stored.includes('secret'));
  assert.equal(cat.search({ q: 'sports' })[0].streamUrlTemplate, '/live/{username}/{password}/42.m3u8');
  assert.throws(() => Catalogue.fromMetadata('m2', 'Bad', [
    { name: 'X', group: 'G', streamUrlTemplate: 'https://provider.example/live/alice/secret/1.m3u8' },
  ], hash), /path template/);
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

test('CatalogueService ingests/searches via injected repository', () => {
  const svc = new CatalogueService({ catalogueRepository: new InMemoryCatalogueRepository() });
  const cat = svc.addFromMetadata('Meta', [
    { name: 'Sports One', group: 'Sports', streamUrlTemplate: '/live/{username}/{password}/1.m3u8' },
  ], providerHash('provider.example'));
  assert.equal(svc.count(), 1);
  assert.equal(svc.get(cat.id).search({ q: 'sports' })[0].name, 'Sports One');
  assert.equal(svc.listSummaries()[0].channelCount, 1);
  assert.throws(() => new CatalogueService({}), /requires a catalogueRepository/);
});
