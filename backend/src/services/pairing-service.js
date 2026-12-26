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
const { validatePublicKeyJwk } = require('../encrypted-payload');
const { cleanDevice } = require('../device-cleanup');
const { badRequest } = require('../validation');

const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no 0/O/1/I/L lookalikes
const DEFAULT_CODE_TTL_MS = 5 * 60 * 1000;
const MAX_CLAIM_FAILURES = 10;
const CLAIM_FAILURE_WINDOW_MS = 10 * 60 * 1000;

class PairingService {
  constructor({ deviceRepository, now = () => Date.now(), codeTtlMs = DEFAULT_CODE_TTL_MS, onRevokeDevice = null, protector = null }) {
    if (!deviceRepository) throw new Error('PairingService requires a deviceRepository');
    this.devices = deviceRepository;
    this.now = now;
    this.codeTtlMs = codeTtlMs;
    this.onRevokeDevice = onRevokeDevice; // e.g. delete pending credential relay
    const { DataProtector } = require('../data-protection');
    this.protector = protector || new DataProtector({});
  }

  // TV side: register and get a fresh pairing code + device token.
  // TV registers its public key with the pairing request so the phone can
  // encrypt playlist credentials to this TV only (backend relays ciphertext).
  createPairing({ deviceName = 'TV', platform = 'tv', publicKeyJwk = null } = {}) {
    const deviceToken = newToken();
    const device = this.devices.saveDevice({
      id: crypto.randomUUID(),
      name: String(deviceName).slice(0, 80),
      platform: String(platform).slice(0, 40),
      createdAt: new Date(this.now()).toISOString(),
      lastSeenAt: null,
      deviceTokenHash: sha256(deviceToken),
      ownerUserId: null, // set when an authenticated user claims the code
      publicKeyJwk: validatePublicKeyJwk(publicKeyJwk),
      onboardingStatus: 'waiting_pair',
      onboardingUpdatedAt: new Date(this.now()).toISOString(),
      controllerTokenHashes: [],
      commands: [],
      shareTrending: false, // blinded trending is opt-in, default off
      state: { status: 'idle', updatedAt: null },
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
    } while (this.devices.getCode(this._codeKey(code)));
    // Pairing codes are stored only as HMAC digests (like tokens).
    this.devices.saveCode(this._codeKey(code), { deviceId, expiresAt: this.now() + this.codeTtlMs });
    return code;
  }

  _codeKey(code) { return this.protector.hmac('pairing-code', String(code).toUpperCase()); }

  // Optional durability barrier (Postgres adapter): resolves when the
  // device + code writes are durable. HTTP create/claim await this so
  // a code is never displayed before it can be claimed after a
  // restart/deploy, and a claimed code stays single-use.
  async flushPersistence() {
    if (this.devices.flush) await this.devices.flush();
  }

  // Phone side: an authenticated user claims a code exactly once before it
  // expires, linking the TV to their account. A device already owned by a
  // different account cannot be claimed.
  claimPairing(code, { controllerName = 'Phone', sourceKey = 'unknown', userId } = {}) {
    if (!userId) {
      throw Object.assign(new Error('Sign in to pair a TV'), { status: 401 });
    }
    const failures = this.devices.getClaimFailures(this.protector.sourceHash(sourceKey))
      .filter((t) => this.now() - t < CLAIM_FAILURE_WINDOW_MS);
    if (failures.length >= MAX_CLAIM_FAILURES) {
      throw Object.assign(new Error('Too many failed pairing attempts; try again later'), { status: 429 });
    }
    const fail = (msg) => {
      failures.push(this.now());
      this.devices.saveClaimFailures(this.protector.sourceHash(sourceKey), failures);
      throw Object.assign(new Error(msg), { status: 400 });
    };
    const normalized = String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const entry = this.devices.getCode(this._codeKey(normalized));
    if (!entry) fail('Invalid pairing code');
    if (this.now() > entry.expiresAt) {
      this.devices.deleteCode(this._codeKey(normalized));
      fail('Pairing code expired; generate a new one on the TV');
    }
    const device = this.devices.getDevice(entry.deviceId);
    if (!device) { this.devices.deleteCode(this._codeKey(normalized)); fail('Pairing code invalid'); }
    if (device.ownerUserId && device.ownerUserId !== userId) fail('Pairing code invalid');
    this.devices.deleteCode(this._codeKey(normalized)); // single-use
    const controllerToken = newToken();
    device.ownerUserId = userId;
    cleanDevice(device);
    if (!['ready', 'loading_playlist'].includes(device.onboardingStatus)) {
      device.onboardingStatus = 'paired_waiting_playlist';
    }
    device.onboardingUpdatedAt = new Date(this.now()).toISOString();
    device.controllerTokenHashes.push({
      hash: sha256(controllerToken), name: String(controllerName).slice(0, 80), userId,
    });
    this.devices.saveDevice(device);
    return {
      deviceId: device.id, deviceName: device.name, platform: device.platform, controllerToken,
      // Phone encrypts playlist credentials to this key; null on old TV apps.
      publicKeyJwk: device.publicKeyJwk || null,
      onboardingStatus: device.onboardingStatus,
    };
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

  // Any valid device token (for account-less reads like blinded
  // trending): returns the device record or null. Device role only —
  // controller tokens do not qualify.
  authenticateAny(token) {
    if (!token || !this.devices.listDevices) return null;
    const hash = sha256(token);
    for (const device of this.devices.listDevices()) {
      if (device.deviceTokenHash && timingSafeEqualHex(hash, device.deviceTokenHash)) {
        cleanDevice(device);
        return device;
      }
    }
    return null;
  }

  deviceExists(deviceId) { return !!this.devices.getDevice(deviceId); }

  // Blinded-trending consent for this TV (opt-in, default off).
  getShareTrending(deviceId) {
    const device = this.devices.getDevice(deviceId);
    return !!device && device.shareTrending === true;
  }
  setShareTrending(deviceId, enabled) {
    const device = this.devices.getDevice(deviceId);
    if (!device) throw Object.assign(new Error('Device not found'), { status: 404 });
    if (typeof enabled !== 'boolean') throw badRequest('enabled must be a boolean');
    cleanDevice(device);
    device.shareTrending = enabled;
    this.devices.saveDevice(device);
    return { deviceId, shareTrending: device.shareTrending };
  }

  // TV (device token, enforced by caller) registers/rotates its public key.
  registerPublicKey(deviceId, publicKeyJwk) {
    const device = this.devices.getDevice(deviceId);
    if (!device) throw Object.assign(new Error('Device not found'), { status: 404 });
    const validated = validatePublicKeyJwk(publicKeyJwk);
    if (!validated) throw Object.assign(new Error('publicKeyJwk required'), { status: 400 });
    device.publicKeyJwk = validated;
    this.devices.saveDevice(device);
    return { deviceId, hasPublicKey: true };
  }

  // Owner's view of one TV, incl. the public key the phone encrypts to.
  getDeviceForOwner(deviceId, userId) {
    const device = this.devices.getDevice(deviceId);
    if (!device || !userId || device.ownerUserId !== userId) return null;
    cleanDevice(device);
    return {
      deviceId: device.id, deviceName: device.name, platform: device.platform,
      createdAt: device.createdAt, lastSeenAt: device.lastSeenAt,
      onboardingStatus: device.onboardingStatus || 'paired_waiting_playlist',
      shareTrending: device.shareTrending === true,
      publicKeyJwk: device.publicKeyJwk || null,
    };
  }
  countDevices() { return this.devices.countDevices(); }

  // Safe device facts for Settings/account screens (no tokens, no
  // credentials, no provider data). ownerUserId is for the HTTP layer
  // to resolve the paired account email; it is not sent to clients.
  infoForDevice(deviceId) {
    const device = this.devices.getDevice(deviceId);
    if (!device) return null;
    cleanDevice(device);
    return {
      deviceId: device.id, deviceName: device.name, platform: device.platform,
      createdAt: device.createdAt, lastSeenAt: device.lastSeenAt,
      onboardingStatus: device.onboardingStatus || 'waiting_pair',
      shareTrending: device.shareTrending === true,
      lastSyncAt: device.onboardingUpdatedAt || null,
      ownerUserId: device.ownerUserId || null,
    };
  }

  // Authorization: a user may only see/control devices they own.
  isOwner(deviceId, userId) {
    const device = this.devices.getDevice(deviceId);
    return !!device && !!userId && device.ownerUserId === userId;
  }

  listDevicesForUser(userId) {
    return this.devices.listDevicesByOwner(userId).map((d) => {
      cleanDevice(d);
      return {
        deviceId: d.id, deviceName: d.name, platform: d.platform,
        createdAt: d.createdAt, lastSeenAt: d.lastSeenAt,
        status: d.state.status,
        onboardingStatus: d.onboardingStatus || 'paired_waiting_playlist',
        shareTrending: d.shareTrending === true,
        hasPublicKey: !!d.publicKeyJwk,
      };
    });
  }

  // Revoke = delete device, its tokens, and any pending pairing codes.
  // Returns false when the device does not exist or is not the user's
  // (callers answer 404 either way — no cross-user enumeration).
  revokeDevice(deviceId, userId) {
    if (!this.isOwner(deviceId, userId)) return false;
    this.devices.deleteCodesForDevice(deviceId);
    if (this.onRevokeDevice) this.onRevokeDevice(deviceId);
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
