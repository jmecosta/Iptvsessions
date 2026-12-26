'use strict';
// Repository interface for encrypted blobs (ciphertext only):
//   save(blob), get(key), list(), delete(key),
//   deleteByDevice(deviceId), deleteByOwner(ownerUserId),
//   pruneExpired(nowMs)
// A blob: {key, kind, deviceId, ownerUserId, ...ciphertext fields,
// updatedAt, expiresAt|null}. Kinds: 'preferences', 'snapshot-chunk'.
// Postgres adapter implements the same interface (encrypted_blobs).

class InMemoryEncryptedBlobRepository {
  constructor() { this.byKey = new Map(); }
  save(blob) { this.byKey.set(blob.key, blob); return blob; }
  get(key) { return this.byKey.get(key) || null; }
  list() { return [...this.byKey.values()]; }
  delete(key) { return this.byKey.delete(key); }
  deleteByDevice(deviceId) {
    let removed = 0;
    for (const [key, blob] of this.byKey) {
      if (blob.deviceId === deviceId) { this.byKey.delete(key); removed++; }
    }
    return removed;
  }
  deleteByOwner(ownerUserId) {
    let removed = 0;
    for (const [key, blob] of this.byKey) {
      if (ownerUserId && blob.ownerUserId === ownerUserId) { this.byKey.delete(key); removed++; }
    }
    return removed;
  }
  pruneExpired(nowMs) {
    let removed = 0;
    for (const [key, blob] of this.byKey) {
      if (blob.expiresAt && nowMs > blob.expiresAt) { this.byKey.delete(key); removed++; }
    }
    return removed;
  }
  // Test/inspection helper: everything currently stored, as plain objects.
  snapshot() { return JSON.parse(JSON.stringify(this.list())); }
}

module.exports = { InMemoryEncryptedBlobRepository };
