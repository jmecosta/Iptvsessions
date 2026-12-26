'use strict';
/* Postgres storage engine for the repository adapters.
   One table per collection (users, sessions, devices, pairing_codes,
   claim_failures, trending, oauth_identities, credential_relays,
   encrypted_blobs, sync_preferences (country/topic/order subset only);
   legacy catalogues/preferences tables are kept only
   so the boot migration can delete their rows), each row = primary key
   + JSONB document. The documents are exactly the objects the in-memory
   repositories hold (password hashes, token hashes, ciphertext relays
   and blobs, blinded trending tokens) — never playlist credentials,
   provider hosts, or catalogue metadata.
   Migrations are idempotent CREATE TABLE IF NOT EXISTS, run at boot.
   Writes go through per-row chains (write-through cache pattern:
   services keep their synchronous repository interfaces, reads are
   served from the cache loaded at boot, mutations persist async).
   Writes to the same row stay ordered; unrelated rows persist in
   parallel, so a backlog (e.g. hundreds of orphan pairing devices)
   can never starve a fresh pairing code behind minutes of queued
   writes that a restart/deploy then loses — the TV showed a code
   the phone was told was invalid (2026-12-26).
   A failed write is logged (collection + operation only, never data)
   and retried once; flush() lets callers await durability. */

const TABLES = [
  'users', 'sessions', 'devices', 'pairing_codes', 'claim_failures',
  'trending', 'oauth_identities', 'credential_relays', 'encrypted_blobs', 'sync_preferences',
  // Legacy collections: created if missing only so createPostgresRepositories
  // can load + delete every row (zero-metadata migration). Never written.
  'catalogues', 'preferences',
];

const { DataProtector } = require('../data-protection');

class PostgresStore {
  constructor({ pool, logger = console, protector = null } = {}) {
    if (!pool || typeof pool.query !== 'function') {
      throw new Error('PostgresStore requires a pg Pool (or compatible query())');
    }
    this.pool = pool;
    this.logger = logger;
    this.chains = new Map(); // `${table}:${pk}` -> tail promise (ordered per row)
    this.lastError = null;
    this.writeFailures = []; // surfaced by flush(), never swallowed
    // App-level AES-256-GCM encryption of every document at rest
    // (device names, accounts, ciphertext blobs...). A DB dump
    // without DATA_ENCRYPTION_KEY is ciphertext. See data-protection.js.
    this.protector = protector;
  }

  async migrate() {
    for (const table of TABLES) {
      await this.pool.query(
        `CREATE TABLE IF NOT EXISTS ${table} (` +
        'pk TEXT PRIMARY KEY, data JSONB NOT NULL, updated_at TIMESTAMPTZ)');
    }
    // Lookup indexes on document fields used by account/device queries.
    await this.pool.query(
      "CREATE INDEX IF NOT EXISTS users_email_hash_idx ON users ((data->>'emailHash'))");
    await this.pool.query(
      "CREATE INDEX IF NOT EXISTS devices_owner_idx ON devices ((data->>'ownerUserId'))");
    await this.pool.query(
      "CREATE INDEX IF NOT EXISTS encrypted_blobs_device_idx ON encrypted_blobs ((data->>'deviceId'))");
  }

  async loadAll(table) {
    const { rows } = await this.pool.query(`SELECT pk, data FROM ${table}`);
    return rows.map((r) => {
      const raw = typeof r.data === 'string' ? JSON.parse(r.data) : r.data;
      const legacyPlaintext = !!this.protector && this.protector.encryptionEnabled
        && !DataProtector.isEncrypted(raw);
      const data = this.protector ? this.protector.decryptJson(raw) : raw;
      return { pk: r.pk, data, legacyPlaintext };
    });
  }

  _enqueue(label, key, run) {
    const prev = this.chains.get(key) || Promise.resolve();
    const next = prev.then(async () => {
      try { await run(); } catch (first) {
        try { await run(); } catch (err) {
          this.lastError = err;
          this.writeFailures.push(err);
          this.logger.error(`postgres persist failed (${label}): ${err.code || err.message}`);
        }
      }
    });
    this.chains.set(key, next);
    // Drop settled tails so the map cannot grow without bound.
    next.then(() => { if (this.chains.get(key) === next) this.chains.delete(key); });
    return next;
  }

  put(table, pk, data) {
    // Snapshot now: callers keep mutating the live object afterwards.
    const stored = this.protector ? this.protector.encryptJson(data) : data;
    const snapshot = JSON.stringify(stored);
    return this._enqueue(`${table}.put`, `${table}:${pk}`, () => this.pool.query(
      `INSERT INTO ${table} (pk, data, updated_at) VALUES ($1, $2::jsonb, now()) ` +
      'ON CONFLICT (pk) DO UPDATE SET data = EXCLUDED.data, updated_at = now()',
      [String(pk), snapshot]));
  }

  remove(table, pk) {
    return this._enqueue(`${table}.delete`, `${table}:${pk}`, () =>
      this.pool.query(`DELETE FROM ${table} WHERE pk = $1`, [String(pk)]));
  }

  /* Durability barrier: resolves only when every queued write is
     durable. A write that failed twice is reported, not swallowed
     (0.6.88): pairing create/claim await flush, and a silently
     lost claim write + deploy left the TV unclaimed, then orphan
     pruning deleted it. Callers must retry instead of believing
     the pairing persisted. */
  async flush() {
    await Promise.all([...this.chains.values()]);
    if (this.writeFailures.length) {
      const failures = this.writeFailures.splice(0);
      throw failures[0];
    }
  }
}

function createPool(databaseUrl) {
  // Lazy require so local/test runs without DATABASE_URL never need pg.
  const { Pool } = require('pg');
  const isLocal = /@(localhost|127\.0\.0\.1|\[::1\])[:/]/.test(databaseUrl);
  return new Pool({
    connectionString: databaseUrl,
    // Neon/Render Postgres require TLS; local dev Postgres usually not.
    ssl: isLocal ? false : { rejectUnauthorized: true },
    max: 5,
  });
}

module.exports = { PostgresStore, createPool, TABLES };
