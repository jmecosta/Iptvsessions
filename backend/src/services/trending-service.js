'use strict';
// Blinded trending: clients share play counts without the server ever
// seeing a title. Weekly epoch: epochId = floor(now / 7d),
// epochKey = HMAC-SHA256(secret, 'kanalisto-trending:' + epochId) hex.
// Authenticated clients fetch the epoch key, locally tokenize a
// normalized title as SHA-256(epochKey + normalizedTitle) (64 hex), and
// POST only {epochId, token}. The server stores {epochId, token, days,
// total} only, enforces opt-in consent (default off), publishes only
// tokens with total >= threshold, and prunes other epochs. Actor keys
// are used only for rate limiting, hashed, never stored in the aggregate.
const crypto = require('node:crypto');
const { assertNoCardData, badRequest } = require('../validation');
const { InMemoryRateLimiter } = require('../rate-limiter');

const DAY_MS = 24 * 60 * 60 * 1000;
const EPOCH_MS = 7 * DAY_MS;
const THRESHOLD = 5;
const DECAY_PER_DAY = 0.85;
const TOKEN_RE = /^[0-9a-f]{64}$/i;
const DEV_FALLBACK_SECRET = 'dev-only-trending-secret-not-a-secret';

class TrendingService {
  constructor({ trendingRepository, now = () => Date.now(), secret, actorLimiter, tokenLimiter } = {}) {
    if (!trendingRepository) throw new Error('TrendingService needs a trendingRepository');
    this.repo = trendingRepository;
    this.now = now;
    this.secret = secret || DEV_FALLBACK_SECRET;
    // Abuse guards: max 120 play events/hour/actor, and the same actor can
    // only count the same token once per 10 minutes (no chart stuffing).
    this.actorLimiter = actorLimiter || new InMemoryRateLimiter({ maxAttempts: 120, windowMs: 60 * 60 * 1000, now });
    this.tokenLimiter = tokenLimiter || new InMemoryRateLimiter({ maxAttempts: 1, windowMs: 10 * 60 * 1000, now });
  }

  epochId(nowMs = this.now()) { return Math.floor(nowMs / EPOCH_MS); }
  epochKey(epochId = this.epochId()) {
    return crypto.createHmac('sha256', this.secret)
      .update(`kanalisto-trending:${epochId}`).digest('hex');
  }
  _dayIndex(nowMs) {
    return Math.floor((nowMs - this.epochId(nowMs) * EPOCH_MS) / DAY_MS);
  }
  _actorHash(actorKey) {
    // Keyed HMAC, memory-only rate limiting. Callers pass account/device
    // ids, never IP addresses; nothing actor-shaped is persisted/logged.
    return crypto.createHmac('sha256', this.secret)
      .update(`trending-actor:${actorKey || 'anon'}`).digest('hex');
  }

  prune() { this.repo.prune(this.epochId()); }

  /* consent is enforced server-side by the route passing the stored
     user/device shareTrending flag; anything but true is a 403. */
  recordPlay(input = {}, actorKey, { consent = false } = {}) {
    if (consent !== true) {
      throw Object.assign(
        new Error('Trending sharing is off for this account/device'),
        { status: 403, code: 'trending_consent_required' });
    }
    // Allowlist only {epochId, token}: the blinded token field itself is
    // not a credential, and every other field (title/group/password/...)
    // is rejected by the loop below.
    assertNoCardData(input);
    for (const key of Object.keys(input || {})) {
      if (key !== 'epochId' && key !== 'token') {
        throw badRequest(`Trending play field not accepted (blinded token only): ${key}`);
      }
    }
    const nowMs = this.now();
    const epochId = this.epochId(nowMs);
    if (input.epochId !== epochId) {
      throw badRequest('epochId must be the current trending epoch');
    }
    const token = String(input.token || '').toLowerCase();
    if (!TOKEN_RE.test(token)) throw badRequest('token must be 64 hex chars');
    const actor = this._actorHash(actorKey);
    if (this.actorLimiter.isLimited(actor)) {
      throw Object.assign(new Error('Too many play events — slow down'), { status: 429 });
    }
    if (this.tokenLimiter.isLimited(`${actor}:${token}`)) {
      return { counted: false, reason: 'already counted recently', epochId, token };
    }
    this.actorLimiter.record(actor);
    this.tokenLimiter.record(`${actor}:${token}`);
    this.repo.prune(epochId);
    this.repo.increment(epochId, token, this._dayIndex(nowMs));
    return { counted: true, epochId, token };
  }

  // Recent days weigh more within the epoch: today 1.0, yesterday 0.85, ...
  _score(entry, nowMs) {
    const today = this._dayIndex(nowMs);
    let score = 0;
    for (const [day, count] of Object.entries(entry.days)) {
      const age = today - Number(day);
      if (age >= 0 && age <= 6) score += count * Math.pow(DECAY_PER_DAY, age);
    }
    return Math.round(score * 100) / 100;
  }

  trending(limit = 20) {
    const nowMs = this.now();
    const epochId = this.epochId(nowMs);
    this.repo.prune(epochId);
    const max = Math.min(Math.max(parseInt(limit, 10) || 20, 1), 100);
    const trending = this.repo.list()
      .filter((e) => e.epochId === epochId && e.total >= THRESHOLD)
      .map((e) => ({ token: e.token, plays: this._score(e, nowMs), totalPlays: e.total }))
      .sort((a, b) => b.plays - a.plays || b.totalPlays - a.totalPlays
        || a.token.localeCompare(b.token))
      .slice(0, max);
    return { epochId, epochKey: this.epochKey(epochId), threshold: THRESHOLD, trending };
  }
}
module.exports = { TrendingService, EPOCH_MS, DAY_MS, THRESHOLD, DECAY_PER_DAY };
