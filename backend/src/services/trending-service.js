'use strict';
// Anonymous aggregate trending: what titles people play, shared as counts.
// Privacy contract (see PRIVACY.md): the aggregate stores only a normalized
// title + group and per-day counts. No user/device identity, no credentials,
// no provider hostname, no stream URL. Actor keys are used only for rate
// limiting, hashed, and never written into the aggregate. Clients can
// disable sharing in Settings (they simply stop sending play events).
const crypto = require('node:crypto');
const { fold } = require('../catalogue');
const { assertNoCredentials, assertNoCardData, badRequest } = require('../validation');
const { InMemoryRateLimiter } = require('../rate-limiter');

const DAY_MS = 24 * 60 * 60 * 1000;
const WINDOW_DAYS = 7;

// "Finland One HD", "finland one [FHD]", "FINLAND ONE 4K" -> "finland one"
function normalizeTitle(title) {
  return fold(title)
    .replace(/^\s*[\[|({]?\s*[a-z]{2,3}\s*[\]|)}]\s*/, ' ')
    .replace(/^\s*[a-z]{2,3}\s*[:\-|/]\s*/, ' ')
    .replace(/\[[^\]]*\]|\([^)]*\)/g, ' ')
    .replace(/\b(full ?hd|hd|fhd|uhd|4k|8k|sd|raw|hevc|h\.?265|h264|2160p?|1080p?|720p?|576p?|480p?)\b/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim().replace(/\s+/g, ' ');
}
/* Combined-channel key: quality/country/group/spacing variants are
   ONE channel (RTP 1 HD in PT + RTP1 in Vodafone = rtp1). */
function trendingKey(title) {
  return normalizeTitle(title).replace(/\s+/g, '');
}
function displayTitle(title) {
  return String(title || '')
    .replace(/^\s*[\[|({]?\s*[A-Za-z]{2,3}\s*[\]|)}]\s*/, '')
    .replace(/\b(FULL ?HD|HD|FHD|UHD|4K|8K|SD|RAW|HEVC|H\.?265|2160p?|1080p?|720p?|576p?|480p?)\b/gi, ' ')
    .replace(/[\s\-–|:()\[\]]+/g, ' ')
    .trim() || String(title || '');
}
function dayKey(ms) { return new Date(ms).toISOString().slice(0, 10); }
function cleanLabel(value, max) {
  const s = String(value || '').trim().replace(/\s+/g, ' ').slice(0, max);
  // A title/group must never smuggle a URL, host, or credential shape.
  if (/https?:\/\/|www\.|\/(?:live|movie|series)\/|[?&](?:username|password|user|pass)=|\{username\}|\{password\}/i.test(s)) {
    throw badRequest('Trending title/group must be a plain label, not a URL');
  }
  return s;
}

class TrendingService {
  constructor({ trendingRepository, now = () => Date.now(), actorLimiter, titleLimiter } = {}) {
    if (!trendingRepository) throw new Error('TrendingService needs a trendingRepository');
    this.repo = trendingRepository;
    this.now = now;
    // Abuse guards: max 120 play events/hour/actor, and the same actor can
    // only count the same title once per 10 minutes (no chart stuffing).
    this.actorLimiter = actorLimiter || new InMemoryRateLimiter({ maxAttempts: 120, windowMs: 60 * 60 * 1000, now });
    this.titleLimiter = titleLimiter || new InMemoryRateLimiter({ maxAttempts: 1, windowMs: 10 * 60 * 1000, now });
  }

  _actorHash(actorKey) {
    return crypto.createHash('sha256').update(`trending:${actorKey || 'anon'}`).digest('hex');
  }
  _windowDayKeys(nowMs) {
    const keys = new Set();
    for (let i = 0; i < WINDOW_DAYS; i++) keys.add(dayKey(nowMs - i * DAY_MS));
    return keys;
  }

  recordPlay(input = {}, actorKey) {
    assertNoCredentials(input);
  assertNoCardData(input);
    const { title, group } = input;
    const cleanTitle = cleanLabel(title, 160);
    const cleanGroup = cleanLabel(group, 80) || 'Other';
    const normalized = normalizeTitle(cleanTitle);
    if (!normalized) throw badRequest('Trending play needs a title');
    const actor = this._actorHash(actorKey);
    const key = trendingKey(cleanTitle); // group is provenance, not identity
    if (this.actorLimiter.isLimited(actor)) {
      throw Object.assign(new Error('Too many play events — slow down'), { status: 429 });
    }
    if (this.titleLimiter.isLimited(`${actor}:${key}`)) {
      return { counted: false, reason: 'already counted recently' };
    }
    this.actorLimiter.record(actor);
    this.titleLimiter.record(`${actor}:${key}`);
    const nowMs = this.now();
    this.repo.prune(this._windowDayKeys(nowMs));
    const entry = this.repo.increment(key, { title: cleanTitle, group: cleanGroup }, dayKey(nowMs), nowMs);
    return { counted: true, title: entry.title, group: entry.group, plays: this._score(entry, nowMs) };
  }

  // Recent plays weigh more: today 1.0, yesterday ~0.85, ... 7-day window.
  _score(entry, nowMs) {
    let score = 0;
    for (let i = 0; i < WINDOW_DAYS; i++) {
      score += (entry.days[dayKey(nowMs - i * DAY_MS)] || 0) * Math.pow(0.85, i);
    }
    return Math.round(score * 100) / 100;
  }

  trending(limit = 20) {
    const nowMs = this.now();
    this.repo.prune(this._windowDayKeys(nowMs));
    const max = Math.min(Math.max(parseInt(limit, 10) || 20, 1), 100);
    const merged = new Map();
    for (const e of this.repo.list()) {
      const key = trendingKey(e.title);
      const plays = this._score(e, nowMs);
      if (!key || plays <= 0) continue;
      const cur = merged.get(key);
      if (!cur) {
        merged.set(key, { title: displayTitle(e.title), group: e.group,
          plays, totalPlays: e.total, lastPlayedAt: e.lastPlayedAt });
      } else {
        cur.plays = Math.round((cur.plays + plays) * 100) / 100;
        cur.totalPlays += e.total;
        cur.lastPlayedAt = Math.max(cur.lastPlayedAt, e.lastPlayedAt);
        if (displayTitle(e.title).length < cur.title.length)
          cur.title = displayTitle(e.title);
      }
    }
    return [...merged.values()]
      .map((e) => ({ ...e,
        lastPlayedAt: new Date(e.lastPlayedAt).toISOString() }))
      .sort((a, b) => b.plays - a.plays || b.totalPlays - a.totalPlays || a.title.localeCompare(b.title))
      .slice(0, max);
  }
}
module.exports = { TrendingService, normalizeTitle, trendingKey };
