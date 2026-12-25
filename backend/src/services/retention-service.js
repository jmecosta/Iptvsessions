'use strict';
/* Retention pruning (GDPR storage limitation): expired sessions, pairing
   codes, claim-failure counters, credential relays, and trending days
   outside the 7-day window are deleted. Runs at boot + hourly in
   server.js; also callable in tests. Account/catalogue/preference data
   is kept until the user deletes it (contract), see PRIVACY.md. */
class RetentionService {
  constructor({ sessionRepository, deviceRepository, relayRepository, trendingService, now = () => Date.now() }) {
    this.sessions = sessionRepository;
    this.devices = deviceRepository;
    this.relays = relayRepository;
    this.trending = trendingService;
    this.now = now;
  }
  prune() {
    const nowMs = this.now();
    const result = {
      sessions: this.sessions.pruneExpired ? this.sessions.pruneExpired(nowMs) : 0,
      pairing: this.devices.pruneExpired ? this.devices.pruneExpired(nowMs, 10 * 60 * 1000) : 0,
      relays: this.relays.pruneExpired ? this.relays.pruneExpired(nowMs) : 0,
    };
    if (this.trending) this.trending.trending(1); // prunes out-of-window days
    return result;
  }
}
module.exports = { RetentionService };
