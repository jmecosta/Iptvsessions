'use strict';
/* Persistent subtitle cache (0.6.50, single responsibility).
   Extracted cues + embedded track lists survive service/TV
   restarts, so reopening a movie shows subtitles instantly with
   ZERO provider requests — no scan/extraction connection fighting
   the playing movie at all. Keys are sha256 hashes of the stream
   path template (placeholders only): no credentials, no provider
   hostname, no playable URL is ever stored. LRU-capped. */
var crypto = require('crypto');

var FILE = 'subtitle-cache.json';
var MAX_ENTRIES = 40;
var MAX_CUES = 6000;
var TTL_MS = 30 * 24 * 60 * 60 * 1000;

function keyFor(template, trackNumber) {
  return crypto.createHash('sha256')
    .update(String(template || '') + '|' +
      (trackNumber === undefined ? 'tracks' : String(trackNumber)))
    .digest('hex').slice(0, 32);
}
function SubtitleCache(store, now) {
  this.store = store || null;
  this.now = now || function () { return Date.now(); };
  this.data = null;
}
SubtitleCache.prototype.load = function () {
  if (this.data) return this.data;
  var saved = this.store ? this.store.readJson(FILE) : null;
  this.data = (saved && typeof saved === 'object' &&
    saved.entries && typeof saved.entries === 'object')
    ? saved : { entries: {} };
  return this.data;
};
SubtitleCache.prototype.save = function () {
  if (this.store) this.store.writeJson(FILE, this.load());
};
SubtitleCache.prototype.get = function (template, trackNumber) {
  var data = this.load();
  var key = keyFor(template, trackNumber);
  var entry = data.entries[key];
  if (!entry) return null;
  if (this.now() - (entry.at || 0) > TTL_MS) {
    delete data.entries[key];
    this.save();
    return null;
  }
  entry.at = this.now();
  return entry;
};
SubtitleCache.prototype.put = function (template, trackNumber, entry) {
  var data = this.load();
  var key = keyFor(template, trackNumber);
  var copy = Object.assign({}, entry, { at: this.now() });
  if (Array.isArray(copy.cues) && copy.cues.length > MAX_CUES)
    copy.cues = copy.cues.slice(0, MAX_CUES);
  data.entries[key] = copy;
  var keys = Object.keys(data.entries);
  if (keys.length > MAX_ENTRIES) {
    keys.sort(function (a, b) {
      return (data.entries[a].at || 0) - (data.entries[b].at || 0);
    });
    keys.slice(0, keys.length - MAX_ENTRIES).forEach(function (k) {
      delete data.entries[k];
    });
  }
  this.save();
  return copy;
};
SubtitleCache.prototype.clear = function () {
  this.data = { entries: {} };
  if (this.store) this.store.remove(FILE);
};
module.exports = { SubtitleCache: SubtitleCache, keyFor: keyFor,
  FILE: FILE, MAX_ENTRIES: MAX_ENTRIES };
