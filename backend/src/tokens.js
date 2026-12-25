'use strict';
// Single responsibility: token generation/hashing/comparison.
// Raw tokens are returned to clients once; only SHA-256 hashes are stored.
const crypto = require('node:crypto');

function sha256(text) {
  return crypto.createHash('sha256').update(String(text)).digest('hex');
}
function newToken() {
  return crypto.randomBytes(32).toString('base64url');
}
function timingSafeEqualHex(a, b) {
  const ba = Buffer.from(a || '', 'hex');
  const bb = Buffer.from(b || '', 'hex');
  return ba.length === bb.length && ba.length > 0 && crypto.timingSafeEqual(ba, bb);
}

module.exports = { sha256, newToken, timingSafeEqualHex };
