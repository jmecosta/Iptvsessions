'use strict';
/* TV-local logo/poster disk cache (single responsibility).
   Artwork URLs may reveal a provider/CDN host, so cached files and
   the index live only in the service data dir on this TV — never
   synced to the backend. Bounded size, TTL, LRU eviction. */
var fs = require('fs');
var path = require('path');
var crypto = require('crypto');

var MAX_BYTES = 64 * 1024 * 1024;
var MAX_ITEM_BYTES = 2 * 1024 * 1024;
var MAX_ITEMS = 2000;
var TTL_MS = 30 * 24 * 60 * 60 * 1000;

function isImage(body, contentType) {
  var ct = String(contentType || '').toLowerCase();
  if (ct.indexOf('image/') === 0) return true;
  if (!body || body.length < 12) return false;
  if (body[0] === 0x89 && body[1] === 0x50) return true; /* PNG */
  if (body[0] === 0xff && body[1] === 0xd8) return true; /* JPEG */
  if (body.toString('ascii', 0, 4) === 'GIF8') return true;
  if (body.toString('ascii', 0, 4) === 'RIFF' &&
      body.toString('ascii', 8, 12) === 'WEBP') return true;
  return body.toString('utf8', 0, 256).indexOf('<svg') >= 0;
}
function contentTypeOf(body, fallback) {
  var ct = String(fallback || '').toLowerCase();
  if (ct.indexOf('image/') === 0) return fallback;
  if (body[0] === 0x89) return 'image/png';
  if (body[0] === 0xff) return 'image/jpeg';
  if (body.toString('ascii', 0, 4) === 'GIF8') return 'image/gif';
  if (body.toString('ascii', 0, 4) === 'RIFF') return 'image/webp';
  return 'image/svg+xml';
}

function ImageCache(store, options) {
  options = options || {};
  this.dir = store && store.dir ? path.join(store.dir, 'images') : null;
  this.maxBytes = options.maxBytes || MAX_BYTES;
  this.maxItems = options.maxItems || MAX_ITEMS;
  this.ttlMs = options.ttlMs || TTL_MS;
  this.now = options.now || Date.now;
  this.index = {};
  this.bytes = 0;
  if (this.dir) {
    try { fs.mkdirSync(this.dir, { recursive: true }); } catch (e) { this.dir = null; }
  }
  this.loadIndex();
}
ImageCache.prototype.key = function (url) {
  return crypto.createHash('sha256').update(String(url)).digest('hex');
};
ImageCache.prototype.indexFile = function () {
  return this.dir ? path.join(this.dir, 'index.json') : null;
};
ImageCache.prototype.loadIndex = function () {
  var file = this.indexFile();
  if (!file) return;
  try {
    this.index = JSON.parse(fs.readFileSync(file, 'utf8')) || {};
    var self = this;
    Object.keys(this.index).forEach(function (k) {
      self.bytes += self.index[k].size || 0;
    });
  } catch (e) { this.index = {}; }
};
ImageCache.prototype.saveIndex = function () {
  var file = this.indexFile();
  if (!file) return;
  try {
    fs.writeFileSync(file + '.tmp', JSON.stringify(this.index));
    fs.renameSync(file + '.tmp', file);
  } catch (e) { /* cache is best-effort */ }
};
ImageCache.prototype.get = function (url) {
  if (!this.dir) return null;
  var key = this.key(url), meta = this.index[key];
  if (!meta) return null;
  if (this.now() - (meta.at || 0) > this.ttlMs) { this.remove(key); return null; }
  try {
    var body = fs.readFileSync(path.join(this.dir, key));
    meta.usedAt = this.now();
    return { body: body, contentType: meta.contentType, cached: true };
  } catch (e) { this.remove(key); return null; }
};
ImageCache.prototype.has = function (url) {
  var meta = this.index[this.key(url)];
  return !!meta && this.now() - (meta.at || 0) <= this.ttlMs;
};
ImageCache.prototype.put = function (url, body, contentType) {
  if (!this.dir || !body || !body.length ||
      body.length > MAX_ITEM_BYTES || !isImage(body, contentType)) return false;
  var key = this.key(url);
  try {
    var file = path.join(this.dir, key);
    fs.writeFileSync(file + '.tmp', body);
    fs.renameSync(file + '.tmp', file);
  } catch (e) { return false; }
  if (this.index[key]) this.bytes -= this.index[key].size || 0;
  this.index[key] = { size: body.length, at: this.now(),
    usedAt: this.now(), contentType: contentTypeOf(body, contentType) };
  this.bytes += body.length;
  this.evict();
  this.saveIndex();
  return true;
};
ImageCache.prototype.remove = function (key) {
  var meta = this.index[key];
  if (meta) this.bytes -= meta.size || 0;
  delete this.index[key];
  if (this.dir) {
    try { fs.unlinkSync(path.join(this.dir, key)); } catch (e) { /* gone */ }
  }
};
ImageCache.prototype.evict = function () {
  var self = this;
  var keys = Object.keys(this.index).sort(function (a, b) {
    return (self.index[a].usedAt || 0) - (self.index[b].usedAt || 0);
  });
  while (keys.length && (this.bytes > this.maxBytes ||
      keys.length > this.maxItems)) {
    this.remove(keys.shift());
  }
};
ImageCache.prototype.clear = function () {
  var self = this;
  Object.keys(this.index).forEach(function (k) { self.remove(k); });
  this.saveIndex();
};
ImageCache.prototype.stats = function () {
  return { items: Object.keys(this.index).length, bytes: this.bytes,
    persistent: !!this.dir };
};

module.exports = { ImageCache: ImageCache, isImage: isImage };
