'use strict';
// Single responsibility: one-time encrypted relay phone -> TV.
//
// Purposes (zero backend catalogue metadata — payloads are ciphertext
// encrypted to the TV's public key, hybrid RSA-OAEP-256+A256GCM or
// ECDH-ES+A256GCM):
//   'tv-fetch'         {playlistUrl, providerBase, username, password};
//                      the TV downloads/parses the playlist itself.
//   'encrypted-import' {channels, credentials:{providerBase, username,
//                      password}} parsed on the phone/Android companion;
//                      the full catalogue travels inside the ciphertext,
//                      so this purpose gets a large ciphertext cap.
//   'device-sync'      {deviceSync:{playlist, sourceConfigs, prefs,
//                      favourites}} — device-to-device sync/restore
//                      bundle the phone re-encrypts to this TV after
//                      the user approves. Ciphertext only, ack-delete.
// This service only ever sees/stores ciphertext: plaintext credential or
// catalogue fields are rejected, nothing is logged, relays expire after
// a short TTL, are delivered at most once, and are deleted on ack.
// Depends on injected repositories + clock, never on HTTP.
const crypto = require('node:crypto');
const { assertNoCredentials, assertNoCardData, badRequest } = require('../validation');
const {
  ALGORITHMS, validatePublicKeyJwk, validateEncryptedPayload,
} = require('../encrypted-payload');

const RELAY_TTL_MS = 10 * 60 * 1000;
const PURPOSES = ['tv-fetch', 'encrypted-import', 'device-sync'];
// tv-fetch carries a playlist login OR a batch of source configs
// (up to 200 YouTube/Twitch subscriptions in one relay, ~64k chars
// ciphertext); encrypted-import carries a whole catalogue inside
// the ciphertext (body limit is 25 MB).
const MAX_CIPHERTEXT_CHARS = {
  'tv-fetch': 131072, 'encrypted-import': 20 * 1000 * 1000,
  // device-sync: phone -> TV restore/sync bundle (playlist login +
  // up to 400 source configs + prefs/favourites/hidden), ciphertext.
  'device-sync': 524288,
};

class CredentialRelayService {
  constructor({ relayRepository, deviceRepository, now = () => Date.now(), ttlMs = RELAY_TTL_MS }) {
    if (!relayRepository) throw new Error('CredentialRelayService requires a relayRepository');
    if (!deviceRepository) throw new Error('CredentialRelayService requires a deviceRepository');
    this.relays = relayRepository;
    this.devices = deviceRepository;
    this.now = now;
    this.ttlMs = ttlMs;
  }

  _ownedDevice(deviceId, userId) {
    const device = this.devices.getDevice(deviceId);
    // 404 for missing AND other users' devices: no enumeration.
    if (!device || !userId || device.ownerUserId !== userId) {
      throw Object.assign(new Error('Device not found'), { status: 404 });
    }
    return device;
  }

  // Phone side (session owner): store ciphertext for one delivery to the TV.
  // Re-uploading replaces any undelivered relay (e.g. playlist changed).
  upload(deviceId, userId, input = {}) {
    const device = this._ownedDevice(deviceId, userId);
    if (!device.publicKeyJwk) {
      throw Object.assign(
        new Error('TV has no encryption key registered; update/re-pair the TV app first'),
        { status: 409 });
    }
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw badRequest('relay must be a JSON object');
    }
    assertNoCredentials(input); // plaintext credential fields never accepted
    assertNoCardData(input);
    for (const key of Object.keys(input)) {
      if (!['purpose', 'algorithm', 'wrappedKey', 'ephemeralPublicKeyJwk', 'iv', 'ciphertext'].includes(key)) {
        throw badRequest(`Relay field not accepted (ciphertext only): ${key}`);
      }
    }
    const purpose = input.purpose == null ? 'encrypted-import' : String(input.purpose);
    if (!PURPOSES.includes(purpose)) {
      throw badRequest(`purpose must be one of: ${PURPOSES.join(', ')}`);
    }
    const payload = validateEncryptedPayload({
      algorithm: input.algorithm,
      wrappedKey: input.wrappedKey,
      ephemeralPublicKeyJwk: input.ephemeralPublicKeyJwk,
      iv: input.iv,
      ciphertext: input.ciphertext,
    }, { maxCiphertextChars: MAX_CIPHERTEXT_CHARS[purpose], label: 'relay' });
    const relay = {
      id: crypto.randomUUID(),
      deviceId,
      ownerUserId: userId,
      purpose,
      ...payload,
      createdAt: new Date(this.now()).toISOString(),
      expiresAt: this.now() + this.ttlMs,
      deliveredAt: null,
    };
    this.relays.save(relay);
    return { relayId: relay.id, purpose, expiresAt: new Date(relay.expiresAt).toISOString() };
  }

  hasPending(deviceId) {
    const relay = this.relays.getByDevice(deviceId);
    if (!relay) return false;
    if (this.now() > relay.expiresAt) { this.relays.deleteByDevice(deviceId); return false; }
    return !relay.deliveredAt;
  }

  // Non-sensitive relay kind for status UIs ('tv-fetch' | 'encrypted-import').
  pendingPurpose(deviceId) {
    return this.hasPending(deviceId)
      ? (this.relays.getByDevice(deviceId).purpose || 'encrypted-import') : null;
  }

  // TV side (device token, enforced by caller): deliver at most once.
  // The record stays until ack/TTL so ack can be verified, but the
  // ciphertext is never handed out a second time.
  fetch(deviceId) {
    const relay = this.relays.getByDevice(deviceId);
    if (!relay) return null;
    if (this.now() > relay.expiresAt) { this.relays.deleteByDevice(deviceId); return null; }
    if (relay.deliveredAt) {
      throw Object.assign(new Error('Credential relay already delivered'), { status: 410 });
    }
    const delivered = {
      relayId: relay.id,
      purpose: relay.purpose || 'encrypted-import',
      algorithm: relay.algorithm,
      wrappedKey: relay.wrappedKey || undefined,
      ephemeralPublicKeyJwk: relay.ephemeralPublicKeyJwk || undefined,
      iv: relay.iv,
      ciphertext: relay.ciphertext,
      expiresAt: new Date(relay.expiresAt).toISOString(),
    };
    relay.deliveredAt = new Date(this.now()).toISOString();
    // Ephemeral relay discard: wipe ciphertext/key material from storage
    // the moment it is delivered; only id/expiry remain for ack/TTL.
    relay.ciphertext = ''; relay.wrappedKey = null;
    relay.ephemeralPublicKeyJwk = null; relay.iv = '';
    this.relays.save(relay);
    return delivered;
  }

  // TV decrypted + stored locally: delete the relay immediately.
  ack(deviceId, relayId) {
    const relay = this.relays.getByDevice(deviceId);
    if (!relay || (relayId && relay.id !== relayId)) return false;
    return this.relays.deleteByDevice(deviceId);
  }

  deleteForDevice(deviceId) { return this.relays.deleteByDevice(deviceId); }
  deleteForDevices(deviceIds) { return this.relays.deleteForDevices(deviceIds); }
}

module.exports = {
  CredentialRelayService, validatePublicKeyJwk, RELAY_TTL_MS, ALGORITHMS,
  PURPOSES, MAX_CIPHERTEXT_CHARS,
};
