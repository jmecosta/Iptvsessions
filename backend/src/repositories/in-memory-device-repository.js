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
  // Unclaimed pairing devices whose code is gone and that are older
  // than this are orphans (code expired / TV regenerated): useless to
  // everyone, deleted by retention so they cannot accumulate (a TV
  // code-regeneration loop created 600+ by 2026-12-26).
  static ORPHAN_DEVICE_TTL_MS = 60 * 60 * 1000;
  orphanDeviceIds(nowMs) {
    const coded = new Set([...this.codes.values()].map((e) => e.deviceId));
    return [...this.devices.values()]
      .filter((d) => !d.ownerUserId && !coded.has(d.id)
        /* Never prune a device that was ever claimed (0.6.88):
           if a claim write was lost across a deploy, ownerUserId
           can be missing while controller tokens / onboarding
           state / lastSeenAt prove this TV was paired. Pruning
           it turned a recoverable stale claim into "TV no
           longer paired" with a dead device token. Only truly
           never-claimed pairing attempts are orphans. */
        && !(Array.isArray(d.controllerTokenHashes)
          && d.controllerTokenHashes.length)
        && !d.lastSeenAt
        && (!d.onboardingStatus || d.onboardingStatus === 'waiting_pair')
        && nowMs - Date.parse(d.createdAt || 0) > InMemoryDeviceRepository.ORPHAN_DEVICE_TTL_MS)
      .map((d) => d.id);
  }
  pruneExpired(nowMs, failureWindowMs) {
    let removed = 0;
    for (const [code, entry] of this.codes) {
      if (nowMs > entry.expiresAt) { this.codes.delete(code); removed++; }
    }
    for (const id of this.orphanDeviceIds(nowMs)) {
      this.devices.delete(id); removed++;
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
