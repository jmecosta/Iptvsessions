'use strict';
/* Per-TV display customization set from the phone browser: visible
   countries/groups, order, hide-other-countries, favourites.
   Sanitized + size-capped; contains no credentials by construction. */
const { assertNoCredentials, assertNoCardData } = require('../validation');
const TOPICS = require('../topics').TOPICS;

const DEFAULTS = {
  visibleCountries: null, // null = all
  countryOrder: [],
  hiddenGroups: [],
  groupOrder: [],
  hiddenTopics: [],
  topicOrder: [],
  hideOtherCountries: false,
  defaultCountry: null, // no invented country: All until user picks one
  favourites: [],
};

function strings(value, max, len) {
  if (!Array.isArray(value)) return [];
  const out = [];
  for (const v of value.slice(0, max)) {
    const s = String(v || '').slice(0, len).trim();
    if (s && !out.includes(s)) out.push(s);
  }
  return out;
}

function sanitize(input = {}) {
  assertNoCredentials(input);
  assertNoCardData(input);
  const prefs = {
    visibleCountries: input.visibleCountries == null
      ? null
      : [...new Set(strings(input.visibleCountries, 120, 8).map((c) => c.toUpperCase()))],
    countryOrder: [...new Set(strings(input.countryOrder, 120, 8).map((c) => c.toUpperCase()))],
    hiddenGroups: strings(input.hiddenGroups, 500, 200),
    groupOrder: strings(input.groupOrder, 500, 200),
    hiddenTopics: strings(input.hiddenTopics, 20, 40)
      .filter((t) => TOPICS.includes(t)),
    topicOrder: strings(input.topicOrder, 20, 40)
      .filter((t) => TOPICS.includes(t)),
    hideOtherCountries: input.hideOtherCountries === true,
    defaultCountry: /^[A-Za-z]{2}$/.test(input.defaultCountry || '')
      ? input.defaultCountry.toUpperCase() : null,
    favourites: strings(input.favourites, 500, 200),
  };
  /* Country config must be internally consistent, or the TV shows
     "All countries" / an empty grid: "only my country" (hideOther)
     means visibleCountries is exactly [defaultCountry]; a visible
     list that excludes the default moves the default into the list;
     a single visible country is "only" that country. */
  if (prefs.hideOtherCountries && prefs.defaultCountry) {
    prefs.visibleCountries = [prefs.defaultCountry];
  } else if (prefs.hideOtherCountries &&
      Array.isArray(prefs.visibleCountries) && prefs.visibleCountries.length) {
    prefs.defaultCountry = prefs.visibleCountries[0];
    prefs.visibleCountries = [prefs.defaultCountry];
  } else if (prefs.hideOtherCountries) {
    prefs.hideOtherCountries = false; // nothing to restrict to
  } else if (Array.isArray(prefs.visibleCountries) &&
      prefs.visibleCountries.length === 1) {
    prefs.defaultCountry = prefs.visibleCountries[0];
    prefs.hideOtherCountries = true;
  } else if (Array.isArray(prefs.visibleCountries) &&
      prefs.visibleCountries.length &&
      !prefs.visibleCountries.includes(prefs.defaultCountry)) {
    prefs.defaultCountry = prefs.visibleCountries[0];
  }
  if (Array.isArray(prefs.visibleCountries) &&
      !prefs.visibleCountries.length) prefs.visibleCountries = null;
  return prefs;
}

class PreferencesService {
  constructor({ preferencesRepository, now = () => Date.now() }) {
    if (!preferencesRepository) throw new Error('PreferencesService requires a preferencesRepository');
    this.repo = preferencesRepository;
    this.now = now;
  }

  /* Preferences are ACCOUNT-level, definitively: the canonical
     record lives under `account:<ownerId>` so duplicate device
     records (TV reinstall/re-pair), a phone saving via a stale
     device, or a brand-new TV pairing can never strand the saved
     Portugal config away from the real TV. Device records are kept
     as mirrors; GET self-heals by backfilling the account record
     from the newest device record it finds. */
  accountKey(ownerId) { return ownerId ? `account:${ownerId}` : null; }

  get(deviceId, siblingDeviceIds = [], ownerId = null) {
    const accountKey = this.accountKey(ownerId);
    let saved = accountKey ? this.repo.get(accountKey) : null;
    let source = saved ? 'account' : null;
    for (const id of [deviceId, ...siblingDeviceIds]) {
      const row = this.repo.get(id);
      if (row && (!saved || String(row.updatedAt || '') >
          String(saved.updatedAt || ''))) {
        saved = row; source = 'device';
      }
    }
    if (saved && accountKey && source !== 'account') {
      this.repo.save(accountKey, saved); // self-heal backfill
      source = 'account-backfilled';
    }
    return { deviceId, preferences: saved ? saved.preferences : { ...DEFAULTS },
      updatedAt: saved ? saved.updatedAt : null,
      version: saved ? saved.updatedAt : null, source,
      ownerKnown: !!ownerId };
  }

  update(deviceId, input, siblingDeviceIds = [], ownerId = null) {
    const preferences = sanitize(input || {});
    const record = { preferences, updatedAt: new Date(this.now()).toISOString() };
    const keys = new Set([deviceId, ...siblingDeviceIds]);
    const accountKey = this.accountKey(ownerId);
    if (accountKey) keys.add(accountKey);
    for (const id of keys) this.repo.save(id, record);
    return { deviceId, preferences, updatedAt: record.updatedAt,
      version: record.updatedAt, source: accountKey ? 'account' : 'device',
      ownerKnown: !!ownerId };
  }

  deleteForDevice(deviceId) { this.repo.delete(deviceId); }
}

module.exports = { PreferencesService, sanitize, DEFAULTS };
