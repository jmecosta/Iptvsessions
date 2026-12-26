'use strict';
/* Single responsibility: account-level sync preferences — the ONLY
   plaintext preferences the backend stores, by explicit product
   decision (2026-12-26): country/topic/order choices, so they survive
   reinstall/re-pair and sync phone <-> TVs. Strict allowlist:
   defaultCountry, visibleCountries, countryOrder, hideOtherCountries,
   hiddenTopics, topicOrder. Titles, favourites, provider groups,
   credentials and every other field are rejected, never stored.
   Full preferences (favourites/groups) stay device-local / encrypted
   relay only. Every device keeps its own local duplicate; this record
   is the shared copy, last-write-wins by updatedAt. */
const { assertNoCredentials, assertNoCardData, badRequest } = require('../validation');

const SYNC_FIELDS = [
  'defaultCountry', 'visibleCountries', 'countryOrder',
  'hideOtherCountries', 'hiddenTopics', 'topicOrder',
];
// Closed generic topic list (apps/*/js/topics.js TOPICS + Videos):
// provider group names can never enter through the topic fields.
const TOPICS = ['Sports', 'Movies', 'Series', 'News', 'Kids', 'Music',
  'Documentary', 'Entertainment', 'General', 'Videos'];
const COUNTRY = /^[A-Z]{2}$/;
const MAX_COUNTRIES = 300;

function cleanCountry(value, label) {
  if (value === null || value === undefined || value === '') return null;
  const code = String(value).toUpperCase();
  if (!COUNTRY.test(code)) throw badRequest(`${label} must be a 2-letter country code or null`);
  return code;
}
function cleanCountryList(value, label, { allowNull = false } = {}) {
  if (value === null || value === undefined) return allowNull ? null : [];
  if (!Array.isArray(value) || value.length > MAX_COUNTRIES) {
    throw badRequest(`${label} must be an array of at most ${MAX_COUNTRIES} country codes`);
  }
  const out = [];
  for (const entry of value) {
    const code = String(entry).toUpperCase();
    if (code !== 'OTHER' && !COUNTRY.test(code)) {
      throw badRequest(`${label} entries must be 2-letter country codes`);
    }
    if (!out.includes(code)) out.push(code);
  }
  return out;
}
function cleanTopicList(value, label) {
  if (value === null || value === undefined) return [];
  if (!Array.isArray(value) || value.length > TOPICS.length) {
    throw badRequest(`${label} must be an array of generic topics`);
  }
  const out = [];
  for (const entry of value) {
    if (!TOPICS.includes(entry)) {
      throw badRequest(`${label} entries must be generic topics (${TOPICS.join(', ')})`);
    }
    if (!out.includes(entry)) out.push(entry);
  }
  return out;
}

// Pure allowlist sanitizer, shared by write + read (defense in depth:
// a legacy/tampered stored record is stripped before it leaves).
function sanitizeSyncPreferences(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw badRequest('preferences must be a JSON object');
  }
  assertNoCredentials(input);
  assertNoCardData(input);
  for (const key of Object.keys(input)) {
    if (!SYNC_FIELDS.includes(key)) {
      throw badRequest(
        `Sync preference field not accepted (country/topic/order only): ${key}`);
    }
  }
  return {
    defaultCountry: cleanCountry(input.defaultCountry, 'defaultCountry'),
    visibleCountries: cleanCountryList(input.visibleCountries, 'visibleCountries',
      { allowNull: true }),
    countryOrder: cleanCountryList(input.countryOrder, 'countryOrder'),
    hideOtherCountries: input.hideOtherCountries === true,
    hiddenTopics: cleanTopicList(input.hiddenTopics, 'hiddenTopics'),
    topicOrder: cleanTopicList(input.topicOrder, 'topicOrder'),
  };
}

class SyncPreferencesService {
  constructor({ syncPreferencesRepository, now = () => Date.now() }) {
    if (!syncPreferencesRepository) {
      throw new Error('SyncPreferencesService requires a syncPreferencesRepository');
    }
    this.repo = syncPreferencesRepository;
    this.now = now;
  }

  // {preferences, updatedAt} or {preferences:null, updatedAt:null}.
  get(ownerUserId) {
    const record = this.repo.get(ownerUserId);
    if (!record) return { preferences: null, updatedAt: null };
    let preferences = null;
    try { preferences = sanitizeSyncPreferences(record.preferences || {}); }
    catch { preferences = null; }
    return { preferences, updatedAt: record.updatedAt || null };
  }

  /* Last-write-wins: a write carrying an updatedAt older than the
     stored record is ignored (stale local duplicate on another
     device must not clobber newer choices); the stored record is
     returned with applied:false so the caller adopts it locally. */
  put(ownerUserId, input = {}) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw badRequest('sync preferences body must be a JSON object');
    }
    const { preferences: raw, updatedAt: clientUpdatedAt, ...rest } = input;
    if (Object.keys(rest).length) {
      throw badRequest(
        `Sync preference field not accepted (country/topic/order only): ${Object.keys(rest)[0]}`);
    }
    const preferences = sanitizeSyncPreferences(raw);
    let updatedAt = new Date(this.now()).toISOString();
    if (clientUpdatedAt !== undefined && clientUpdatedAt !== null) {
      const parsed = Date.parse(clientUpdatedAt);
      if (!Number.isFinite(parsed)) throw badRequest('updatedAt must be an ISO timestamp');
      // Never accept a future-dated write as newer than server time.
      updatedAt = new Date(Math.min(parsed, this.now())).toISOString();
    }
    const existing = this.repo.get(ownerUserId);
    if (existing && existing.updatedAt && existing.updatedAt > updatedAt) {
      return { ...this.get(ownerUserId), applied: false };
    }
    const record = { ownerUserId, preferences, updatedAt };
    this.repo.save(record);
    return { preferences, updatedAt, applied: true };
  }

  deleteForOwner(ownerUserId) { return this.repo.deleteByOwner(ownerUserId); }
}

module.exports = { SyncPreferencesService, sanitizeSyncPreferences, SYNC_FIELDS, TOPICS };
