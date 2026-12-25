'use strict';
// Single responsibility: sliding-window attempt limiting.
// Interface: isLimited(key), record(key), reset(key). Production swaps this
// in-memory implementation for Redis/DB counters behind the same interface.

class InMemoryRateLimiter {
  constructor({ maxAttempts = 10, windowMs = 15 * 60 * 1000, now = () => Date.now() } = {}) {
    this.maxAttempts = maxAttempts;
    this.windowMs = windowMs;
    this.now = now;
    this.attempts = new Map(); // key -> [timestamps]
  }

  _recent(key) {
    const cutoff = this.now() - this.windowMs;
    const recent = (this.attempts.get(key) || []).filter((t) => t > cutoff);
    if (recent.length) this.attempts.set(key, recent); else this.attempts.delete(key);
    return recent;
  }

  isLimited(key) { return this._recent(key).length >= this.maxAttempts; }
  record(key) { const r = this._recent(key); r.push(this.now()); this.attempts.set(key, r); }
  reset(key) { this.attempts.delete(key); }
}

module.exports = { InMemoryRateLimiter };
