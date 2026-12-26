'use strict';
// Single responsibility: encrypted blob relay — per-device encrypted
// preferences (phone -> TV), chunked encrypted catalogue snapshots
// (TV -> phone), and device-sync bundles (TV -> phone). The backend
// stores ciphertext only: plaintext preference fields / catalogue
// metadata are rejected, snapshot chunks expire after 24h, sync
// bundles after 7d (ack-deleted once the phone decrypts them), and a
// newer snapshot replaces any older one for the device.
const { validateEncryptedPayload } = require('../encrypted-payload');
const { assertNoCredentials, assertNoCardData, badRequest } = require('../validation');

const SNAPSHOT_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_SNAPSHOT_CHUNKS = 128;
const MAX_CHUNK_CIPHERTEXT_CHARS = 400000;
const MAX_PREFERENCES_CIPHERTEXT_CHARS = 262144;
// Device-to-device sync bundle (TV -> phone): sources + playlist
// login + prefs/favourites/hidden, encrypted to the phone key.
// Relay only — the phone ack-deletes it after decrypting into its
// encrypted local store; TTL bounds ciphertext if the phone is gone.
const SYNC_BUNDLE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_SYNC_BUNDLE_CIPHERTEXT_CHARS = 524288;

function rejectUnknownFields(input, allowed, label) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw badRequest(`${label} must be a JSON object`);
  }
  assertNoCredentials(input);
  assertNoCardData(input);
  for (const key of Object.keys(input)) {
    if (!allowed.includes(key)) {
      throw badRequest(`${label} field not accepted (ciphertext only): ${key}`);
    }
  }
}

class EncryptedBlobService {
  constructor({ blobRepository, now = () => Date.now() }) {
    if (!blobRepository) throw new Error('EncryptedBlobService requires a blobRepository');
    this.blobs = blobRepository;
    this.now = now;
  }

  _iso() { return new Date(this.now()).toISOString(); }
  _preferencesKey(deviceId) { return `preferences:${deviceId}`; }
  _snapshotChunks(deviceId) {
    return this.blobs.list()
      .filter((b) => b.kind === 'snapshot-chunk' && b.deviceId === deviceId)
      .sort((a, b) => a.chunkIndex - b.chunkIndex);
  }

  // ---- Encrypted preferences (phone writes, TV reads ciphertext) ----
  putPreferences(deviceId, ownerUserId, input = {}) {
    rejectUnknownFields(input, ['encryptedPreferences'], 'preferences');
    if (!input.encryptedPreferences) {
      throw badRequest('encryptedPreferences required: preferences are encrypted to the TV, never sent plaintext');
    }
    const encryptedPreferences = validateEncryptedPayload(input.encryptedPreferences, {
      maxCiphertextChars: MAX_PREFERENCES_CIPHERTEXT_CHARS, label: 'encryptedPreferences',
    });
    const blob = {
      key: this._preferencesKey(deviceId),
      kind: 'preferences',
      deviceId,
      ownerUserId: ownerUserId || null,
      encryptedPreferences,
      updatedAt: this._iso(),
      expiresAt: null,
    };
    this.blobs.save(blob);
    return { deviceId, encrypted: true, updatedAt: blob.updatedAt };
  }

  // TV side (device token, enforced by caller): ciphertext for decryption.
  getPreferencesForDevice(deviceId) {
    const blob = this.blobs.get(this._preferencesKey(deviceId));
    if (!blob) return null;
    return { deviceId, encryptedPreferences: blob.encryptedPreferences, updatedAt: blob.updatedAt };
  }

  // Phone side (session owner): presence only, never the plaintext
  // (and not even the ciphertext — the phone authored it).
  preferencesStatus(deviceId) {
    const blob = this.blobs.get(this._preferencesKey(deviceId));
    return { deviceId, encrypted: true, updatedAt: blob ? blob.updatedAt : null };
  }

  // ---- Encrypted snapshot chunks (TV writes, phone reads ciphertext) ----
  putSnapshotChunk(deviceId, ownerUserId, input = {}) {
    rejectUnknownFields(input, [
      'snapshotId', 'chunkIndex', 'totalChunks',
      'algorithm', 'wrappedKey', 'ephemeralPublicKeyJwk', 'iv', 'ciphertext',
    ], 'snapshot chunk');
    const snapshotId = String(input.snapshotId || '');
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(snapshotId)) {
      throw badRequest('snapshotId must be 1-128 chars of [A-Za-z0-9_-]');
    }
    const totalChunks = input.totalChunks;
    const chunkIndex = input.chunkIndex;
    if (!Number.isInteger(totalChunks) || totalChunks < 1 || totalChunks > MAX_SNAPSHOT_CHUNKS) {
      throw badRequest(`totalChunks must be an integer 1-${MAX_SNAPSHOT_CHUNKS}`);
    }
    if (!Number.isInteger(chunkIndex) || chunkIndex < 0 || chunkIndex >= totalChunks) {
      throw badRequest('chunkIndex must be an integer 0 <= chunkIndex < totalChunks');
    }
    const payload = validateEncryptedPayload({
      algorithm: input.algorithm,
      wrappedKey: input.wrappedKey,
      ephemeralPublicKeyJwk: input.ephemeralPublicKeyJwk,
      iv: input.iv,
      ciphertext: input.ciphertext,
    }, { maxCiphertextChars: MAX_CHUNK_CIPHERTEXT_CHARS, label: 'snapshot chunk' });

    this.pruneExpired();
    // A newer snapshot replaces any older one for this device; a changed
    // totalChunks under the same id is a fresh upload, not a merge.
    for (const old of this._snapshotChunks(deviceId)) {
      if (old.snapshotId !== snapshotId || old.totalChunks !== totalChunks) {
        this.blobs.delete(old.key);
      }
    }
    const blob = {
      key: `snapshot:${deviceId}:${chunkIndex}`,
      kind: 'snapshot-chunk',
      deviceId,
      ownerUserId: ownerUserId || null,
      snapshotId,
      chunkIndex,
      totalChunks,
      ...payload,
      updatedAt: this._iso(),
      expiresAt: this.now() + SNAPSHOT_TTL_MS,
    };
    this.blobs.save(blob);
    const received = this._snapshotChunks(deviceId).length;
    return {
      deviceId, snapshotId, chunkIndex, totalChunks, received,
      complete: received >= totalChunks,
      expiresAt: new Date(blob.expiresAt).toISOString(),
    };
  }

  // Phone side (session owner, enforced by caller): manifest + chunks,
  // or a single chunk with {chunk}. Ciphertext only.
  getSnapshot(deviceId, { chunk = null } = {}) {
    this.pruneExpired();
    const chunks = this._snapshotChunks(deviceId);
    if (!chunks.length) return null;
    const first = chunks[0];
    const manifest = {
      deviceId,
      snapshotId: first.snapshotId,
      totalChunks: first.totalChunks,
      received: chunks.length,
      complete: chunks.length >= first.totalChunks,
      updatedAt: chunks.map((c) => c.updatedAt).sort().pop(),
      expiresAt: new Date(Math.min(...chunks.map((c) => c.expiresAt))).toISOString(),
    };
    const publicChunk = (c) => ({
      chunkIndex: c.chunkIndex,
      totalChunks: c.totalChunks,
      algorithm: c.algorithm,
      ...(c.wrappedKey ? { wrappedKey: c.wrappedKey } : {}),
      ...(c.ephemeralPublicKeyJwk ? { ephemeralPublicKeyJwk: c.ephemeralPublicKeyJwk } : {}),
      iv: c.iv,
      ciphertext: c.ciphertext,
    });
    if (chunk != null) {
      const found = chunks.find((c) => c.chunkIndex === chunk);
      if (!found) return { ...manifest, chunk: null };
      return { ...manifest, chunk: publicChunk(found) };
    }
    return { ...manifest, chunks: chunks.map(publicChunk) };
  }

  // Phone ack after decrypting locally: delete the snapshot relay.
  deleteSnapshot(deviceId) {
    let removed = 0;
    for (const chunk of this._snapshotChunks(deviceId)) {
      if (this.blobs.delete(chunk.key)) removed++;
    }
    return removed;
  }

  // ---- Device sync bundle (TV writes, phone reads ciphertext) ----
  _syncBundleKey(deviceId) { return `sync-bundle:${deviceId}`; }

  putSyncBundle(deviceId, ownerUserId, input = {}) {
    rejectUnknownFields(input, [
      'algorithm', 'wrappedKey', 'ephemeralPublicKeyJwk', 'iv', 'ciphertext',
    ], 'sync bundle');
    const payload = validateEncryptedPayload({
      algorithm: input.algorithm,
      wrappedKey: input.wrappedKey,
      ephemeralPublicKeyJwk: input.ephemeralPublicKeyJwk,
      iv: input.iv,
      ciphertext: input.ciphertext,
    }, { maxCiphertextChars: MAX_SYNC_BUNDLE_CIPHERTEXT_CHARS, label: 'sync bundle' });
    const blob = {
      key: this._syncBundleKey(deviceId),
      kind: 'sync-bundle',
      deviceId,
      ownerUserId: ownerUserId || null,
      ...payload,
      updatedAt: this._iso(),
      expiresAt: this.now() + SYNC_BUNDLE_TTL_MS,
    };
    this.blobs.save(blob);
    return {
      deviceId, encrypted: true, updatedAt: blob.updatedAt,
      expiresAt: new Date(blob.expiresAt).toISOString(),
    };
  }

  // Phone side (session owner, enforced by caller): ciphertext only.
  // Expired bundles are deleted, never handed out.
  getSyncBundle(deviceId) {
    const blob = this.blobs.get(this._syncBundleKey(deviceId));
    if (!blob) return null;
    if (blob.expiresAt && this.now() > blob.expiresAt) {
      this.blobs.delete(blob.key);
      return null;
    }
    return {
      deviceId,
      algorithm: blob.algorithm,
      ...(blob.wrappedKey ? { wrappedKey: blob.wrappedKey } : {}),
      ...(blob.ephemeralPublicKeyJwk
        ? { ephemeralPublicKeyJwk: blob.ephemeralPublicKeyJwk } : {}),
      iv: blob.iv,
      ciphertext: blob.ciphertext,
      updatedAt: blob.updatedAt,
      expiresAt: blob.expiresAt
        ? new Date(blob.expiresAt).toISOString() : null,
    };
  }

  // Phone ack after decrypting into its encrypted local store.
  deleteSyncBundle(deviceId) {
    return this.blobs.delete(this._syncBundleKey(deviceId)) ? 1 : 0;
  }

  // Cascades + retention.
  deleteForDevice(deviceId) { return this.blobs.deleteByDevice(deviceId); }
  deleteForOwner(ownerUserId) { return this.blobs.deleteByOwner(ownerUserId); }
  pruneExpired() { return this.blobs.pruneExpired(this.now()); }
}

module.exports = {
  EncryptedBlobService, SNAPSHOT_TTL_MS, MAX_SNAPSHOT_CHUNKS,
  MAX_CHUNK_CIPHERTEXT_CHARS, MAX_PREFERENCES_CIPHERTEXT_CHARS,
  SYNC_BUNDLE_TTL_MS, MAX_SYNC_BUNDLE_CIPHERTEXT_CHARS,
};
