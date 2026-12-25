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
  defaultCountry: 'FI',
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
      ? input.defaultCountry.toUpperCase() : 'FI',
    favourites: strings(input.favourites, 500, 200),
  };
  /* Country config must be internally consistent, or the TV shows
     "All countries" / an empty grid: "only my country" (hideOther)
     means visibleCountries is exactly [defaultCountry]; a visible
     list that excludes the default moves the default into the list;
     a single visible country is "only" that country. */
  if (prefs.hideOtherCountries) {
    prefs.visibleCountries = [prefs.defaultCountry];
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

  get(deviceId) {
    const saved = this.repo.get(deviceId);
    return { deviceId, preferences: saved ? saved.preferences : { ...DEFAULTS },
      updatedAt: saved ? saved.updatedAt : null };
  }

  update(deviceId, input) {
    const preferences = sanitize(input || {});
    const record = { preferences, updatedAt: new Date(this.now()).toISOString() };
    this.repo.save(deviceId, record);
    return { deviceId, preferences, updatedAt: record.updatedAt };
  }

  deleteForDevice(deviceId) { this.repo.delete(deviceId); }
}

module.exports = { PreferencesService, sanitize, DEFAULTS };
