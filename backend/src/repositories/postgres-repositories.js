'use strict';
/* Postgres repository adapters: same synchronous interfaces as the
   in-memory implementations (Liskov), backed by a write-through cache.
   init() loads every collection from Postgres at boot; each mutating
   method updates the cache (via super) and enqueues the durable write.
   Services cannot tell which implementation they received. */
const { InMemoryUserRepository } = require('./in-memory-user-repository');
const { InMemorySessionRepository } = require('./in-memory-session-repository');
const { InMemoryDeviceRepository } = require('./in-memory-device-repository');
const { InMemoryIdentityRepository } = require('./in-memory-identity-repository');
const { InMemoryRelayRepository } = require('./in-memory-relay-repository');
const { InMemoryTrendingRepository } = require('./in-memory-trending-repository');
const { InMemoryEncryptedBlobRepository } = require('./in-memory-encrypted-blob-repository');
const { InMemorySyncPreferencesRepository } = require('./in-memory-sync-preferences-repository');
const { cleanDevice } = require('../device-cleanup');
const { validatePublicKeyJwk } = require('../encrypted-payload');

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
  // Durability barrier for pairing create/claim: the code the TV
  // displays (and its single-use deletion) must be in Postgres before
  // we answer, or a deploy/restart in between makes the displayed
  // code "invalid" on the phone.
  flush() { return this.store.flush(); }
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
    const deviceIdsBefore = new Set(this.devices.keys());
    const r = super.pruneExpired(nowMs, failureWindowMs);
    for (const c of codes) this.store.remove('pairing_codes', c);
    // Orphan unclaimed devices pruned by super: persist deletions.
    for (const id of deviceIdsBefore) {
      if (!this.devices.has(id)) this.store.remove('devices', id);
    }
    for (const [key, ts] of this.claimFailures) this.store.put('claim_failures', key, ts);
    return r;
  }
  saveClaimFailures(key, ts) {
    super.saveClaimFailures(key, ts);
    this.store.put('claim_failures', key, ts);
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
  increment(epochId, token, dayIndex) {
    const entry = super.increment(epochId, token, dayIndex);
    this.store.put('trending', InMemoryTrendingRepository.key(epochId, token), entry);
    return entry;
  }
  prune(currentEpochId) {
    const before = new Set(this.entries.keys());
    super.prune(currentEpochId);
    for (const key of before) {
      const entry = this.entries.get(key);
      if (entry) this.store.put('trending', key, entry);
      else this.store.remove('trending', key);
    }
  }
}

class PostgresEncryptedBlobRepository extends InMemoryEncryptedBlobRepository {
  constructor(store) { super(); this.store = store; }
  save(blob) {
    const r = super.save(blob);
    this.store.put('encrypted_blobs', blob.key, blob);
    return r;
  }
  delete(key) {
    const r = super.delete(key);
    if (r) this.store.remove('encrypted_blobs', key);
    return r;
  }
  deleteByDevice(deviceId) {
    const keys = [...this.byKey.values()]
      .filter((b) => b.deviceId === deviceId).map((b) => b.key);
    const r = super.deleteByDevice(deviceId);
    for (const k of keys) this.store.remove('encrypted_blobs', k);
    return r;
  }
  deleteByOwner(ownerUserId) {
    const keys = [...this.byKey.values()]
      .filter((b) => ownerUserId && b.ownerUserId === ownerUserId).map((b) => b.key);
    const r = super.deleteByOwner(ownerUserId);
    for (const k of keys) this.store.remove('encrypted_blobs', k);
    return r;
  }
  pruneExpired(nowMs) {
    const keys = [...this.byKey.values()]
      .filter((b) => b.expiresAt && nowMs > b.expiresAt).map((b) => b.key);
    const r = super.pruneExpired(nowMs);
    for (const k of keys) this.store.remove('encrypted_blobs', k);
    return r;
  }
}

class PostgresSyncPreferencesRepository extends InMemorySyncPreferencesRepository {
  constructor(store) { super(); this.store = store; }
  save(record) {
    const r = super.save(record);
    this.store.put('sync_preferences', record.ownerUserId, record);
    return r;
  }
  deleteByOwner(ownerUserId) {
    const r = super.deleteByOwner(ownerUserId);
    if (r) this.store.remove('sync_preferences', ownerUserId);
    return r;
  }
}

/* Build all adapters over one store and load the cache from Postgres.
   Expired sessions/pairing codes/relays/blobs are dropped on load.
   Zero-metadata migration on every boot (idempotent):
   - every row in legacy `catalogues` and `preferences` collections is
     deleted (catalogue metadata / legacy plaintext preferences are never
     kept; the allowlisted country/topic/order sync subset lives in
     sync_preferences instead);
   - legacy trending entries (title/group shaped, or not blinded-token
     shaped) are deleted;
   - devices are stripped of catalogueId/favourites/nowPlaying/command
     channel metadata and the cleaned device is persisted;
   - relays with a catalogueId or a retired purpose are deleted;
   - users gain shareTrending=false / phonePublicKeyJwk=null defaults. */
async function createPostgresRepositories(store, { now = () => Date.now(), protector = null } = {}) {
  await store.migrate();
  const repos = {
    userRepository: new PostgresUserRepository(store),
    sessionRepository: new PostgresSessionRepository(store),
    deviceRepository: new PostgresDeviceRepository(store),
    identityRepository: new PostgresIdentityRepository(store),
    relayRepository: new PostgresRelayRepository(store),
    trendingRepository: new PostgresTrendingRepository(store),
    blobRepository: new PostgresEncryptedBlobRepository(store),
    syncPreferencesRepository: new PostgresSyncPreferencesRepository(store),
  };
  const [users, sessions, devices, codes, failures, catalogues,
    preferences, trending, identities, relays, blobs, syncPreferences] = await Promise.all([
    store.loadAll('users'), store.loadAll('sessions'), store.loadAll('devices'),
    store.loadAll('pairing_codes'), store.loadAll('claim_failures'),
    store.loadAll('catalogues'), store.loadAll('preferences'),
    store.loadAll('trending'), store.loadAll('oauth_identities'),
    store.loadAll('credential_relays'), store.loadAll('encrypted_blobs'),
    store.loadAll('sync_preferences'),
  ]);
  // Zero-metadata migration: legacy catalogue/preference rows are deleted,
  // never loaded into any repository.
  for (const row of catalogues) store.remove('catalogues', row.pk);
  for (const row of preferences) store.remove('preferences', row.pk);
  for (const row of users) {
    const data = row.data;
    let changed = !!row.legacyPlaintext;
    // Migrate plaintext-email rows to HMAC + encrypted display copy.
    if (protector && data.email && !data.emailHash) {
      data.emailHash = protector.emailHash(data.email);
      data.emailEnc = protector.encryptString(String(data.email).trim().toLowerCase());
      delete data.email;
      changed = true;
    }
    if (typeof data.shareTrending !== 'boolean') { data.shareTrending = false; changed = true; }
    if (data.phonePublicKeyJwk === undefined) { data.phonePublicKeyJwk = null; changed = true; }
    if (data.phonePublicKeyJwk) {
      try { data.phonePublicKeyJwk = validatePublicKeyJwk(data.phonePublicKeyJwk); }
      catch { data.phonePublicKeyJwk = null; changed = true; }
    }
    repos.userRepository.users.set(data.id, data);
    if (changed) store.put('users', data.id, data);
  }
  for (const { data } of sessions) {
    if (data.expiresAt > now()) repos.sessionRepository.sessions.set(data.tokenHash, data);
    else store.remove('sessions', data.tokenHash);
  }
  for (const row of devices) {
    const cleaned = cleanDevice(row.data);
    repos.deviceRepository.devices.set(row.data.id, row.data);
    if (cleaned || row.legacyPlaintext) store.put('devices', row.data.id, row.data);
  }
  for (const { pk, data } of codes) {
    if (data.expiresAt > now()) repos.deviceRepository.codes.set(pk, data);
    else store.remove('pairing_codes', pk);
  }
  for (const { pk, data } of failures) repos.deviceRepository.claimFailures.set(pk, data);
  for (const row of trending) {
    const data = row.data;
    const blinded = data && Number.isInteger(data.epochId)
      && /^[0-9a-f]{64}$/.test(data.token || '')
      && data.days && typeof data.days === 'object' && !Array.isArray(data.days)
      && typeof data.total === 'number'
      && !('title' in data) && !('group' in data) && !('lastPlayedAt' in data) && !('key' in data);
    if (!blinded) { store.remove('trending', row.pk); continue; }
    // Keep only the four blinded fields, whatever else was stored.
    const entry = { epochId: data.epochId, token: data.token, days: data.days, total: data.total };
    const key = InMemoryTrendingRepository.key(entry.epochId, entry.token);
    repos.trendingRepository.entries.set(key, entry);
    if (key !== row.pk) store.remove('trending', row.pk);
    if (row.legacyPlaintext || key !== row.pk
        || Object.keys(data).length !== 4) store.put('trending', key, entry);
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
    const purposeOk = ['tv-fetch', 'encrypted-import'].includes(data.purpose);
    if (!(data.expiresAt > now()) || !purposeOk || 'catalogueId' in data) {
      store.remove('credential_relays', data.deviceId);
      continue;
    }
    repos.relayRepository.byDevice.set(data.deviceId, data);
  }
  for (const row of blobs) {
    const data = row.data;
    if (data.expiresAt && now() > data.expiresAt) {
      store.remove('encrypted_blobs', row.pk);
      continue;
    }
    repos.blobRepository.byKey.set(data.key || row.pk, data);
    if (row.legacyPlaintext) store.put('encrypted_blobs', data.key || row.pk, data);
  }
  for (const row of syncPreferences) {
    const data = row.data;
    // Only the allowlisted subset is ever loaded back (service also
    // re-sanitizes on read); anything else is dropped, not kept.
    if (!data || !data.ownerUserId || !data.preferences) {
      store.remove('sync_preferences', row.pk);
      continue;
    }
    repos.syncPreferencesRepository.byOwner.set(data.ownerUserId, data);
    if (row.legacyPlaintext) store.put('sync_preferences', data.ownerUserId, data);
  }
  return repos;
}

module.exports = {
  createPostgresRepositories,
  PostgresUserRepository, PostgresSessionRepository, PostgresDeviceRepository,
  PostgresIdentityRepository, PostgresRelayRepository, PostgresSyncPreferencesRepository,
  PostgresTrendingRepository, PostgresEncryptedBlobRepository,
};
