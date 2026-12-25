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

  /* Preferences are account-level in effect: duplicate device records
     (TV reinstall/re-pair) must not strand the saved Portugal config
     on a stale device while the real TV polls its own record and
     falls back to defaults. GET returns the newest record among the
     owner's devices; PUT writes every owner's device. */
  get(deviceId, siblingDeviceIds = []) {
    let saved = null;
    for (const id of [deviceId, ...siblingDeviceIds]) {
      const row = this.repo.get(id);
      if (row && (!saved || String(row.updatedAt || '') >
          String(saved.updatedAt || ''))) saved = row;
    }
    return { deviceId, preferences: saved ? saved.preferences : { ...DEFAULTS },
      updatedAt: saved ? saved.updatedAt : null };
  }

  update(deviceId, input, siblingDeviceIds = []) {
    const preferences = sanitize(input || {});
    const record = { preferences, updatedAt: new Date(this.now()).toISOString() };
    for (const id of new Set([deviceId, ...siblingDeviceIds])) {
      this.repo.save(id, record);
    }
    return { deviceId, preferences, updatedAt: record.updatedAt };
  }

  deleteForDevice(deviceId) { this.repo.delete(deviceId); }
}

module.exports = { PreferencesService, sanitize, DEFAULTS };
