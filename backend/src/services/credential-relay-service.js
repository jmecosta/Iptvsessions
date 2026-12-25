'use strict';
// Single responsibility: one-time encrypted credential relay phone -> TV.
//
// The phone encrypts {providerBase, username, password} — plus playlistUrl
// when the provider blocks browser fetch and the TV must download the M3U
// itself (purpose 'tv-fetch') — to the TV's public
// key (hybrid RSA-OAEP-256+A256GCM or ECDH-ES+A256GCM, see
// docs/ARCHITECTURE.md). This service only ever sees/stores ciphertext:
// plaintext credential fields are rejected, nothing is logged, relays expire
// after a short TTL, are delivered at most once, and are deleted on ack.
// Depends on injected repositories + clock, never on HTTP.
const crypto = require('node:crypto');
const { assertNoCredentials, badRequest } = require('../validation');

const RELAY_TTL_MS = 10 * 60 * 1000;
const ALGORITHMS = ['RSA-OAEP-256+A256GCM', 'ECDH-ES+A256GCM'];
const PURPOSES = ['credentials', 'tv-fetch'];
const MAX_FIELD_CHARS = 8192;

function assertBase64Url(value, field, { required = true } = {}) {
  if (value == null || value === '') {
    if (required) throw badRequest(`${field} is required (base64url ciphertext)`);
    return '';
  }
  const text = String(value);
  if (text.length > MAX_FIELD_CHARS || !/^[A-Za-z0-9_-]+={0,2}$/.test(text)) {
    throw badRequest(`${field} must be base64url, max ${MAX_FIELD_CHARS} chars`);
  }
  return text;
}

// Validate a TV public key JWK. Private components are rejected outright so
// a buggy/malicious client can never upload a private key to the backend.
function validatePublicKeyJwk(jwk) {
  if (jwk == null) return null;
  if (typeof jwk !== 'object' || Array.isArray(jwk)) throw badRequest('publicKeyJwk must be a JWK object');
  for (const priv of ['d', 'p', 'q', 'dp', 'dq', 'qi', 'oth']) {
    if (priv in jwk) throw badRequest('publicKeyJwk must not contain private key material');
  }
  const b64 = (v) => typeof v === 'string' && v.length <= 2048 && /^[A-Za-z0-9_-]+={0,2}$/.test(v);
  if (jwk.kty === 'RSA') {
    if (!b64(jwk.n) || !b64(jwk.e)) throw badRequest('RSA publicKeyJwk needs base64url n and e');
    return { kty: 'RSA', n: jwk.n, e: jwk.e, alg: 'RSA-OAEP-256', ext: true, key_ops: ['wrapKey', 'encrypt'] };
  }
  if (jwk.kty === 'EC') {
    if (jwk.crv !== 'P-256' || !b64(jwk.x) || !b64(jwk.y)) {
      throw badRequest('EC publicKeyJwk needs crv P-256 and base64url x and y');
    }
    return { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y, ext: true, key_ops: [] };
  }
  throw badRequest('publicKeyJwk kty must be RSA or EC');
}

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
    assertNoCredentials(input); // plaintext credential fields never accepted
    if ('providerBase' in input || 'provider' in input || 'host' in input
        || 'playlistUrl' in input || 'm3uUrl' in input) {
      throw badRequest('Provider details and playlist URL must be inside the encrypted payload, never plaintext');
    }
    const purpose = input.purpose == null ? 'credentials' : String(input.purpose);
    if (!PURPOSES.includes(purpose)) {
      throw badRequest(`purpose must be one of: ${PURPOSES.join(', ')}`);
    }
    const algorithm = String(input.algorithm || '');
    if (!ALGORITHMS.includes(algorithm)) {
      throw badRequest(`algorithm must be one of: ${ALGORITHMS.join(', ')}`);
    }
    const relay = {
      id: crypto.randomUUID(),
      deviceId,
      ownerUserId: userId,
      catalogueId: input.catalogueId ? String(input.catalogueId).slice(0, 128) : null,
      purpose,
      algorithm,
      // RSA: AES key wrapped with TV public key. ECDH: ephemeral public JWK.
      wrappedKey: assertBase64Url(input.wrappedKey, 'wrappedKey', { required: algorithm.startsWith('RSA') }),
      ephemeralPublicKeyJwk: algorithm.startsWith('ECDH')
        ? validatePublicKeyJwk(input.ephemeralPublicKeyJwk) : null,
      iv: assertBase64Url(input.iv, 'iv'),
      ciphertext: assertBase64Url(input.ciphertext, 'ciphertext'),
      createdAt: new Date(this.now()).toISOString(),
      expiresAt: this.now() + this.ttlMs,
      deliveredAt: null,
    };
    if (algorithm.startsWith('ECDH') && !relay.ephemeralPublicKeyJwk) {
      throw badRequest('ephemeralPublicKeyJwk is required for ECDH-ES+A256GCM');
    }
    this.relays.save(relay);
    return { relayId: relay.id, expiresAt: new Date(relay.expiresAt).toISOString() };
  }

  hasPending(deviceId) {
    const relay = this.relays.getByDevice(deviceId);
    if (!relay) return false;
    if (this.now() > relay.expiresAt) { this.relays.deleteByDevice(deviceId); return false; }
    return !relay.deliveredAt;
  }

  // Non-sensitive relay kind for status UIs ('credentials' | 'tv-fetch').
  pendingPurpose(deviceId) {
    return this.hasPending(deviceId)
      ? (this.relays.getByDevice(deviceId).purpose || 'credentials') : null;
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
    relay.deliveredAt = new Date(this.now()).toISOString();
    this.relays.save(relay);
    return {
      relayId: relay.id,
      catalogueId: relay.catalogueId,
      purpose: relay.purpose || 'credentials',
      algorithm: relay.algorithm,
      wrappedKey: relay.wrappedKey || undefined,
      ephemeralPublicKeyJwk: relay.ephemeralPublicKeyJwk || undefined,
      iv: relay.iv,
      ciphertext: relay.ciphertext,
      expiresAt: new Date(relay.expiresAt).toISOString(),
    };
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

module.exports = { CredentialRelayService, validatePublicKeyJwk, RELAY_TTL_MS, ALGORITHMS, PURPOSES };
