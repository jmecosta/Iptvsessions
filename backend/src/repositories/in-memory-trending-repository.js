'use strict';
// Storage interface for anonymous trending aggregates.
// Implementations must store ONLY: normalized key, display title, group,
// per-day play counts, last-played timestamp. Never user/device identity,
// credentials, hostnames, or stream URLs.
class InMemoryTrendingRepository {
  constructor() { this.entries = new Map(); } // key -> entry

  increment(key, { title, group }, dayKey, nowMs) {
    let entry = this.entries.get(key);
    if (!entry) {
      entry = { key, title, group, days: {}, total: 0, lastPlayedAt: 0 };
      this.entries.set(key, entry);
    }
    entry.title = title;
    entry.group = group;
    entry.days[dayKey] = (entry.days[dayKey] || 0) + 1;
    entry.total += 1;
    entry.lastPlayedAt = nowMs;
    return entry;
  }

  list() { return [...this.entries.values()]; }
  prune(keepDayKeys) {
    for (const [key, entry] of this.entries) {
      for (const day of Object.keys(entry.days)) {
        if (!keepDayKeys.has(day)) { entry.total -= entry.days[day]; delete entry.days[day]; }
      }
      if (entry.total <= 0) this.entries.delete(key);
    }
  }
  snapshot() { return JSON.parse(JSON.stringify(this.list())); }
}
module.exports = { InMemoryTrendingRepository };
