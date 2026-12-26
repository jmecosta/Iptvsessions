'use strict';
/* Encryption at rest for the TV-local store (single responsibility:
   envelope format + key-file lifecycle; lib/store.js owns file IO).
   Envelope on disk is JSON: {v:1, alg:'aes-256-gcm', iv, tag, data}
   with iv/tag/data base64. The 32-byte random key lives in 'store.key'
   (mode 0600) in the same data directory. See store.js header for the
   honest threat model. */
var crypto = require('crypto');
var fs = require('fs');
var path = require('path');

var ALG = 'aes-256-gcm';
var KEY_BYTES = 32;
var IV_BYTES = 12;
var TAG_BYTES = 16;
var KEY_FILE = 'store.key';

function keyPath(dir) { return path.join(dir, KEY_FILE); }

/* True for anything claiming to be our envelope, even if malformed:
   such a value must fail decryption (-> null), never be mistaken for
   legacy plaintext and handed back. */
function isEnvelope(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value) &&
    value.v === 1 && value.alg === ALG;
}

function encryptJson(key, value) {
  var iv = crypto.randomBytes(IV_BYTES);
  var cipher = crypto.createCipheriv(ALG, key, iv);
  var data = Buffer.concat([
    cipher.update(JSON.stringify(value), 'utf8'),
    cipher.final()
  ]);
  return {
    v: 1,
    alg: ALG,
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    data: data.toString('base64')
  };
}

/* Throws on any malformed/tampered envelope; caller maps that to null. */
function decryptJson(key, envelope) {
  if (!isEnvelope(envelope) ||
      typeof envelope.iv !== 'string' ||
      typeof envelope.tag !== 'string' ||
      typeof envelope.data !== 'string') {
    throw new Error('invalid envelope');
  }
  var iv = Buffer.from(envelope.iv, 'base64');
  var tag = Buffer.from(envelope.tag, 'base64');
  var data = Buffer.from(envelope.data, 'base64');
  if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES || !data.length) {
    throw new Error('invalid envelope');
  }
  var decipher = crypto.createDecipheriv(ALG, key, iv);
  decipher.setAuthTag(tag);
  var plain = Buffer.concat([decipher.update(data), decipher.final()]);
  return JSON.parse(plain.toString('utf8'));
}

/* Read the key file. Returns {key} on success, {missing:true} when
   absent, {corrupt:true} when readable but not 32 bytes, {error:true}
   when present but unreadable (never overwrite that blindly). */
function readKeyFile(dir) {
  var raw;
  try { raw = fs.readFileSync(keyPath(dir)); }
  catch (e) {
    return e && e.code === 'ENOENT' ? { missing: true } : { error: true };
  }
  if (raw.length !== KEY_BYTES) return { corrupt: true };
  try { fs.chmodSync(keyPath(dir), 0o600); } catch (e) { /* best effort */ }
  return { key: raw };
}

function loadExistingKey(dir) {
  var result = readKeyFile(dir);
  return result.key || null;
}

/* Publish `key` as store.key without ever exposing a partial file:
   write a unique tmp file (0600, fsynced), then hard-link it into
   place (fails if a key already exists). Filesystems without hard
   links fall back to an exclusive create. Returns the key that is
   actually on disk afterwards (a racing creator's key wins), or null
   when no key could be persisted. With replaceCorrupt, a readable
   but wrong-length key file is replaced via atomic rename: data
   encrypted under it is already unreadable, so this only restores
   the ability to persist new data. */
function persistKey(dir, key, replaceCorrupt) {
  var target = keyPath(dir);
  var tmp = target + '.tmp-' + process.pid + '-' +
    crypto.randomBytes(6).toString('hex');
  try {
    var fd = fs.openSync(tmp, 'wx', 0o600);
    try {
      fs.writeSync(fd, key);
      try { fs.fsyncSync(fd); } catch (e) { /* best effort */ }
    } finally { fs.closeSync(fd); }
    try { fs.chmodSync(tmp, 0o600); } catch (e) { /* mode set at create */ }
    try {
      fs.linkSync(tmp, target);
      return key;
    } catch (e) {
      if (e && e.code === 'EEXIST') {
        var existing = readKeyFile(dir);
        if (existing.key) return existing.key;
        if (existing.corrupt && replaceCorrupt) {
          fs.renameSync(tmp, target);
          return key;
        }
        return null;
      }
      /* No hard-link support (or similar): exclusive-create fallback. */
      var fd2 = fs.openSync(target, 'wx', 0o600);
      try {
        fs.writeSync(fd2, key);
        try { fs.fsyncSync(fd2); } catch (e2) { /* best effort */ }
      } finally { fs.closeSync(fd2); }
      try { fs.chmodSync(target, 0o600); } catch (e3) { /* best effort */ }
      return key;
    }
  } catch (e) {
    if (e && e.code === 'EEXIST') {
      var raced = readKeyFile(dir);
      if (raced.key) return raced.key;
    }
    return null;
  } finally {
    try { fs.unlinkSync(tmp); } catch (e) { /* already renamed/gone */ }
  }
}

/* Existing valid key, or a freshly generated+persisted one. Null when
   the key cannot be read or created: callers must then stay
   memory-only rather than write plaintext. */
function loadOrCreateKey(dir) {
  var existing = readKeyFile(dir);
  if (existing.key) return existing.key;
  if (existing.error) return null;
  return persistKey(dir, crypto.randomBytes(KEY_BYTES), !!existing.corrupt);
}

module.exports = {
  ALG: ALG,
  KEY_FILE: KEY_FILE,
  keyPath: keyPath,
  isEnvelope: isEnvelope,
  encryptJson: encryptJson,
  decryptJson: decryptJson,
  loadExistingKey: loadExistingKey,
  loadOrCreateKey: loadOrCreateKey,
  persistKey: persistKey
};
