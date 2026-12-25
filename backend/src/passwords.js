'use strict';
// Single responsibility: Kanalisto account password hashing/verification.
// scrypt (node:crypto) with per-password random salt; parameters are stored
// alongside the hash so they can be raised later without invalidating logins.
// Plaintext passwords are never stored or logged. NOTE: this is Kanalisto
// account auth only — IPTV playlist credentials never reach the backend.
const crypto = require('node:crypto');

const DEFAULT_PARAMS = { N: 16384, r: 8, p: 1, keylen: 64, saltBytes: 16 };
const MIN_PASSWORD_LENGTH = 10;
const MAX_PASSWORD_LENGTH = 128;

function hashPassword(password, params = DEFAULT_PARAMS) {
  const { N, r, p, keylen, saltBytes } = { ...DEFAULT_PARAMS, ...params };
  const salt = crypto.randomBytes(saltBytes);
  const derived = crypto.scryptSync(String(password), salt, keylen, { N, r, p });
  return ['scrypt', N, r, p, keylen, salt.toString('base64'), derived.toString('base64')].join('$');
}

function verifyPassword(password, stored) {
  try {
    const [scheme, N, r, p, keylen, saltB64, hashB64] = String(stored || '').split('$');
    if (scheme !== 'scrypt') return false;
    const expected = Buffer.from(hashB64, 'base64');
    const derived = crypto.scryptSync(String(password), Buffer.from(saltB64, 'base64'),
      Number(keylen), { N: Number(N), r: Number(r), p: Number(p) });
    return expected.length === derived.length && crypto.timingSafeEqual(expected, derived);
  } catch {
    return false;
  }
}

module.exports = { hashPassword, verifyPassword, DEFAULT_PARAMS, MIN_PASSWORD_LENGTH, MAX_PASSWORD_LENGTH };
