'use strict';
// IdentityRepository interface (duck-typed, dependency-inverted):
//   saveIdentity(identity), getIdentity(provider, subjectHash),
//   listIdentitiesForUser(userId), deleteIdentity(userId, provider),
//   deleteIdentitiesForUser(userId)
// (provider, subject) is unique. Stored identity:
// {id, provider, subjectHash, userId, emailEnc, createdAt, lastLoginAt}.
// Raw provider subject + email are NEVER stored (HMAC + AES-GCM display).
// Provider access tokens are NEVER stored (discarded after userinfo).

class InMemoryIdentityRepository {
  constructor() { this.identities = new Map(); } // `${provider}:${subjectHash}` -> identity
  _key(provider, subjectHash) { return `${provider}:${subjectHash}`; }
  saveIdentity(identity) {
    const key = this._key(identity.provider, identity.subjectHash);
    const existing = this.identities.get(key);
    if (existing && existing.userId !== identity.userId) {
      throw Object.assign(new Error('Identity already linked to another account'), { status: 409 });
    }
    this.identities.set(key, identity);
    return identity;
  }
  getIdentity(provider, subjectHash) {
    return this.identities.get(this._key(provider, subjectHash)) || null;
  }
  listIdentities() { return [...this.identities.values()]; }
  listIdentitiesForUser(userId) {
    return [...this.identities.values()].filter((i) => i.userId === userId);
  }
  deleteIdentity(userId, provider) {
    for (const [key, identity] of this.identities) {
      if (identity.userId === userId && identity.provider === provider) {
        this.identities.delete(key);
        return true;
      }
    }
    return false;
  }
  deleteIdentitiesForUser(userId) {
    let removed = 0;
    for (const [key, identity] of this.identities) {
      if (identity.userId === userId) { this.identities.delete(key); removed++; }
    }
    return removed;
  }
  countIdentities() { return this.identities.size; }
}

module.exports = { InMemoryIdentityRepository };
