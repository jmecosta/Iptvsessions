'use strict';
// Single responsibility: encrypt a credential payload to a TV public key
// JWK, producing the exact relay envelope the TV decrypts in
// apps/*/js/crypto-relay.js (hybrid RSA-OAEP-256+A256GCM, or
// ECDH-ES+A256GCM with an ephemeral P-256 key). Used by the transient
// backend playlist fetch, where the backend holds plaintext credentials
// in memory only long enough to encrypt them to the TV.
const crypto = require('node:crypto');

const b64url = (buf) => Buffer.from(buf).toString('base64url');

class TvCredentialEncryptor {
  encrypt(publicKeyJwk, payload) {
    if (!publicKeyJwk) {
      throw Object.assign(
        new Error('TV has no encryption key registered; update/re-pair the TV app first'),
        { status: 409 });
    }
    const iv = crypto.randomBytes(12);
    const plaintext = Buffer.from(JSON.stringify(payload), 'utf8');
    if (publicKeyJwk.kty === 'RSA') {
      const aesKey = crypto.randomBytes(32);
      const cipher = crypto.createCipheriv('aes-256-gcm', aesKey, iv);
      const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
      const publicKey = crypto.createPublicKey({ key: publicKeyJwk, format: 'jwk' });
      const wrappedKey = crypto.publicEncrypt(
        { key: publicKey, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
        aesKey);
      return {
        algorithm: 'RSA-OAEP-256+A256GCM',
        wrappedKey: b64url(wrappedKey),
        iv: b64url(iv),
        ciphertext: b64url(ciphertext),
      };
    }
    if (publicKeyJwk.kty === 'EC') {
      const eph = crypto.createECDH('prime256v1');
      eph.generateKeys();
      const tvPublic = Buffer.concat([
        Buffer.from([0x04]),
        Buffer.from(publicKeyJwk.x, 'base64url'),
        Buffer.from(publicKeyJwk.y, 'base64url'),
      ]);
      // WebCrypto ECDH deriveKey(AES-GCM 256) uses the raw shared secret
      // (x-coordinate) directly as the key; mirror that exactly.
      const shared = eph.computeSecret(tvPublic);
      const cipher = crypto.createCipheriv('aes-256-gcm', shared, iv);
      const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
      const ephPublic = eph.getPublicKey();
      return {
        algorithm: 'ECDH-ES+A256GCM',
        ephemeralPublicKeyJwk: {
          kty: 'EC', crv: 'P-256',
          x: b64url(ephPublic.subarray(1, 33)),
          y: b64url(ephPublic.subarray(33, 65)),
          ext: true, key_ops: [],
        },
        iv: b64url(iv),
        ciphertext: b64url(ciphertext),
      };
    }
    throw Object.assign(new Error('Unsupported TV encryption key'), { status: 409 });
  }
}

module.exports = { TvCredentialEncryptor };
