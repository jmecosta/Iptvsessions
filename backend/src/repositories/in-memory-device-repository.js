'use strict';
// Repository interface (duck-typed, dependency-inverted): services depend on
// these methods, not on storage details. Production swaps this in-memory
// implementation for a DB-backed one (devices, pairing codes with TTL,
// claim-failure counters) without touching service code.
//
// Interface:
//   saveDevice(device), getDevice(id), countDevices(), listDevices(),
//   listDevicesByOwner(userId), deleteDevice(id), deleteCodesForDevice(id)
//   saveCode(code, entry), getCode(code), deleteCode(code)
//   getClaimFailures(sourceKey), saveClaimFailures(sourceKey, timestamps)

class InMemoryDeviceRepository {
  constructor() {
    this.devices = new Map();
    this.codes = new Map();
    this.claimFailures = new Map();
  }
  saveDevice(device) { this.devices.set(device.id, device); return device; }
  getDevice(id) { return this.devices.get(id) || null; }
  countDevices() { return this.devices.size; }
  listDevices() { return [...this.devices.values()]; }
  listDevicesByOwner(userId) { return [...this.devices.values()].filter((d) => d.ownerUserId === userId); }
  deleteDevice(id) { return this.devices.delete(id); }
  deleteCodesForDevice(deviceId) {
    for (const [code, entry] of this.codes) if (entry.deviceId === deviceId) this.codes.delete(code);
  }
  saveCode(code, entry) { this.codes.set(code, entry); }
  getCode(code) { return this.codes.get(code) || null; }
  deleteCode(code) { this.codes.delete(code); }
  getClaimFailures(sourceKey) { return this.claimFailures.get(sourceKey) || []; }
  saveClaimFailures(sourceKey, timestamps) { this.claimFailures.set(sourceKey, timestamps); }
  pruneExpired(nowMs, failureWindowMs) {
    let removed = 0;
    for (const [code, entry] of this.codes) {
      if (nowMs > entry.expiresAt) { this.codes.delete(code); removed++; }
    }
    for (const [key, ts] of this.claimFailures) {
      const kept = ts.filter((t) => nowMs - t < failureWindowMs);
      if (kept.length) this.claimFailures.set(key, kept);
      else { this.claimFailures.delete(key); removed++; }
    }
    return removed;
  }
}

module.exports = { InMemoryDeviceRepository };
