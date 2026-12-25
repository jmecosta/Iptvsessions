'use strict';
// UserRepository interface (duck-typed, dependency-inverted):
//   saveUser(user), getUserById(id), getUserByEmailHash(hash), deleteUser(id), listUsers()
// Production swaps this in-memory implementation for a DB-backed one.
// Stored user: {id, emailHash, emailEnc, passwordHash, emailVerified,
// createdAt}. Plaintext email is NEVER stored (HMAC lookup + optional
// AES-GCM display copy, src/data-protection.js).
// Plaintext passwords are never stored (see src/passwords.js).

class InMemoryUserRepository {
  constructor() { this.users = new Map(); }
  saveUser(user) { this.users.set(user.id, user); return user; }
  getUserById(id) { return this.users.get(id) || null; }
  getUserByEmailHash(emailHash) {
    for (const user of this.users.values()) if (user.emailHash === emailHash) return user;
    return null;
  }
  listUsers() { return [...this.users.values()]; }
  deleteUser(id) { return this.users.delete(id); }
  countUsers() { return this.users.size; }
}

module.exports = { InMemoryUserRepository };
