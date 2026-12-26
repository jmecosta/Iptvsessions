'use strict';
// Repository interface for account sync preferences (country/topic/order
// subset only — see SyncPreferencesService allowlist):
//   save(record), get(ownerUserId), deleteByOwner(ownerUserId)
// A record: {ownerUserId, preferences:{...allowlisted subset}, updatedAt}.
// Postgres adapter implements the same interface (sync_preferences).

class InMemorySyncPreferencesRepository {
  constructor() { this.byOwner = new Map(); }
  save(record) { this.byOwner.set(record.ownerUserId, record); return record; }
  get(ownerUserId) { return this.byOwner.get(ownerUserId) || null; }
  deleteByOwner(ownerUserId) { return this.byOwner.delete(ownerUserId) ? 1 : 0; }
  // Test/inspection helper: everything currently stored, as plain objects.
  snapshot() { return JSON.parse(JSON.stringify([...this.byOwner.values()])); }
}

module.exports = { InMemorySyncPreferencesRepository };
