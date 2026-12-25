'use strict';

const { parseM3U, templatizeStreamUrl } = require('./parser');

function normalizeText(s) {
  return String(s || '').trim().replace(/\s+/g, ' ');
}
function fold(s) {
  // Lowercase + strip diacritics so "finland" matches "Finland", "paa" matches "Pää".
  return normalizeText(s).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}
function tokenize(s) {
  return fold(s).split(/[^a-z0-9]+/).filter(Boolean);
}

class Catalogue {
  constructor(id, name, rawChannels) {
    this.id = id;
    this.name = name || id;
    this.createdAt = new Date().toISOString();
    this.channels = [];
    this.groups = new Map(); // group name -> count
    this.index = new Map(); // token -> Set<channel index>
    this.stats = { ingested: rawChannels.length, duplicatesRemoved: 0 };

    const seen = new Set();
    for (const raw of rawChannels) {
      const channel = {
        name: normalizeText(raw.name) || 'Unnamed channel',
        group: normalizeText(raw.group) || 'Ungrouped',
        tvgId: normalizeText(raw.tvgId),
        logo: normalizeText(raw.logo),
        // Shared catalogue stores only a template, never real credentials.
        streamUrlTemplate: templatizeStreamUrl(raw.streamUrl || ''),
      };
      const key = channel.tvgId
        ? `id:${fold(channel.tvgId)}`
        : `name:${fold(channel.name)}|${fold(channel.group)}`;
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

  static fromM3U(id, name, m3uText) {
    return new Catalogue(id, name, parseM3U(m3uText));
  }

  summary() {
    return {
      id: this.id, name: this.name, createdAt: this.createdAt,
      channelCount: this.channels.length,
      groupCount: this.groups.size,
      ...this.stats,
    };
  }

  listGroups() {
    return [...this.groups.entries()]
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  }

  search({ q = '', group = '', limit = 50 } = {}) {
    const max = Math.min(Math.max(parseInt(limit, 10) || 50, 1), 500);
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
    return scored.slice(0, max).map(({ channel, score }) => ({
      name: channel.name, group: channel.group,
      tvgId: channel.tvgId, logo: channel.logo, score,
      // Note: no stream URL / credentials in search results.
    }));
  }

  // Channels (with templates) matching a filter, for playlist generation.
  select({ q = '', group = '', limit = 200 } = {}) {
    const results = this.search({ q, group, limit });
    const byKey = new Map(this.channels.map((c) => [`${fold(c.name)}|${fold(c.group)}`, c]));
    return results.map((r) => byKey.get(`${fold(r.name)}|${fold(r.group)}`)).filter(Boolean);
  }
}

class CatalogueStore {
  constructor() { this.map = new Map(); this.counter = 0; }
  add(name, m3uText, forcedId) {
    const id = forcedId || `cat-${++this.counter}`;
    const catalogue = Catalogue.fromM3U(id, name, m3uText);
    this.map.set(id, catalogue);
    return catalogue;
  }
  get(id) { return this.map.get(id); }
  list() { return [...this.map.values()].map((c) => c.summary()); }
}

module.exports = { Catalogue, CatalogueStore, fold, tokenize };
