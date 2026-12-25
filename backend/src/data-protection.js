'use strict';
/* Data-minimization primitives (GDPR hardening, docs/PRIVACY.md):
   - Lookup identifiers (email, OAuth subject, source IP) are stored only
     as HMAC-SHA256 digests keyed by DATA_PEPPER (env, never in repo/DB).
     A database leak alone cannot be brute-forced back to emails/subjects.
   - Documents at rest in Postgres are AES-256-GCM encrypted with
     DATA_ENCRYPTION_KEY (env). Envelope carries a key id (kid = first 8
     hex of sha256(key)) so rotation = set new key + DATA_ENCRYPTION_KEY_PREVIOUS
     (comma-separated old keys) for decrypt, re-encrypt on next write/load.
   Production (NODE_ENV=production) refuses to boot without both secrets:
   silently storing plaintext personal data is worse than downtime. */
const crypto = require('node:crypto');

function parseKey(value) {
  if (!value) return null;
  const raw = String(value).trim();
  let buf = null;
  if (/^[0-9a-fA-F]{64}$/.test(raw)) buf = Buffer.from(raw, 'hex');
  else { try { buf = Buffer.from(raw, 'base64'); } catch { buf = null; } }
  if (!buf || buf.length !== 32) {
    throw new Error('DATA_ENCRYPTION_KEY must be 32 bytes, base64 or hex ' +
      '(generate: node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'base64\'))")');
  }
  return buf;
}
function kidOf(key) { return crypto.createHash('sha256').update(key).digest('hex').slice(0, 8); }

class DataProtector {
  constructor({ pepper, encryptionKey, previousKeys = [], production = false } = {}) {
    if (production && (!pepper || String(pepper).length < 32)) {
      throw new Error('DATA_PEPPER env (32+ random chars) is required in production');
    }
    if (production && !encryptionKey) {
      throw new Error('DATA_ENCRYPTION_KEY env (32-byte base64/hex) is required in production');
    }
    // Dev/test fallback pepper is obviously not a secret; production above
    // hard-fails without a real one.
    this.pepper = pepper || 'dev-only-pepper-not-a-secret';
    // Dev/test only: ephemeral per-process key so encrypted display copies
    // work locally. Production ctor above hard-fails without a real key,
    // and a real restart with an ephemeral key cannot read old rows —
    // exactly why DATA_ENCRYPTION_KEY is mandatory with a database.
    this.key = parseKey(encryptionKey) || DataProtector._ephemeralKey();
    this.ephemeralKey = !encryptionKey;
    this.keysByKid = new Map();
    if (this.key) this.keysByKid.set(kidOf(this.key), this.key);
    for (const prev of previousKeys) {
      const k = parseKey(prev);
      if (k) this.keysByKid.set(kidOf(k), k);
    }
  }
  static _ephemeralKey() {
    if (!DataProtector._ephemeral) DataProtector._ephemeral = crypto.randomBytes(32);
    return DataProtector._ephemeral;
  }
  static fromEnv(env = process.env) {
    return new DataProtector({
      pepper: env.DATA_PEPPER,
      encryptionKey: env.DATA_ENCRYPTION_KEY,
      previousKeys: String(env.DATA_ENCRYPTION_KEY_PREVIOUS || '').split(',').filter(Boolean),
      production: env.NODE_ENV === 'production',
    });
  }
  get encryptionEnabled() { return !!this.key; }
  /* Domain-separated HMAC lookup digest. kind: 'email'|'oauth-subject:google'|... */
  hmac(kind, value) {
    return crypto.createHmac('sha256', this.pepper)
      .update(`${kind}:${String(value)}`).digest('hex');
  }
  emailHash(email) { return this.hmac('email', String(email || '').trim().toLowerCase()); }
  subjectHash(provider, subject) { return this.hmac(`oauth-subject:${provider}`, subject); }
  sourceHash(sourceKey) { return this.hmac('source', sourceKey || 'unknown'); }
  actorHash(userId) { return userId ? this.hmac('actor', userId).slice(0, 16) : null; }

  encryptJson(value) {
    if (!this.key) return value; // dev only; production ctor guarantees a key
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', this.key, iv);
    const data = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
    return {
      enc: 'aes-256-gcm', v: 1, kid: kidOf(this.key),
      iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'),
      data: data.toString('base64'),
    };
  }
  static isEncrypted(value) {
    return !!value && typeof value === 'object' && value.enc === 'aes-256-gcm' && !!value.data;
  }
  decryptJson(value) {
    if (!DataProtector.isEncrypted(value)) return value; // legacy plaintext row
    const key = this.keysByKid.get(value.kid);
    if (!key) throw new Error(`No decryption key for kid ${value.kid} ` +
      '(set DATA_ENCRYPTION_KEY_PREVIOUS to the old key)');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(value.iv, 'base64'));
    decipher.setAuthTag(Buffer.from(value.tag, 'base64'));
    const plain = Buffer.concat([decipher.update(Buffer.from(value.data, 'base64')), decipher.final()]);
    return JSON.parse(plain.toString('utf8'));
  }
  /* Optional encrypted display value (e.g. email shown in account UI).
     Null when encryption is unavailable: display then is transient only. */
  encryptString(value) { return this.key && value ? this.encryptJson(String(value)) : null; }
  decryptString(envelope) {
    if (!envelope) return null;
    try { const v = this.decryptJson(envelope); return typeof v === 'string' ? v : null; }
    catch { return null; }
  }
}
module.exports = { DataProtector, parseKey };
