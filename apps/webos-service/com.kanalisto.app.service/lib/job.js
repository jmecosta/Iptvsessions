'use strict';
/* Playlist load job on the TV (single responsibility: orchestration).
   fetch (native, no CORS) -> parse/index locally -> store credentials
   TV-only -> sync metadata/templates/providerHash to backend.
   Dependencies injected for tests. Progress stages are real, reported
   as they happen: downloading(bytes) -> parsing -> syncing -> done. */
var playlist = require('./playlist');
var fetcher = require('./fetcher');
var sync = require('./sync');

function PlaylistJob(deps) {
  deps = deps || {};
  this.fetchText = deps.fetchText || fetcher.fetchPlaylistText;
  this.syncCatalogue = deps.syncCatalogue || sync.syncCatalogue;
  this.store = deps.store || null;
  this.state = { status: 'idle', stage: 'idle', channels: 0, bytes: 0, error: null, code: null };
  this.index = null;
  this.localLogos = {};
  this.credentials = null;
  this.listeners = [];
}
PlaylistJob.prototype.onProgress = function (fn) { this.listeners.push(fn); };
PlaylistJob.prototype.emit = function (patch) {
  for (var k in patch) this.state[k] = patch[k];
  var snapshot = this.snapshot();
  this.listeners.forEach(function (fn) { try { fn(snapshot); } catch (e) { /* listener */ } });
  return snapshot;
};
PlaylistJob.prototype.snapshot = function () {
  return {
    returnValue: this.state.status !== 'error',
    status: this.state.status,
    stage: this.state.stage,
    channels: this.state.channels,
    bytes: this.state.bytes,
    error: this.state.error,
    code: this.state.code
  };
};

/* payload: {playlistUrl, providerBase?, username?, password?,
             apiBase, deviceId, deviceToken} — playlistUrl arrives only
   inside the encrypted relay decrypted by the TV app; it is passed
   app -> local service over the Luna bus and never leaves the TV
   except to the provider itself. */
PlaylistJob.prototype.load = function (payload) {
  var self = this;
  if (this.state.status === 'loading') {
    return Promise.reject(new Error('Playlist is already loading on this TV.'));
  }
  if (!payload || !payload.playlistUrl) {
    return Promise.reject(new Error('No playlist URL received.'));
  }
  this.emit({ status: 'loading', stage: 'downloading', channels: 0, bytes: 0, error: null, code: null });
  var lastEmit = 0;
  return this.fetchText(payload.playlistUrl, {
    onProgress: function (bytes) {
      var now = Date.now();
      if (now - lastEmit > 500) { lastEmit = now; self.emit({ bytes: bytes }); }
    }
  }).then(function (text) {
    self.emit({ stage: 'parsing', bytes: text.length });
    var fromUrl = playlist.extractFromUrl(payload.playlistUrl);
    var username = payload.username || fromUrl.username;
    var password = payload.password || fromUrl.password;
    var providerBase = payload.providerBase || fromUrl.providerBase;
    if (!username || !password || !providerBase) {
      var first = (text.match(/^https?:\/\/\S+/m) || [])[0] || '';
      var fromStream = playlist.extractFromUrl(first);
      username = username || fromStream.username;
      password = password || fromStream.password;
      providerBase = providerBase || fromStream.providerBase;
    }
    var parsed = playlist.parseToMetadata(text, username, password);
    if (!parsed.channels.length) {
      var e = new Error('No channels found in the playlist this TV downloaded.');
      e.code = 'bad_content';
      throw e;
    }
    self.index = playlist.buildIndex(parsed.channels);
    self.localLogos = parsed.localLogos;
    self.credentials = { providerBase: providerBase, username: username, password: password };
    var providerHash = playlist.providerHashHex(providerBase);
    if (self.store) {
      /* Credentials + index persist TV-only (jail storage). */
      self.store.writeJson('credentials.json', self.credentials, 0o600);
      self.store.writeJson('catalogue.json', {
        channels: parsed.channels, providerHash: providerHash, savedAt: Date.now()
      });
      self.store.writeJson('local-logos.json', parsed.localLogos);
    }
    self.emit({ stage: 'syncing', channels: parsed.channels.length });
    var finish = function () {
      return self.emit({ status: 'done', stage: 'done', channels: parsed.channels.length });
    };
    if (!payload.apiBase || !payload.deviceId || !payload.deviceToken) return finish();
    return self.syncCatalogue(payload.apiBase, payload.deviceId, payload.deviceToken,
      'My playlist', providerHash, parsed.channels).then(finish);
  }).catch(function (err) {
    self.emit({
      status: 'error', stage: 'error',
      error: String(err && err.message || err).replace(/https?:\/\/\S+/gi, '[url]').slice(0, 300),
      code: (err && err.code) || 'network'
    });
    throw err;
  });
};

PlaylistJob.prototype.restore = function () {
  if (!this.store) return false;
  var saved = this.store.readJson('catalogue.json');
  var credentials = this.store.readJson('credentials.json');
  if (!saved || !saved.channels || !saved.channels.length) return false;
  this.index = playlist.buildIndex(saved.channels);
  this.localLogos = this.store.readJson('local-logos.json') || {};
  this.credentials = credentials;
  this.emit({ status: 'done', stage: 'done', channels: saved.channels.length });
  return true;
};

PlaylistJob.prototype.search = function (query, group, limit) {
  if (!this.index) return [];
  return playlist.searchIndex(this.index, query, group, limit);
};
PlaylistJob.prototype.channelsPage = function (offset, limit) {
  var all = this.index ? this.index.channels : [];
  offset = Math.max(0, offset || 0);
  limit = Math.max(1, Math.min(limit || 1000, 5000));
  return { total: all.length, offset: offset, channels: all.slice(offset, offset + limit) };
};
PlaylistJob.prototype.localLogosPage = function (offset, limit) {
  var keys = Object.keys(this.localLogos || {});
  offset = Math.max(0, offset || 0);
  limit = Math.max(1, Math.min(limit || 500, 2000));
  var entries = {};
  keys.slice(offset, offset + limit).forEach(function (k) { entries[k] = this.localLogos[k]; }, this);
  return { total: keys.length, offset: offset, entries: entries };
};
PlaylistJob.prototype.clear = function () {
  this.index = null;
  this.localLogos = {};
  this.credentials = null;
  if (this.store) {
    this.store.remove('catalogue.json');
    this.store.remove('credentials.json');
    this.store.remove('local-logos.json');
  }
  return this.emit({ status: 'idle', stage: 'idle', channels: 0, bytes: 0, error: null, code: null });
};

module.exports = { PlaylistJob: PlaylistJob };
