'use strict';
// UserRepository interface (duck-typed, dependency-inverted):
//   saveUser(user), getUserById(id), getUserByEmail(email), deleteUser(id)
// Production swaps this in-memory implementation for a DB-backed one.
// Stored user: {id, email, passwordHash, emailVerified, createdAt}.
// Plaintext passwords are never stored (see src/passwords.js).

class InMemoryUserRepository {
  constructor() { this.users = new Map(); }
  saveUser(user) { this.users.set(user.id, user); return user; }
  getUserById(id) { return this.users.get(id) || null; }
  getUserByEmail(email) {
    for (const user of this.users.values()) if (user.email === email) return user;
    return null;
  }
  deleteUser(id) { return this.users.delete(id); }
  countUsers() { return this.users.size; }
}

module.exports = { InMemoryUserRepository };
