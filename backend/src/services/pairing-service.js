'use strict';
// Single responsibility: TV<->phone pairing, device ownership, and scoped
// device/controller token authentication. Depends on a device repository
// interface + clock (injected), never on HTTP or concrete storage. Pairing
// codes are single-use, short-lived, and claim failures are rate-limited per
// source. Claiming requires an authenticated Kanalisto account (userId from
// AuthService); the TV itself never types a password and uses only its
// scoped device token.
const crypto = require('node:crypto');
const { sha256, newToken, timingSafeEqualHex } = require('../tokens');

const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no 0/O/1/I/L lookalikes
const DEFAULT_CODE_TTL_MS = 5 * 60 * 1000;
const MAX_CLAIM_FAILURES = 10;
const CLAIM_FAILURE_WINDOW_MS = 10 * 60 * 1000;

class PairingService {
  constructor({ deviceRepository, now = () => Date.now(), codeTtlMs = DEFAULT_CODE_TTL_MS }) {
    if (!deviceRepository) throw new Error('PairingService requires a deviceRepository');
    this.devices = deviceRepository;
    this.now = now;
    this.codeTtlMs = codeTtlMs;
  }

  // TV side: register and get a fresh pairing code + device token.
  createPairing({ deviceName = 'TV', platform = 'tv' } = {}) {
    const deviceToken = newToken();
    const device = this.devices.saveDevice({
      id: crypto.randomUUID(),
      name: String(deviceName).slice(0, 80),
      platform: String(platform).slice(0, 40),
      createdAt: new Date(this.now()).toISOString(),
      lastSeenAt: null,
      deviceTokenHash: sha256(deviceToken),
      ownerUserId: null, // set when an authenticated user claims the code
      controllerTokenHashes: [],
      commands: [],
      favourites: [],
      state: { status: 'idle', nowPlaying: null, updatedAt: null },
    });
    const pairingCode = this._issueCode(device.id);
    return {
      deviceId: device.id, deviceToken, pairingCode,
      expiresAt: new Date(this.now() + this.codeTtlMs).toISOString(),
    };
  }

  _issueCode(deviceId) {
    let code;
    do {
      code = Array.from(crypto.randomBytes(6), (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
    } while (this.devices.getCode(code));
    this.devices.saveCode(code, { deviceId, expiresAt: this.now() + this.codeTtlMs });
    return code;
  }

  // Phone side: an authenticated user claims a code exactly once before it
  // expires, linking the TV to their account. A device already owned by a
  // different account cannot be claimed.
  claimPairing(code, { controllerName = 'Phone', sourceKey = 'unknown', userId } = {}) {
    if (!userId) {
      throw Object.assign(new Error('Sign in to pair a TV'), { status: 401 });
    }
    const failures = this.devices.getClaimFailures(sourceKey)
      .filter((t) => this.now() - t < CLAIM_FAILURE_WINDOW_MS);
    if (failures.length >= MAX_CLAIM_FAILURES) {
      throw Object.assign(new Error('Too many failed pairing attempts; try again later'), { status: 429 });
    }
    const fail = (msg) => {
      failures.push(this.now());
      this.devices.saveClaimFailures(sourceKey, failures);
      throw Object.assign(new Error(msg), { status: 400 });
    };
    const normalized = String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const entry = this.devices.getCode(normalized);
    if (!entry) fail('Invalid pairing code');
    if (this.now() > entry.expiresAt) {
      this.devices.deleteCode(normalized);
      fail('Pairing code expired; generate a new one on the TV');
    }
    const device = this.devices.getDevice(entry.deviceId);
    if (!device) { this.devices.deleteCode(normalized); fail('Pairing code invalid'); }
    if (device.ownerUserId && device.ownerUserId !== userId) fail('Pairing code invalid');
    this.devices.deleteCode(normalized); // single-use
    const controllerToken = newToken();
    device.ownerUserId = userId;
    device.controllerTokenHashes.push({
      hash: sha256(controllerToken), name: String(controllerName).slice(0, 80), userId,
    });
    this.devices.saveDevice(device);
    return { deviceId: device.id, deviceName: device.name, platform: device.platform, controllerToken };
  }

  // Returns 'device' | 'controller' | null for a bearer token.
  authenticate(deviceId, token) {
    const device = this.devices.getDevice(deviceId);
    if (!device || !token) return null;
    const hash = sha256(token);
    if (timingSafeEqualHex(hash, device.deviceTokenHash)) return 'device';
    if (device.controllerTokenHashes.some((c) => timingSafeEqualHex(hash, c.hash))) return 'controller';
    return null;
  }

  deviceExists(deviceId) { return !!this.devices.getDevice(deviceId); }
  countDevices() { return this.devices.countDevices(); }

  // Authorization: a user may only see/control devices they own.
  isOwner(deviceId, userId) {
    const device = this.devices.getDevice(deviceId);
    return !!device && !!userId && device.ownerUserId === userId;
  }

  listDevicesForUser(userId) {
    return this.devices.listDevicesByOwner(userId).map((d) => ({
      deviceId: d.id, deviceName: d.name, platform: d.platform,
      createdAt: d.createdAt, lastSeenAt: d.lastSeenAt,
      status: d.state.status,
      nowPlaying: d.state.nowPlaying ? { name: d.state.nowPlaying.name } : null,
    }));
  }

  // Revoke = delete device, its tokens, and any pending pairing codes.
  // Returns false when the device does not exist or is not the user's
  // (callers answer 404 either way — no cross-user enumeration).
  revokeDevice(deviceId, userId) {
    if (!this.isOwner(deviceId, userId)) return false;
    this.devices.deleteCodesForDevice(deviceId);
    return this.devices.deleteDevice(deviceId);
  }

  // Account-deletion cascade.
  deleteDevicesForUser(userId) {
    let removed = 0;
    for (const device of this.devices.listDevicesByOwner(userId)) {
      if (this.revokeDevice(device.id, userId)) removed++;
    }
    return removed;
  }
}

module.exports = { PairingService, DEFAULT_CODE_TTL_MS };
