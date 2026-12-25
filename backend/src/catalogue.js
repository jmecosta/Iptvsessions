'use strict';

const crypto = require('node:crypto');
const { parseM3U, toPathTemplate, providerHash } = require('./parser');
function logoToPathTemplate(logo) {
  try { return assertPathTemplate(toPathTemplate(logo)); } catch { return ''; }
}
const { assertNoCredentials, assertPathTemplate } = require('./validation');
const Country = require('./country');
const Topics = require('./topics');

function normalizeText(s) {
  return String(s || '').trim().replace(/\s+/g, ' ');
}
function fold(s) {
  // Lowercase + strip diacritics so "finland" matches "Finland", "paa" matches "Pää".
  return normalizeText(s).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}
function kindOf(channel) {
  if (channel && ['live', 'movie', 'series'].includes(channel.kind)) return channel.kind;
  const t = String((channel && (channel.streamUrlTemplate || channel.streamUrl)) || '');
  if (t.includes('/movie/')) return 'movie';
  if (t.includes('/series/')) return 'series';
  return 'live';
}
function tokenize(s) {
  return fold(s).split(/[^a-z0-9]+/).filter(Boolean);
}
/* Release year from the title only (0.6.43): boxed year wins over a
   year inside the title, last bare year is the release suffix, and
   years after next year are bogus metadata, never a release. Keep in
   sync with channel-display.js vodYearInfo. */
function titleYear(name) {
  const s = String(name || '');
  const cap = new Date().getFullYear() + 1;
  const lastValid = (years) => {
    for (let i = years.length - 1; i >= 0; i--) {
      const y = Number(years[i]);
      if (y >= 1900 && y <= cap) return y;
    }
    return 0;
  };
  const boxed = [];
  for (const m of s.matchAll(/[\(\[]\s*((?:19|20)\d{2}(?:\s*[-\u2013/]\s*(?:19|20)\d{2})?)\s*[\)\]]/g))
    boxed.push(...(m[1].match(/(?:19|20)\d{2}/g) || []));
  return lastValid(boxed) ||
    lastValid(s.match(/\b(?:19|20)\d{2}\b/g) || []);
}

class Catalogue {
  constructor(id, name, rawChannels, providerHashValue = '', ownerUserId = null) {
    // null owner = public demo catalogue (generic sample). Otherwise the
    // catalogue is private to its owner; never shared between users.
    this.ownerUserId = ownerUserId;
    this.id = id;
    this.name = name || id;
    // Hashed provider identity for shared-cache matching; hostname never stored.
    this.providerHash = providerHashValue || providerHash((rawChannels.find((c) => c.streamUrl) || {}).streamUrl || '');
    this.createdAt = new Date().toISOString();
    this.channels = [];
    this.groups = new Map(); // group name -> count
    this.index = new Map(); // token -> Set<channel index>
    this.stats = { ingested: rawChannels.length, duplicatesRemoved: 0 };

    const seen = new Set();
    for (const raw of rawChannels) {
      const channel = {
        kind: kindOf(raw),
        country: raw.country || '',
        name: normalizeText(raw.name) || 'Unnamed channel',
        group: normalizeText(raw.group) || 'Ungrouped',
        tvgId: normalizeText(raw.tvgId),
        // Logo URLs can reveal the provider host: store only the path
        // template (host dropped); the TV/phone reconstructs the logo URL
        // locally from its own provider base. Full logo URLs for external
        // CDNs stay device-local only, never uploaded.
        logoPathTemplate: raw.logoPathTemplate
          ? assertPathTemplate(raw.logoPathTemplate)
          : (raw.logo ? logoToPathTemplate(raw.logo) : ''),
        // Shared catalogue stores only a path template: no host, no credentials.
        streamUrlTemplate: raw.streamUrlTemplate
          ? assertPathTemplate(raw.streamUrlTemplate)
          : toPathTemplate(raw.streamUrl || ''),
      };
      Country.annotate(channel);
      channel.id = crypto.createHash('sha256')
        .update(`${fold(channel.tvgId || channel.name)}|${fold(channel.group)}|${channel.streamUrlTemplate}`)
        .digest('hex').slice(0, 16);
      const year = channel.kind !== 'live' ? (titleYear(channel.name) || '') : '';
      const key = channel.tvgId && channel.kind === 'live'
        ? `id:${fold(channel.tvgId)}`
        : `${channel.kind}|${fold(channel.name)}|${fold(channel.group)}|${year}`;
      if (seen.has(key)) { this.stats.duplicatesRemoved++; continue; }
      seen.add(key);

      const idx = this.channels.length;
      this.channels.push(channel);
      this.groups.set(channel.group, (this.groups.get(channel.group) || 0) + 1);
      for (const token of new Set([...tokenize(channel.name), ...tokenize(channel.group)])) {
        if (!this.index.has(token)) this.index.set(token, new Set());
        this.index.get(token).add(idx);
      }
    }
  }

  static fromM3U(id, name, m3uText, ownerUserId = null) {
    return new Catalogue(id, name, parseM3U(m3uText), '', ownerUserId);
  }

  isPublic() { return !this.ownerUserId; }
  isVisibleTo(userId) { return this.isPublic() || (!!userId && this.ownerUserId === userId); }

  // Preferred credential-free ingest: client strips credentials + hostname
  // locally and uploads metadata + path templates + provider hash only.
  static fromMetadata(id, name, channels, providerHashValue, ownerUserId = null) {
    assertNoCredentials({ channels });
    if (!Array.isArray(channels) || !channels.length) {
      throw Object.assign(new Error('channels[] metadata required'), { status: 400 });
    }
    if (providerHashValue && !/^[a-f0-9]{64}$/.test(providerHashValue)) {
      throw Object.assign(new Error('providerHash must be a sha256 hex digest'), { status: 400 });
    }
    return new Catalogue(id, name, channels.map((c) => ({
      name: c.name, group: c.group, tvgId: c.tvgId, country: c.country, kind: c.kind,
      streamUrlTemplate: c.streamUrlTemplate, logoPathTemplate: c.logoPathTemplate,
    })), providerHashValue || '', ownerUserId);
  }

  /* Persistence (Postgres adapter): plain JSON, metadata/templates only.
     Restore rebuilds groups/index via the constructor. */
  serialize() {
    return {
      id: this.id, name: this.name, ownerUserId: this.ownerUserId,
      providerHash: this.providerHash, createdAt: this.createdAt,
      stats: this.stats, channels: this.channels,
    };
  }

  static restore(data) {
    const catalogue = new Catalogue(
      data.id, data.name, data.channels || [], data.providerHash || '', data.ownerUserId || null);
    if (data.createdAt) catalogue.createdAt = data.createdAt;
    if (data.stats) catalogue.stats = data.stats;
    return catalogue;
  }

  summary() {
    return {
      id: this.id, name: this.name, createdAt: this.createdAt,
      providerHash: this.providerHash,
      visibility: this.isPublic() ? 'public' : 'private',
      channelCount: this.channels.length,
      kindCounts: this.kindCounts(),
      groupCount: this.groups.size,
      ...this.stats,
    };
  }

  kindCounts() {
    const counts = { live: 0, movie: 0, series: 0 };
    for (const c of this.channels) counts[c.kind || 'live']++;
    return counts;
  }

  listGroups() {
    return [...this.groups.entries()]
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  }

  listCountries() { return Country.summarize(this.channels); }
  listTopics() { return Topics.summarize(this.channels); }

  search(args = {}) { return this.searchPage(args).results; }

  // Paged search for the phone: 38k catalogues are browsed/searched
  // server-side in pages, never dumped to the phone in one response.
  searchPage({ q = '', group = '', country = '', kind = '', topic = '', limit = 50, offset = 0 } = {}) {
    const max = Math.min(Math.max(parseInt(limit, 10) || 50, 1), 500);
    const start = Math.max(parseInt(offset, 10) || 0, 0);
    const query = fold(q);
    const queryTokens = tokenize(q);
    const wantedGroup = fold(group);

    // Candidate set from the token index (prefix match), else all channels.
    let candidates = null;
    if (queryTokens.length) {
      candidates = new Set();
      for (const [token, idxs] of this.index) {
        if (queryTokens.some((qt) => token.startsWith(qt))) {
          for (const i of idxs) candidates.add(i);
        }
      }
      // Substring matches the index can't see (e.g. "port" in "Transsport").
      this.channels.forEach((ch, i) => {
        if (fold(ch.name).includes(query)) candidates.add(i);
      });
    }

    const scored = [];
    const pool = candidates ? [...candidates] : this.channels.map((_, i) => i);
    for (const i of pool) {
      const ch = this.channels[i];
      if (wantedGroup && fold(ch.group) !== wantedGroup) continue;
      if (kind && ch.kind !== String(kind).toLowerCase()) continue;
      if (topic && Topics.topicOf(ch) !== topic) continue;
      /* Country default (FI) must not hide movies/series: VOD titles
         rarely carry a country prefix, so they sat in OTHER. */
      if (country && ch.kind === 'live'
          && ch.country !== String(country).toUpperCase()) continue;
      let score = 0;
      if (!query) score = 1;
      else {
        const name = fold(ch.name);
        if (name === query) score = 100;
        else if (name.startsWith(query)) score = 80;
        else if (tokenize(ch.name).some((t) => queryTokens.some((qt) => t.startsWith(qt)))) score = 60;
        else if (name.includes(query)) score = 40;
        else if (fold(ch.group).includes(query)) score = 20;
        else continue;
      }
      scored.push({ channel: ch, score });
    }
    scored.sort((a, b) => b.score - a.score || a.channel.name.localeCompare(b.channel.name));
    const total = scored.length;
    const results = scored.slice(start, start + max).map(({ channel, score }) => ({
      id: channel.id, kind: channel.kind, name: channel.name, group: channel.group,
      country: channel.country, countryName: channel.countryName, flag: channel.flag,
      topic: Topics.topicOf(channel),
      tvgId: channel.tvgId, logoPathTemplate: channel.logoPathTemplate, score,
      // Path template only: TV adds its local provider base + credentials.
      streamUrlTemplate: channel.streamUrlTemplate,
    }));
    return { results, total, offset: start, limit: max };
  }

  // Paged channel metadata for a paired TV loading its assigned catalogue.
  listChannels({ offset = 0, limit = 1000 } = {}) {
    const start = Math.max(parseInt(offset, 10) || 0, 0);
    const max = Math.min(Math.max(parseInt(limit, 10) || 1000, 1), 5000);
    const slice = this.channels.slice(start, start + max);
    return {
      offset: start,
      limit: max,
      total: this.channels.length,
      nextOffset: start + slice.length,
      hasMore: slice.length === max && start + slice.length < this.channels.length,
      channels: slice.map((c) => ({
        id: c.id, kind: c.kind, name: c.name, group: c.group, tvgId: c.tvgId,
        country: c.country, countryName: c.countryName, flag: c.flag,
        streamUrlTemplate: c.streamUrlTemplate, logoPathTemplate: c.logoPathTemplate,
      })),
    };
  }

  // Channels (with templates) matching a filter, for playlist generation.
  select({ q = '', group = '', limit = 200 } = {}) {
    const results = this.search({ q, group, limit });
    const byKey = new Map(this.channels.map((c) => [`${fold(c.name)}|${fold(c.group)}`, c]));
    return results.map((r) => byKey.get(`${fold(r.name)}|${fold(r.group)}`)).filter(Boolean);
  }
}


module.exports = { Catalogue, fold, tokenize, kindOf, titleYear };
