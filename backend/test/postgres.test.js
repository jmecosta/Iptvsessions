'use strict';
/* Postgres persistence via pg-mem (in-process Postgres): real SQL,
   migrations, write-through adapters, restart = new adapters over the
   same database. Skipped when pg-mem devDependency is not installed. */
const test = require('node:test');
const assert = require('node:assert/strict');

let newDb;
try { ({ newDb } = require('pg-mem')); } catch { newDb = null; }

const { PostgresStore } = require('../src/repositories/postgres-store');
const { createPostgresRepositories } = require('../src/repositories/postgres-repositories');
const { buildServerAsync } = require('../server');
const { DataProtector } = require('../src/data-protection');
const PROTECTOR = new DataProtector({
  pepper: 'test-pepper-at-least-32-characters-long',
  encryptionKey: Buffer.alloc(32, 7).toString('base64'),
});

const FAST = { N: 1024, r: 8, p: 1, keylen: 32 };

function freshPool() {
  const db = newDb({ noAstCoverageCheck: true }); // pg-mem constraint AST false positives
  const { Pool } = db.adapters.createPg();
  return new Pool();
}

test('postgres repositories survive a restart (users/sessions/devices/blobs/trending/oauth/relay)',
  { skip: !newDb && 'pg-mem not installed' }, async () => {
    const pool = freshPool();
    const store = new PostgresStore({ pool, logger: { error() {} }, protector: PROTECTOR });
    const repos = await createPostgresRepositories(store, { protector: PROTECTOR });

    repos.userRepository.saveUser({ id: 'u1', emailHash: PROTECTOR.emailHash('a@example.com'), emailEnc: PROTECTOR.encryptString('a@example.com'), passwordHash: 'scrypt$fake', emailVerified: false, createdAt: '2026-12-25T00:00:00Z' });
    repos.sessionRepository.saveSession({ tokenHash: 'hash1', userId: 'u1', createdAt: 1, expiresAt: Date.now() + 60000 });
    repos.sessionRepository.saveSession({ tokenHash: 'expired', userId: 'u1', createdAt: 1, expiresAt: Date.now() - 1000 });
    repos.deviceRepository.saveDevice({ id: 'd1', name: 'LG TV', ownerUserId: 'u1', commands: [], shareTrending: true, state: { status: 'idle', updatedAt: null } });
    repos.deviceRepository.saveCode('ABC123', { deviceId: 'd1', expiresAt: Date.now() + 60000 });
    repos.blobRepository.save({ key: 'preferences:d1', kind: 'preferences', deviceId: 'd1', ownerUserId: 'u1',
      encryptedPreferences: { algorithm: 'ECDH-ES+A256GCM', ephemeralPublicKeyJwk: { kty: 'EC', crv: 'P-256', x: 'AAAA', y: 'BBBB' }, iv: 'AAAA', ciphertext: 'Q0lQSEVSVEVYVA' },
      updatedAt: 't', expiresAt: null });
    const epochId = Math.floor(Date.now() / (7 * 24 * 3600 * 1000));
    repos.trendingRepository.increment(epochId, 'a'.repeat(64), 0);
    repos.identityRepository.saveIdentity({ id: 'i1', provider: 'google', subjectHash: PROTECTOR.subjectHash('google', 'sub1'), userId: 'u1', emailEnc: PROTECTOR.encryptString('a@example.com') });
    repos.relayRepository.save({ id: 'r1', deviceId: 'd1', purpose: 'tv-fetch', algorithm: 'RSA-OAEP-256+A256GCM', wrappedKey: 'AAAA', iv: 'AAAA', ciphertext: 'abc', expiresAt: Date.now() + 60000, deliveredAt: null });
    await store.flush();
    assert.equal(store.lastError, null);

    // "Restart": brand-new adapters over the same database.
    // Raw rows are ciphertext: no email, channel name, or device name.
    const raw = await pool.query('SELECT data FROM users');
    assert.ok(!JSON.stringify(raw.rows).includes('a@example.com'));
    const rawDev = await pool.query('SELECT data FROM devices');
    assert.ok(!JSON.stringify(rawDev.rows).includes('LG TV'));
    const store2 = new PostgresStore({ pool, logger: { error() {} }, protector: PROTECTOR });
    const repos2 = await createPostgresRepositories(store2, { protector: PROTECTOR });
    assert.equal(repos2.userRepository.getUserByEmailHash(PROTECTOR.emailHash('a@example.com')).id, 'u1');
    assert.equal(repos2.sessionRepository.getSessionByTokenHash('hash1').userId, 'u1');
    assert.equal(repos2.sessionRepository.getSessionByTokenHash('expired'), null); // pruned on load
    assert.equal(repos2.deviceRepository.getDevice('d1').ownerUserId, 'u1');
    assert.equal(repos2.deviceRepository.getCode('ABC123').deviceId, 'd1');
    assert.equal(repos2.deviceRepository.getDevice('d1').shareTrending, true);
    assert.equal(repos2.blobRepository.get('preferences:d1')
      .encryptedPreferences.ciphertext, 'Q0lQSEVSVEVYVA');
    assert.equal(repos2.trendingRepository.list()[0].total, 1);
    assert.deepEqual(Object.keys(repos2.trendingRepository.list()[0]).sort(),
      ['days', 'epochId', 'token', 'total']);
    assert.equal(repos2.identityRepository.getIdentity('google', PROTECTOR.subjectHash('google', 'sub1')).userId, 'u1');
    assert.equal(repos2.relayRepository.getByDevice('d1').ciphertext, 'abc');

    // Deletes persist too.
    repos2.userRepository.deleteUser('u1');
    repos2.blobRepository.deleteByOwner('u1');
    await store2.flush();
    const repos3 = await createPostgresRepositories(
      new PostgresStore({ pool, logger: { error() {} }, protector: PROTECTOR }),
      { protector: PROTECTOR });
    assert.equal(repos3.userRepository.getUserById('u1'), null);
    assert.equal(repos3.blobRepository.get('preferences:d1'), null);
  });

test('buildServerAsync with DATABASE_URL pool: account survives restart, health says postgres',
  { skip: !newDb && 'pg-mem not installed' }, async () => {
    const pool = freshPool();
    const first = await buildServerAsync({ pgPool: pool, passwordParams: FAST });
    const reg = await first.authService.register(
      { email: 'jorge@example.com', password: 'correct horse battery' }, { sourceKey: 'test' });
    assert.ok(reg.token);
    await first.postgresStore.flush();

    const second = await buildServerAsync({ pgPool: pool, passwordParams: FAST });
    // Same session token still valid, same account can log in again.
    assert.equal(second.authService.authenticate(reg.token).email, 'jorge@example.com');
    const login = second.authService.login(
      { email: 'jorge@example.com', password: 'correct horse battery' }, { sourceKey: 'test' });
    assert.equal(login.user.email, 'jorge@example.com');
    // No sample catalogue is seeded (zero backend catalogue metadata).
    assert.equal(second.catalogueService, undefined);

    await new Promise((resolve) => second.server.listen(0, resolve));
    try {
      const res = await fetch(`http://127.0.0.1:${second.server.address().port}/health`);
      const health = await res.json();
      assert.equal(health.storage, 'postgres');
      assert.equal(health.catalogues, 0);
    } finally { second.server.close(); }
  });

test('no DATABASE_URL: in-memory fallback unchanged', async () => {
  const built = await buildServerAsync({ databaseUrl: '', passwordParams: FAST });
  assert.equal(built.postgresStore, undefined);
  const reg = await built.authService.register(
    { email: 'local@example.com', password: 'correct horse battery' }, { sourceKey: 'test' });
  assert.ok(reg.token);
});

test('GET /devices/:id/info: account email + device + storage, no catalogue/credentials', async () => {
  const { buildServer } = require('../server');
  const built = buildServer({ passwordParams: FAST });
  const reg = await built.authService.register(
    { email: 'owner@example.com', password: 'correct horse battery' }, { sourceKey: 't' });
  const pairing = built.pairingService.createPairing({ deviceName: 'LG TV', platform: 'webos' });
  built.pairingService.claimPairing(pairing.pairingCode,
    { userId: reg.user.id, sourceKey: 't' });
  await new Promise((r) => built.server.listen(0, r));
  const base = `http://127.0.0.1:${built.server.address().port}`;
  try {
    // Device token (TV Settings) and owner session (phone) both work.
    for (const token of [pairing.deviceToken, reg.token]) {
      const res = await fetch(`${base}/devices/${pairing.deviceId}/info`,
        { headers: { Authorization: `Bearer ${token}` } });
      assert.equal(res.status, 200);
      const info = await res.json();
      assert.equal(info.account.email, 'owner@example.com');
      assert.equal(info.device.deviceName, 'LG TV');
      assert.equal(info.catalogue, undefined);
      assert.equal(info.device.shareTrending, false);
      assert.equal(info.storage, 'memory');
      assert.ok(!JSON.stringify(info).match(/password|tokenHash|provider/i));
    }
    const anon = await fetch(`${base}/devices/${pairing.deviceId}/info`);
    assert.equal(anon.status, 401);
  } finally { built.server.close(); }
});

test('zero-metadata migration: legacy catalogues/prefs/trending deleted, device stripped',
  { skip: !newDb && 'pg-mem not installed' }, async () => {
    const pool = freshPool();
    const store = new PostgresStore({ pool, logger: { error() {} }, protector: PROTECTOR });
    await store.migrate();
    // Seed pre-migration rows directly (encrypted at rest like prod).
    store.put('catalogues', 'cat-1', { id: 'cat-1', name: 'Mine', ownerUserId: 'u1',
      providerHash: 'a'.repeat(64),
      channels: [{ name: 'Finland One', group: 'Finland', streamUrlTemplate: '/live/{username}/{password}/1.m3u8' }] });
    store.put('preferences', 'd1', { preferences: { favourites: ['x'], hiddenGroups: ['G'] }, updatedAt: 't' });
    store.put('preferences', 'account:u1', { preferences: { defaultCountry: 'FI' }, updatedAt: 't' });
    store.put('trending', 'finland one', { key: 'finland one', title: 'Finland One',
      group: 'Finland', days: { '2026-12-25': 9 }, total: 9, lastPlayedAt: 123 });
    const epochId = Math.floor(Date.now() / (7 * 24 * 3600 * 1000));
    store.put('trending', `${epochId}:${'b'.repeat(64)}`,
      { epochId, token: 'b'.repeat(64), days: { 0: 6 }, total: 6 });
    store.put('devices', 'd1', { id: 'd1', name: 'LG TV', ownerUserId: 'u1',
      catalogueId: 'cat-1', favourites: ['Finland One'],
      onboardingStatus: 'loading_catalogue',
      commands: [
        { id: 'c1', type: 'play', channel: { name: 'Finland One' }, createdAt: 't', deliveredAt: null, ackedAt: null },
        { id: 'c2', type: 'pause', createdAt: 't', deliveredAt: null, ackedAt: null },
        { id: 'c3', encryptedCommand: { algorithm: 'RSA-OAEP-256+A256GCM', wrappedKey: 'AAAA', iv: 'AAAA', ciphertext: 'AAAA' }, createdAt: 't', deliveredAt: null, ackedAt: null },
      ],
      controllerTokenHashes: [],
      state: { status: 'playing', nowPlaying: { name: 'Finland One' }, updatedAt: 't' } });
    store.put('credential_relays', 'd1', { id: 'r1', deviceId: 'd1', catalogueId: 'cat-1',
      purpose: 'credentials', ciphertext: 'abc', expiresAt: Date.now() + 60000, deliveredAt: null });
    store.put('users', 'u1', { id: 'u1', emailHash: PROTECTOR.emailHash('a@example.com'),
      emailEnc: PROTECTOR.encryptString('a@example.com'), passwordHash: 'x', createdAt: 't' });
    await store.flush();

    const store2 = new PostgresStore({ pool, logger: { error() {} }, protector: PROTECTOR });
    const repos = await createPostgresRepositories(store2, { protector: PROTECTOR });
    await store2.flush();

    // Legacy collections emptied in the database itself.
    for (const table of ['catalogues', 'preferences']) {
      const { rows } = await pool.query(`SELECT pk FROM ${table}`);
      assert.equal(rows.length, 0, `${table} not emptied`);
    }
    // Only the blinded trending entry survives.
    assert.equal(repos.trendingRepository.list().length, 1);
    assert.equal(repos.trendingRepository.list()[0].token, 'b'.repeat(64));
    const rawTrending = await pool.query('SELECT pk FROM trending');
    assert.equal(rawTrending.rows.length, 1);
    // Device stripped + persisted cleaned.
    const device = repos.deviceRepository.getDevice('d1');
    assert.equal(device.catalogueId, undefined);
    assert.equal(device.favourites, undefined);
    assert.deepEqual(device.state, { status: 'playing', updatedAt: 't' });
    assert.equal(device.onboardingStatus, 'loading_playlist');
    assert.equal(device.shareTrending, false);
    assert.deepEqual(device.commands.map((c) => c.id), ['c2', 'c3']);
    const repos3 = await createPostgresRepositories(
      new PostgresStore({ pool, logger: { error() {} }, protector: PROTECTOR }),
      { protector: PROTECTOR });
    const reloaded = JSON.stringify(repos3.deviceRepository.getDevice('d1'));
    for (const banned of ['catalogueId', 'favourites', 'nowPlaying', 'Finland One']) {
      assert.ok(!reloaded.includes(banned), `persisted device leaked ${banned}`);
    }
    // Legacy relay deleted; user defaults added.
    assert.equal(repos.relayRepository.getByDevice('d1'), null);
    assert.equal(repos.userRepository.getUserById('u1').shareTrending, false);
    assert.equal(repos.userRepository.getUserById('u1').phonePublicKeyJwk, null);
  });
