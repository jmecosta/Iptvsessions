'use strict';
/* RFC 6238 TOTP (SHA-1, 30s, 6 digits) — zero-dependency.
   Secrets are stored AES-GCM encrypted (data-protection.js); recovery
   codes are stored only as HMAC hashes and shown once. */
const crypto = require('node:crypto');
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function base32Encode(buf) {
  let bits = 0; let value = 0; let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}
function base32Decode(str) {
  const clean = String(str).toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0; let value = 0; const out = [];
  for (const ch of clean) {
    value = (value << 5) | B32.indexOf(ch); bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}
function generateSecret() { return base32Encode(crypto.randomBytes(20)); }
function codeAt(secret, timeMs) {
  const counter = Math.floor(timeMs / 30000);
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const digest = crypto.createHmac('sha1', base32Decode(secret)).update(msg).digest();
  const offset = digest[digest.length - 1] & 15;
  const binary = ((digest[offset] & 127) << 24) | (digest[offset + 1] << 16)
    | (digest[offset + 2] << 8) | digest[offset + 3];
  return String(binary % 1000000).padStart(6, '0');
}
function normalizeCode(code) { return String(code || '').replace(/[\s-]/g, ''); }
function verifyCode(secret, code, timeMs = Date.now(), window = 2) {
  // Authenticator apps display codes as "123 456"; accept spaces/dashes.
  // Window +-2 steps (60s) tolerates phone clock drift.
  const given = normalizeCode(code);
  if (!/^\d{6}$/.test(given) || !secret) return false;
  for (let i = -window; i <= window; i++) {
    const expected = codeAt(secret, timeMs + i * 30000);
    if (crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(given))) return true;
  }
  return false;
}
function generateRecoveryCodes(count = 8) {
  return Array.from({ length: count }, () => {
    const raw = crypto.randomBytes(5).toString('hex').toUpperCase();
    return `${raw.slice(0, 5)}-${raw.slice(5)}`;
  });
}
module.exports = { generateSecret, codeAt, verifyCode, normalizeCode, generateRecoveryCodes, base32Encode, base32Decode };
