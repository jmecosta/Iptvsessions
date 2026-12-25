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

test('postgres repositories survive a restart (users/sessions/devices/catalogues/prefs/trending/oauth/relay)',
  { skip: !newDb && 'pg-mem not installed' }, async () => {
    const pool = freshPool();
    const store = new PostgresStore({ pool, logger: { error() {} }, protector: PROTECTOR });
    const repos = await createPostgresRepositories(store, { protector: PROTECTOR });

    repos.userRepository.saveUser({ id: 'u1', emailHash: PROTECTOR.emailHash('a@example.com'), emailEnc: PROTECTOR.encryptString('a@example.com'), passwordHash: 'scrypt$fake', emailVerified: false, createdAt: '2026-12-25T00:00:00Z' });
    repos.sessionRepository.saveSession({ tokenHash: 'hash1', userId: 'u1', createdAt: 1, expiresAt: Date.now() + 60000 });
    repos.sessionRepository.saveSession({ tokenHash: 'expired', userId: 'u1', createdAt: 1, expiresAt: Date.now() - 1000 });
    repos.deviceRepository.saveDevice({ id: 'd1', name: 'LG TV', ownerUserId: 'u1', catalogueId: 'cat-1', commands: [], favourites: [], state: { status: 'idle' } });
    repos.deviceRepository.saveCode('ABC123', { deviceId: 'd1', expiresAt: Date.now() + 60000 });
    const { Catalogue } = require('../src/catalogue');
    repos.catalogueRepository.save(Catalogue.fromMetadata('cat-1', 'Mine', [
      { name: 'FI| YLE TV1', group: 'Finland', tvgId: 'yle1', streamUrlTemplate: '/live/{username}/{password}/101.m3u8', logoPathTemplate: '' },
    ], 'a'.repeat(64), 'u1'));
    repos.preferencesRepository.save('d1', { preferences: { defaultCountry: 'FI', hiddenGroups: ['X'] }, updatedAt: 't' });
    repos.trendingRepository.increment('yle tv1', { title: 'YLE TV1', group: 'Finland' }, '2026-12-25', 123);
    repos.identityRepository.saveIdentity({ id: 'i1', provider: 'google', subjectHash: PROTECTOR.subjectHash('google', 'sub1'), userId: 'u1', emailEnc: PROTECTOR.encryptString('a@example.com') });
    repos.relayRepository.save({ id: 'r1', deviceId: 'd1', ciphertext: 'abc', expiresAt: Date.now() + 60000, deliveredAt: null });
    await store.flush();
    assert.equal(store.lastError, null);

    // "Restart": brand-new adapters over the same database.
    // Raw rows are ciphertext: no email, channel name, or device name.
    const raw = await pool.query('SELECT data FROM users');
    assert.ok(!JSON.stringify(raw.rows).includes('a@example.com'));
    const rawCat = await pool.query('SELECT data FROM catalogues');
    assert.ok(!JSON.stringify(rawCat.rows).includes('YLE TV1'));
    const store2 = new PostgresStore({ pool, logger: { error() {} }, protector: PROTECTOR });
    const repos2 = await createPostgresRepositories(store2, { protector: PROTECTOR });
    assert.equal(repos2.userRepository.getUserByEmailHash(PROTECTOR.emailHash('a@example.com')).id, 'u1');
    assert.equal(repos2.sessionRepository.getSessionByTokenHash('hash1').userId, 'u1');
    assert.equal(repos2.sessionRepository.getSessionByTokenHash('expired'), null); // pruned on load
    assert.equal(repos2.deviceRepository.getDevice('d1').ownerUserId, 'u1');
    assert.equal(repos2.deviceRepository.getCode('ABC123').deviceId, 'd1');
    const cat = repos2.catalogueRepository.get('cat-1');
    assert.equal(cat.ownerUserId, 'u1');
    assert.equal(cat.channels[0].streamUrlTemplate, '/live/{username}/{password}/101.m3u8');
    assert.equal(cat.search({ q: 'yle' }).length, 1); // index rebuilt
    assert.equal(repos2.catalogueRepository.nextId(), 'cat-2'); // counter restored
    assert.equal(repos2.preferencesRepository.get('d1').preferences.defaultCountry, 'FI');
    assert.equal(repos2.trendingRepository.list()[0].total, 1);
    assert.equal(repos2.identityRepository.getIdentity('google', PROTECTOR.subjectHash('google', 'sub1')).userId, 'u1');
    assert.equal(repos2.relayRepository.getByDevice('d1').ciphertext, 'abc');

    // Deletes persist too.
    repos2.userRepository.deleteUser('u1');
    repos2.catalogueRepository.deleteByOwner('u1');
    await store2.flush();
    const repos3 = await createPostgresRepositories(
      new PostgresStore({ pool, logger: { error() {} }, protector: PROTECTOR }),
      { protector: PROTECTOR });
    assert.equal(repos3.userRepository.getUserById('u1'), null);
    assert.equal(repos3.catalogueRepository.get('cat-1'), null);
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
    // Sample catalogue seeded once, not duplicated.
    assert.equal(second.catalogueService.listSummaries(null)
      .filter((c) => c.id === 'sample').length, 1);

    await new Promise((resolve) => second.server.listen(0, resolve));
    try {
      const res = await fetch(`http://127.0.0.1:${second.server.address().port}/health`);
      const health = await res.json();
      assert.equal(health.storage, 'postgres');
    } finally { second.server.close(); }
  });

test('no DATABASE_URL: in-memory fallback unchanged', async () => {
  const built = await buildServerAsync({ databaseUrl: '', passwordParams: FAST });
  assert.equal(built.postgresStore, undefined);
  const reg = await built.authService.register(
    { email: 'local@example.com', password: 'correct horse battery' }, { sourceKey: 'test' });
  assert.ok(reg.token);
});

test('GET /devices/:id/info: account email + catalogue + storage, no credentials', async () => {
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
      assert.equal(info.catalogue, null);
      assert.equal(info.storage, 'memory');
      assert.ok(!JSON.stringify(info).match(/password|tokenHash|provider/i));
    }
    const anon = await fetch(`${base}/devices/${pairing.deviceId}/info`);
    assert.equal(anon.status, 401);
  } finally { built.server.close(); }
});
