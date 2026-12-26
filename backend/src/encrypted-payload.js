'use strict';
// Single responsibility: validation/normalization of client-encrypted
// payloads and public-key JWKs. The backend only ever stores ciphertext
// produced by a client for a device/phone key; plaintext fields and
// private key material are rejected before storage.
const { badRequest, assertNoCredentials, assertNoCardData } = require('./validation');

const ALGORITHMS = ['RSA-OAEP-256+A256GCM', 'ECDH-ES+A256GCM'];
const PAYLOAD_FIELDS = ['algorithm', 'wrappedKey', 'ephemeralPublicKeyJwk', 'iv', 'ciphertext'];

function assertBase64Url(value, field, { required = true, maxChars = 8192 } = {}) {
  if (value == null || value === '') {
    if (required) throw badRequest(`${field} is required (base64url ciphertext)`);
    return '';
  }
  const text = String(value);
  if (text.length > maxChars || !/^[A-Za-z0-9_-]+={0,2}$/.test(text)) {
    throw badRequest(`${field} must be base64url, max ${maxChars} chars`);
  }
  return text;
}

// Validate a public key JWK. Private components are rejected outright so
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

/* Normalize {algorithm, wrappedKey|ephemeralPublicKeyJwk, iv, ciphertext}.
   Any other field is rejected: encrypted payloads must not smuggle
   plaintext metadata (titles, groups, favourites, provider data, ...)
   alongside the ciphertext. maxCiphertextChars is purpose-specific:
   credential-sized payloads stay small; an encrypted-import carrying a
   whole catalogue inside the ciphertext needs a large cap. */
function validateEncryptedPayload(input, { maxCiphertextChars = 8192, label = 'encrypted payload' } = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw badRequest(`${label} must be an object {algorithm, wrappedKey|ephemeralPublicKeyJwk, iv, ciphertext}`);
  }
  assertNoCredentials(input);
  assertNoCardData(input);
  for (const key of Object.keys(input)) {
    if (!PAYLOAD_FIELDS.includes(key)) {
      throw badRequest(`${label} field not accepted (ciphertext only): ${key}`);
    }
  }
  const algorithm = String(input.algorithm || '');
  if (!ALGORITHMS.includes(algorithm)) {
    throw badRequest(`algorithm must be one of: ${ALGORITHMS.join(', ')}`);
  }
  const out = { algorithm };
  if (algorithm.startsWith('RSA')) {
    out.wrappedKey = assertBase64Url(input.wrappedKey, 'wrappedKey');
    if (input.ephemeralPublicKeyJwk != null) {
      throw badRequest('ephemeralPublicKeyJwk is only for ECDH-ES+A256GCM');
    }
  } else {
    if (input.wrappedKey != null && input.wrappedKey !== '') {
      throw badRequest('wrappedKey is only for RSA-OAEP-256+A256GCM');
    }
    out.ephemeralPublicKeyJwk = validatePublicKeyJwk(input.ephemeralPublicKeyJwk);
    if (!out.ephemeralPublicKeyJwk) throw badRequest('ephemeralPublicKeyJwk is required for ECDH-ES+A256GCM');
  }
  out.iv = assertBase64Url(input.iv, 'iv');
  out.ciphertext = assertBase64Url(input.ciphertext, 'ciphertext', { maxChars: maxCiphertextChars });
  return out;
}

module.exports = { ALGORITHMS, PAYLOAD_FIELDS, assertBase64Url, validatePublicKeyJwk, validateEncryptedPayload };
