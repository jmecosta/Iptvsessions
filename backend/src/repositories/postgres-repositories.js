'use strict';
/* Postgres repository adapters: same synchronous interfaces as the
   in-memory implementations (Liskov), backed by a write-through cache.
   init() loads every collection from Postgres at boot; each mutating
   method updates the cache (via super) and enqueues the durable write.
   Services cannot tell which implementation they received. */
const { Catalogue } = require('../catalogue');
const { InMemoryUserRepository } = require('./in-memory-user-repository');
const { InMemorySessionRepository } = require('./in-memory-session-repository');
const { InMemoryDeviceRepository } = require('./in-memory-device-repository');
const { InMemoryCatalogueRepository } = require('./in-memory-catalogue-repository');
const { InMemoryIdentityRepository } = require('./in-memory-identity-repository');
const { InMemoryRelayRepository } = require('./in-memory-relay-repository');
const { InMemoryTrendingRepository } = require('./in-memory-trending-repository');
const { InMemoryPreferencesRepository } = require('./in-memory-preferences-repository');

class PostgresUserRepository extends InMemoryUserRepository {
  constructor(store) { super(); this.store = store; }
  saveUser(user) { const r = super.saveUser(user); this.store.put('users', user.id, user); return r; }
  deleteUser(id) { const r = super.deleteUser(id); if (r) this.store.remove('users', id); return r; }
}

class PostgresSessionRepository extends InMemorySessionRepository {
  constructor(store) { super(); this.store = store; }
  saveSession(s) { const r = super.saveSession(s); this.store.put('sessions', s.tokenHash, s); return r; }
  deleteSessionByTokenHash(h) {
    const r = super.deleteSessionByTokenHash(h);
    if (r) this.store.remove('sessions', h);
    return r;
  }
  pruneExpired(nowMs) {
    const hashes = [...this.sessions.values()]
      .filter((s) => nowMs > s.expiresAt).map((s) => s.tokenHash);
    const r = super.pruneExpired(nowMs);
    for (const h of hashes) this.store.remove('sessions', h);
    return r;
  }
  deleteSessionsForUser(userId) {
    const hashes = [...this.sessions.values()]
      .filter((s) => s.userId === userId).map((s) => s.tokenHash);
    const r = super.deleteSessionsForUser(userId);
    for (const h of hashes) this.store.remove('sessions', h);
    return r;
  }
}

class PostgresDeviceRepository extends InMemoryDeviceRepository {
  constructor(store) { super(); this.store = store; }
  saveDevice(d) { const r = super.saveDevice(d); this.store.put('devices', d.id, d); return r; }
  deleteDevice(id) { const r = super.deleteDevice(id); if (r) this.store.remove('devices', id); return r; }
  saveCode(code, entry) { super.saveCode(code, entry); this.store.put('pairing_codes', code, entry); }
  deleteCode(code) { super.deleteCode(code); this.store.remove('pairing_codes', code); }
  deleteCodesForDevice(deviceId) {
    const codes = [...this.codes.entries()]
      .filter(([, e]) => e.deviceId === deviceId).map(([c]) => c);
    super.deleteCodesForDevice(deviceId);
    for (const c of codes) this.store.remove('pairing_codes', c);
  }
  pruneExpired(nowMs, failureWindowMs) {
    const codes = [...this.codes.entries()]
      .filter(([, e]) => nowMs > e.expiresAt).map(([c]) => c);
    const r = super.pruneExpired(nowMs, failureWindowMs);
    for (const c of codes) this.store.remove('pairing_codes', c);
    for (const [key, ts] of this.claimFailures) this.store.put('claim_failures', key, ts);
    return r;
  }
  saveClaimFailures(key, ts) {
    super.saveClaimFailures(key, ts);
    this.store.put('claim_failures', key, ts);
  }
}

class PostgresCatalogueRepository extends InMemoryCatalogueRepository {
  constructor(store) { super(); this.store = store; }
  save(catalogue) {
    const r = super.save(catalogue);
    this.store.put('catalogues', catalogue.id, catalogue.serialize());
    return r;
  }
  delete(id) { const r = super.delete(id); if (r) this.store.remove('catalogues', id); return r; }
  deleteByOwner(userId) {
    const ids = [...this.map.values()]
      .filter((c) => c.ownerUserId === userId).map((c) => c.id);
    const r = super.deleteByOwner(userId);
    for (const id of ids) this.store.remove('catalogues', id);
    return r;
  }
}

class PostgresIdentityRepository extends InMemoryIdentityRepository {
  constructor(store) { super(); this.store = store; }
  saveIdentity(identity) {
    const r = super.saveIdentity(identity); // throws 409 before any write
    this.store.put('oauth_identities', this._key(identity.provider, identity.subjectHash), identity);
    return r;
  }
  deleteIdentity(userId, provider) {
    const found = [...this.identities.values()]
      .find((i) => i.userId === userId && i.provider === provider);
    const r = super.deleteIdentity(userId, provider);
    if (r && found) this.store.remove('oauth_identities', this._key(found.provider, found.subjectHash));
    return r;
  }
  deleteIdentitiesForUser(userId) {
    const keys = [...this.identities.values()]
      .filter((i) => i.userId === userId).map((i) => this._key(i.provider, i.subjectHash));
    const r = super.deleteIdentitiesForUser(userId);
    for (const k of keys) this.store.remove('oauth_identities', k);
    return r;
  }
}

class PostgresRelayRepository extends InMemoryRelayRepository {
  constructor(store) { super(); this.store = store; }
  save(relay) { const r = super.save(relay); this.store.put('credential_relays', relay.deviceId, relay); return r; }
  deleteByDevice(deviceId) {
    const r = super.deleteByDevice(deviceId);
    if (r) this.store.remove('credential_relays', deviceId);
    return r;
  }
  deleteForDevices(deviceIds) {
    const r = super.deleteForDevices(deviceIds);
    for (const id of deviceIds) this.store.remove('credential_relays', id);
    return r;
  }
  pruneExpired(nowMs) {
    const ids = [...this.byDevice.values()]
      .filter((relay) => relay.expiresAt && nowMs > relay.expiresAt).map((relay) => relay.deviceId);
    const r = super.pruneExpired(nowMs);
    for (const id of ids) this.store.remove('credential_relays', id);
    return r;
  }
}

class PostgresTrendingRepository extends InMemoryTrendingRepository {
  constructor(store) { super(); this.store = store; }
  increment(key, meta, dayKey, nowMs) {
    const entry = super.increment(key, meta, dayKey, nowMs);
    this.store.put('trending', key, entry);
    return entry;
  }
  prune(keepDayKeys) {
    const before = new Set(this.entries.keys());
    super.prune(keepDayKeys);
    for (const key of before) {
      const entry = this.entries.get(key);
      if (entry) this.store.put('trending', key, entry);
      else this.store.remove('trending', key);
    }
  }
}

class PostgresPreferencesRepository extends InMemoryPreferencesRepository {
  constructor(store) { super(); this.store = store; }
  save(deviceId, prefs) {
    const r = super.save(deviceId, prefs);
    this.store.put('preferences', deviceId, prefs);
    return r;
  }
  delete(deviceId) { super.delete(deviceId); this.store.remove('preferences', deviceId); }
}

/* Build all adapters over one store and load the cache from Postgres.
   Expired sessions/pairing codes/relays are dropped on load. */
async function createPostgresRepositories(store, { now = () => Date.now(), protector = null } = {}) {
  await store.migrate();
  const repos = {
    userRepository: new PostgresUserRepository(store),
    sessionRepository: new PostgresSessionRepository(store),
    deviceRepository: new PostgresDeviceRepository(store),
    catalogueRepository: new PostgresCatalogueRepository(store),
    identityRepository: new PostgresIdentityRepository(store),
    relayRepository: new PostgresRelayRepository(store),
    trendingRepository: new PostgresTrendingRepository(store),
    preferencesRepository: new PostgresPreferencesRepository(store),
  };
  const [users, sessions, devices, codes, failures, catalogues,
    preferences, trending, identities, relays] = await Promise.all([
    store.loadAll('users'), store.loadAll('sessions'), store.loadAll('devices'),
    store.loadAll('pairing_codes'), store.loadAll('claim_failures'),
    store.loadAll('catalogues'), store.loadAll('preferences'),
    store.loadAll('trending'), store.loadAll('oauth_identities'),
    store.loadAll('credential_relays'),
  ]);
  for (const row of users) {
    const data = row.data;
    // Migrate plaintext-email rows to HMAC + encrypted display copy.
    if (protector && data.email && !data.emailHash) {
      data.emailHash = protector.emailHash(data.email);
      data.emailEnc = protector.encryptString(String(data.email).trim().toLowerCase());
      delete data.email;
      row.legacyPlaintext = true;
    }
    repos.userRepository.users.set(data.id, data);
    if (row.legacyPlaintext) store.put('users', data.id, data); // re-encrypt
  }
  for (const { data } of sessions) {
    if (data.expiresAt > now()) repos.sessionRepository.sessions.set(data.tokenHash, data);
    else store.remove('sessions', data.tokenHash);
  }
  for (const row of devices) {
    repos.deviceRepository.devices.set(row.data.id, row.data);
    if (row.legacyPlaintext) store.put('devices', row.data.id, row.data);
  }
  for (const { pk, data } of codes) {
    if (data.expiresAt > now()) repos.deviceRepository.codes.set(pk, data);
    else store.remove('pairing_codes', pk);
  }
  for (const { pk, data } of failures) repos.deviceRepository.claimFailures.set(pk, data);
  for (const row of catalogues) {
    const data = row.data;
    const catalogue = Catalogue.restore(data);
    if (row.legacyPlaintext) store.put('catalogues', catalogue.id, catalogue.serialize());
    repos.catalogueRepository.map.set(catalogue.id, catalogue);
    const n = /^cat-(\d+)$/.exec(catalogue.id);
    if (n) repos.catalogueRepository.counter =
      Math.max(repos.catalogueRepository.counter, parseInt(n[1], 10));
  }
  for (const row of preferences) {
    repos.preferencesRepository.byDevice.set(row.pk, row.data);
    if (row.legacyPlaintext) store.put('preferences', row.pk, row.data);
  }
  for (const row of trending) {
    repos.trendingRepository.entries.set(row.pk, row.data);
    if (row.legacyPlaintext) store.put('trending', row.pk, row.data);
  }
  for (const row of identities) {
    const data = row.data;
    let pk = row.pk;
    // Migrate raw subject/email rows; old pk embedded the raw subject.
    if (protector && data.subject && !data.subjectHash) {
      data.subjectHash = protector.subjectHash(data.provider, data.subject);
      data.emailEnc = protector.encryptString(data.email || null);
      delete data.subject;
      delete data.email;
      pk = `${data.provider}:${data.subjectHash}`;
      store.remove('oauth_identities', row.pk);
      row.legacyPlaintext = true;
    }
    repos.identityRepository.identities.set(pk, data);
    if (row.legacyPlaintext) store.put('oauth_identities', pk, data);
  }
  for (const { data } of relays) {
    if (data.expiresAt > now()) repos.relayRepository.byDevice.set(data.deviceId, data);
    else store.remove('credential_relays', data.deviceId);
  }
  return repos;
}

module.exports = {
  createPostgresRepositories,
  PostgresUserRepository, PostgresSessionRepository, PostgresDeviceRepository,
  PostgresCatalogueRepository, PostgresIdentityRepository, PostgresRelayRepository,
  PostgresTrendingRepository, PostgresPreferencesRepository,
};
