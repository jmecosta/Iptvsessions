'use strict';
// Storage interface for blinded trending aggregates.
// Implementations must store ONLY {epochId, token, days, total}: a blinded
// epoch token (64 hex, computed client-side from the epoch key + a
// normalized title the server never sees) and per-day counts within the
// weekly epoch. Never title/group, identity, credentials, host, or URL.
class InMemoryTrendingRepository {
  constructor() { this.entries = new Map(); } // `${epochId}:${token}` -> entry

  static key(epochId, token) { return `${epochId}:${token}`; }

  increment(epochId, token, dayIndex) {
    const key = InMemoryTrendingRepository.key(epochId, token);
    let entry = this.entries.get(key);
    if (!entry) {
      entry = { epochId, token, days: {}, total: 0 };
      this.entries.set(key, entry);
    }
    entry.days[dayIndex] = (entry.days[dayIndex] || 0) + 1;
    entry.total += 1;
    return entry;
  }

  list() { return [...this.entries.values()]; }

  // Drop other epochs entirely and out-of-epoch day buckets; total is
  // recomputed from the surviving days so it can never drift.
  prune(currentEpochId) {
    for (const [key, entry] of this.entries) {
      if (entry.epochId !== currentEpochId) { this.entries.delete(key); continue; }
      for (const day of Object.keys(entry.days)) {
        const idx = Number(day);
        if (!Number.isInteger(idx) || idx < 0 || idx > 6) delete entry.days[day];
      }
      entry.total = Object.values(entry.days).reduce((a, b) => a + b, 0);
      if (entry.total <= 0) this.entries.delete(key);
    }
  }
  snapshot() { return JSON.parse(JSON.stringify(this.list())); }
}
module.exports = { InMemoryTrendingRepository };
