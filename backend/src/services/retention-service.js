'use strict';
/* Retention pruning (GDPR storage limitation): expired sessions, pairing
   codes, claim-failure counters, credential relays, encrypted snapshot
   blobs (24h TTL), and blinded trending entries outside the current
   weekly epoch are deleted. Runs at boot + hourly in server.js; also
   callable in tests. Account/device/encrypted-preferences data is kept
   until the user deletes it (contract), see PRIVACY.md. */
class RetentionService {
  constructor({ sessionRepository, deviceRepository, relayRepository, trendingService, encryptedBlobService, now = () => Date.now() }) {
    this.sessions = sessionRepository;
    this.devices = deviceRepository;
    this.relays = relayRepository;
    this.trending = trendingService;
    this.blobs = encryptedBlobService;
    this.now = now;
  }
  prune() {
    const nowMs = this.now();
    const result = {
      sessions: this.sessions.pruneExpired ? this.sessions.pruneExpired(nowMs) : 0,
      pairing: this.devices.pruneExpired ? this.devices.pruneExpired(nowMs, 10 * 60 * 1000) : 0,
      relays: this.relays.pruneExpired ? this.relays.pruneExpired(nowMs) : 0,
      blobs: this.blobs ? this.blobs.pruneExpired() : 0,
    };
    if (this.trending) this.trending.prune(); // other epochs deleted
    return result;
  }
}
module.exports = { RetentionService };
