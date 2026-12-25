'use strict';
// Repository interface for encrypted credential relays:
//   save(relay), getByDevice(deviceId), deleteByDevice(deviceId),
//   deleteForDevices(deviceIds)
// A relay is ciphertext only (see CredentialRelayService). Production swaps
// this for a DB table with a TTL index; expiry is also enforced in the
// service so behaviour does not depend on the store's TTL machinery.

class InMemoryRelayRepository {
  constructor() { this.byDevice = new Map(); }
  save(relay) { this.byDevice.set(relay.deviceId, relay); return relay; }
  getByDevice(deviceId) { return this.byDevice.get(deviceId) || null; }
  deleteByDevice(deviceId) { return this.byDevice.delete(deviceId); }
  deleteForDevices(deviceIds) {
    let removed = 0;
    for (const id of deviceIds) if (this.byDevice.delete(id)) removed++;
    return removed;
  }
  // Test/inspection helper: everything currently stored, as plain objects.
  snapshot() { return [...this.byDevice.values()]; }
  pruneExpired(nowMs) {
    let removed = 0;
    for (const [id, relay] of this.byDevice) {
      if (relay.expiresAt && nowMs > relay.expiresAt) { this.byDevice.delete(id); removed++; }
    }
    return removed;
  }
}

module.exports = { InMemoryRelayRepository };
