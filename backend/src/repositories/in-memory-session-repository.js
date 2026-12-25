'use strict';
// SessionRepository interface (duck-typed, dependency-inverted):
//   saveSession(session), getSessionByTokenHash(hash),
//   deleteSessionByTokenHash(hash), deleteSessionsForUser(userId)
// Sessions store ONLY the SHA-256 hash of the bearer token, never the token.
// Stored session: {tokenHash, userId, createdAt, expiresAt} (ms epochs).
// Production swaps this in-memory implementation for a DB/Redis one with TTL.

class InMemorySessionRepository {
  constructor() { this.sessions = new Map(); } // tokenHash -> session
  saveSession(session) { this.sessions.set(session.tokenHash, session); return session; }
  getSessionByTokenHash(tokenHash) { return this.sessions.get(tokenHash) || null; }
  deleteSessionByTokenHash(tokenHash) { return this.sessions.delete(tokenHash); }
  deleteSessionsForUser(userId) {
    let removed = 0;
    for (const [hash, session] of this.sessions) {
      if (session.userId === userId) { this.sessions.delete(hash); removed++; }
    }
    return removed;
  }
  countSessions() { return this.sessions.size; }
  listSessions() { return [...this.sessions.values()]; }
  pruneExpired(nowMs) {
    let removed = 0;
    for (const [hash, s] of this.sessions) {
      if (nowMs > s.expiresAt) { this.sessions.delete(hash); removed++; }
    }
    return removed;
  }
}

module.exports = { InMemorySessionRepository };
