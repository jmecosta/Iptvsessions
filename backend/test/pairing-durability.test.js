'use strict';
/* Regression (2026-12-26): TV displayed a pairing code, phone said
   "Invalid pairing code" for the same code. Pairing writes were
   fire-and-forget into a single serialized Postgres queue: a
   deploy/restart (or the new instance during deploy overlap) could
   lose / not yet see the code row. Create + claim must be durable
   before the HTTP response, and unrelated write backlog must not
   starve the pairing rows. */
const test = require('node:test');
const assert = require('node:assert/strict');

let newDb;
try { ({ newDb } = require('pg-mem')); } catch { newDb = null; }

const { buildServerAsync } = require('../server');
const { sessionFor } = require('./passwordless-helper');

function freshPool() {
  const db = newDb({ noAstCoverageCheck: true });
  const { Pool } = db.adapters.createPg();
  return new Pool();
}

async function listen(server) {
  await new Promise((resolve) => server.listen(0, resolve));
  return `http://127.0.0.1:${server.address().port}`;
}

test('pairing code claimable on a fresh instance immediately after create (deploy overlap)',
  { skip: !newDb && 'pg-mem not installed' }, async () => {
    const pool = freshPool();
    // Slow every write on the first instance: without a durability
    // barrier the code row is still in flight when the TV displays it.
    const slowPool = {
      query: async (...args) => {
        if (/^\s*(INSERT|DELETE)/i.test(args[0])) {
          await new Promise((r) => setTimeout(r, 60));
        }
        return pool.query(...args);
      },
    };
    const first = await buildServerAsync({ pgPool: slowPool });
    const session = sessionFor(first.authService, 'pairing@example.com');
    await first.postgresStore.flush(); // account/session durable
    const base1 = await listen(first.server);
    let pairing;
    try {
      const res = await fetch(`${base1}/pairing`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ deviceName: 'LG TV', platform: 'webos' }),
      });
      assert.equal(res.status, 201);
      pairing = await res.json();
      assert.match(pairing.pairingCode, /^[A-Z0-9]{6}$/);
    } finally { first.server.close(); }

    // New instance over the same DB, no manual flush: exactly the
    // restart/deploy-overlap moment the phone claimed in.
    const second = await buildServerAsync({ pgPool: pool });
    const base2 = await listen(second.server);
    try {
      const claim = await fetch(`${base2}/pairing/claim`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session.token}`,
        },
        body: JSON.stringify({ code: pairing.pairingCode, controllerName: 'Phone' }),
      });
      assert.equal(claim.status, 200, await claim.clone().text());
      const claimed = await claim.json();
      assert.equal(claimed.deviceId, pairing.deviceId);
      assert.ok(claimed.controllerToken);
    } finally { second.server.close(); }

    // Single-use is durable too: a third instance rejects the code.
    const third = await buildServerAsync({ pgPool: pool });
    const base3 = await listen(third.server);
    try {
      const again = await fetch(`${base3}/pairing/claim`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session.token}`,
        },
        body: JSON.stringify({ code: pairing.pairingCode, controllerName: 'Phone' }),
      });
      assert.equal(again.status, 400);
      assert.match((await again.json()).error, /Invalid pairing code/);
    } finally { third.server.close(); }
  });

test('orphan unclaimed pairing devices are pruned, claimed/fresh kept', () => {
  const { InMemoryDeviceRepository } = require('../src/repositories/in-memory-device-repository');
  const repo = new InMemoryDeviceRepository();
  const now = Date.now();
  const old = new Date(now - 2 * 60 * 60 * 1000).toISOString();
  repo.saveDevice({ id: 'orphan', ownerUserId: null, createdAt: old });
  repo.saveDevice({ id: 'claimed', ownerUserId: 'u1', createdAt: old });
  repo.saveDevice({ id: 'fresh', ownerUserId: null, createdAt: new Date(now).toISOString() });
  repo.saveDevice({ id: 'coded', ownerUserId: null, createdAt: old });
  repo.saveCode('hash-of-code', { deviceId: 'coded', expiresAt: now + 60000 });
  repo.pruneExpired(now, 10 * 60 * 1000);
  assert.equal(repo.getDevice('orphan'), null);
  assert.ok(repo.getDevice('claimed'));
  assert.ok(repo.getDevice('fresh'));
  assert.ok(repo.getDevice('coded'), 'device with a live code is not an orphan');
});

test('orphan prune never deletes an ever-claimed device', () => {
  const { InMemoryDeviceRepository } = require('../src/repositories/in-memory-device-repository');
  const repo = new InMemoryDeviceRepository();
  const now = Date.now();
  const old = new Date(now - 2 * 60 * 60 * 1000).toISOString();
  // Owner lost across a deploy, but claim markers remain.
  repo.saveDevice({ id: 'was-claimed', ownerUserId: null, createdAt: old,
    controllerTokenHashes: [{ hash: 'h', name: 'Phone', userId: 'u1' }],
    onboardingStatus: 'ready', lastSeenAt: old });
  repo.saveDevice({ id: 'seen', ownerUserId: null, createdAt: old,
    onboardingStatus: 'paired_waiting_playlist', lastSeenAt: old });
  repo.saveDevice({ id: 'never', ownerUserId: null, createdAt: old,
    onboardingStatus: 'waiting_pair', lastSeenAt: null,
    controllerTokenHashes: [] });
  repo.pruneExpired(now, 10 * 60 * 1000);
  assert.ok(repo.getDevice('was-claimed'), 'ever-claimed kept');
  assert.ok(repo.getDevice('seen'), 'paired-state kept');
  assert.equal(repo.getDevice('never'), null, 'true orphan pruned');
});

test('postgres flush surfaces write failures instead of swallowing', async () => {
  const { PostgresStore } = require('../src/repositories/postgres-store');
  const failing = new PostgresStore({
    pool: { query: async () => { throw Object.assign(
      new Error('db down'), { code: 'XX000' }); } },
    logger: { error: () => {} },
  });
  failing.put('devices', 'd1', { id: 'd1', ownerUserId: 'u1' });
  await assert.rejects(failing.flush(), /db down/);
  // Failure is reported once; a later flush with no writes resolves.
  await failing.flush();
  const ok = new PostgresStore({
    pool: { query: async () => ({ rows: [] }) },
    logger: { error: () => {} },
  });
  ok.put('devices', 'd2', { id: 'd2' });
  await ok.flush();
});
