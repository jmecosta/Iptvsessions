'use strict';
/* Playlist load job on the TV (single responsibility: orchestration).
   fetch (native, no CORS) -> parse/index locally -> store credentials
   TV-only -> sync metadata/templates/providerHash to backend.
   Dependencies injected for tests. Progress stages are real, reported
   as they happen: xtream_auth/live/vod/series or downloading(bytes) -> parsing -> syncing -> done. */
var playlist = require('./playlist');
var fetcher = require('./fetcher');
var sync = require('./sync');
var xtream = require('./xtream');
var subtitleLib = require('./subtitles');
var Display = require('./channel-display');
var Country = require('./country');

function PlaylistJob(deps) {
  deps = deps || {};
  this.fetchText = deps.fetchText || fetcher.fetchPlaylistText;
  this.fetchXtream = deps.fetchXtream || xtream.loadCatalogue;
  this.syncCatalogue = deps.syncCatalogue || sync.syncCatalogue;
  this.store = deps.store || null;
  this.state = { status: 'idle', stage: 'idle', channels: 0, bytes: 0, error: null, code: null, counts: null, errors: null };
  this.index = null;
  this.combined = null;      /* combined displays, persisted TV-only */
  this.catalogueVersion = null;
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
    code: this.state.code,
    counts: this.state.counts || null,
    combined: this.combined ? this.combined.length : 0,
    catalogueVersion: this.catalogueVersion,
    logos: Object.keys(this.localLogos || {}).length,
    errors: this.state.errors || null
  };
};

/* payload: {playlistUrl, providerBase?, username?, password?,
             apiBase, deviceId, deviceToken} — playlistUrl arrives only
   inside the encrypted relay decrypted by the TV app; it is passed
   app -> local service over the Luna bus and never leaves the TV
   except to the provider itself. */
function kindCounts(channels) {
  var counts = { live: 0, vod: 0, series: 0 };
  (channels || []).forEach(function (c) {
    var t = c.streamUrlTemplate || '';
    if (c.kind === 'movie' || t.indexOf('/movie/') >= 0) counts.vod++;
    else if (c.kind === 'series' || t.indexOf('/series/') >= 0) counts.series++;
    else counts.live++;
  });
  return counts;
}

/* Combined cache v5 (0.6.31): force DAZN recombine; v4 caches rebuild. v4 (0.6.28): annotate country before combining.
   Xtream rows carry no country field, so relevant-first PT paging
   matched 0 rows and Live PT opened empty; v3 caches rebuild.
   Combined catalogue built once in the service (not on the TV UI
   thread on every boot/merge) and persisted TV-only. The app pages
   combined displays with variants; backend sync stays raw metadata. */
PlaylistJob.prototype.buildCombined = function (channels, savedAt) {
  (channels || []).forEach(function (c) { if (!c.country) Country.annotate(c); });
  var combiner = Display.createCombiner();
  combiner.add(channels || []);
  this.combined = combiner.list();
  this.catalogueVersion = String(savedAt || Date.now()) + ':' +
    (channels || []).length + ':' + this.combined.length;
  if (this.store) {
    this.store.writeJson('combined.json', {
      version: 5, rawCount: (channels || []).length,
      savedAt: savedAt || Date.now(),
      catalogueVersion: this.catalogueVersion,
      channels: this.combined
    });
  }
  return this.combined;
};

PlaylistJob.prototype.load = function (payload) {
  var self = this;
  if (this.state.status === 'loading') {
    return Promise.reject(new Error('Playlist is already loading on this TV.'));
  }
  if (!payload || !payload.playlistUrl) {
    return Promise.reject(new Error('No playlist URL received.'));
  }
  this.emit({ status: 'loading', stage: 'downloading', channels: 0, bytes: 0, error: null, code: null });
  var fromUrl = playlist.extractFromUrl(payload.playlistUrl);
  var creds = {
    providerBase: payload.providerBase || fromUrl.providerBase,
    username: payload.username || fromUrl.username,
    password: payload.password || fromUrl.password
  };
  var finishParsed = function (parsed, finalCreds) {
    if (!parsed.channels.length) {
      var e = new Error('No channels found in the playlist this TV downloaded.');
      e.code = 'bad_content';
      throw e;
    }
    self.index = playlist.buildIndex(parsed.channels);
    self.buildCombined(parsed.channels, Date.now());
    self.localLogos = parsed.localLogos || {};
    self.credentials = finalCreds;
    var providerHash = playlist.providerHashHex(finalCreds.providerBase);
    if (self.store) {
      /* Credentials + index persist TV-only (jail storage). */
      self.store.writeJson('credentials.json', self.credentials, 0o600);
      self.store.writeJson('catalogue.json', {
        channels: parsed.channels, providerHash: providerHash, savedAt: Date.now()
      });
      self.store.writeJson('local-logos.json', self.localLogos);
    }
    self.emit({ stage: 'syncing', channels: parsed.channels.length,
      counts: parsed.counts || kindCounts(parsed.channels),
      errors: parsed.errors || null });
    var done = function () {
      return self.emit({ status: 'done', stage: 'done', channels: parsed.channels.length,
        counts: parsed.counts || kindCounts(parsed.channels),
        errors: parsed.errors || null });
    };
    if (!payload.apiBase || !payload.deviceId || !payload.deviceToken) return done();
    return self.syncCatalogue(payload.apiBase, payload.deviceId, payload.deviceToken,
      'My playlist', providerHash, parsed.channels).then(done);
  };
  var loadM3u = function () {
    self.emit({ stage: 'downloading', bytes: 0 });
    var lastEmit = 0;
    return self.fetchText(payload.playlistUrl, {
      onProgress: function (bytes) {
        var now = Date.now();
        if (now - lastEmit > 500) { lastEmit = now; self.emit({ bytes: bytes }); }
      }
    }).then(function (text) {
      self.emit({ stage: 'parsing', bytes: text.length });
      var finalCreds = {
        providerBase: creds.providerBase,
        username: creds.username, password: creds.password
      };
      if (!finalCreds.username || !finalCreds.password || !finalCreds.providerBase) {
        var first = (text.match(/^https?:\/\/\S+/m) || [])[0] || '';
        var fromStream = playlist.extractFromUrl(first);
        finalCreds.username = finalCreds.username || fromStream.username;
        finalCreds.password = finalCreds.password || fromStream.password;
        finalCreds.providerBase = finalCreds.providerBase || fromStream.providerBase;
      }
      var parsed = playlist.parseToMetadata(text, finalCreds.username, finalCreds.password, finalCreds.providerBase);
      return finishParsed(parsed, finalCreds);
    });
  };
  /* Xtream first when the link carries a login: player_api.php is
     what native players use and answers where get.php is blocked or
     glacial. M3U download is the fallback; if both fail, surface
     BOTH safe codes so the phone/TV show the exact reason. */
  var attempt;
  if (creds.providerBase && creds.username && creds.password) {
    attempt = self.fetchXtream(creds, {
      onStage: function (stage, channels) {
        self.emit({ stage: stage, channels: channels || 0 });
      }
    }).then(function (parsed) {
      return finishParsed(parsed, creds);
    }).catch(function (xtreamErr) {
      return loadM3u().catch(function (m3uErr) {
        var e = new Error('Xtream API failed (' + (xtreamErr.code || 'network') +
          '); M3U download failed (' + (m3uErr.code || 'network') + ').');
        e.code = xtreamErr.code || m3uErr.code || 'network';
        throw e;
      });
    });
  } else {
    attempt = loadM3u();
  }
  return attempt.catch(function (err) {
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
  var cached = this.store.readJson('combined.json');
  if (cached && cached.version === 5 &&
      cached.rawCount === saved.channels.length &&
      Array.isArray(cached.channels) && cached.channels.length) {
    this.combined = cached.channels;
    this.catalogueVersion = cached.catalogueVersion ||
      String(saved.savedAt || '') + ':' + saved.channels.length + ':' +
      cached.channels.length;
  } else {
    this.buildCombined(saved.channels, saved.savedAt);
  }
  this.localLogos = this.store.readJson('local-logos.json') || {};
  this.credentials = credentials;
  this.emit({ status: 'done', stage: 'done', channels: saved.channels.length,
    counts: kindCounts(saved.channels) });
  return true;
};

PlaylistJob.prototype.search = function (query, group, limit) {
  if (!this.index) return [];
  return playlist.searchIndex(this.index, query, group, limit);
};
/* Relevant-first paging (0.6.25): filter {kind:'live',country:'PT'}
   orders that country's live displays first (rest follow, no dupes),
   so the app's small first page already holds the channels Home
   shows instead of 5,000 provider-order rows. Order cached per
   filter + catalogue version. */
PlaylistJob.prototype.orderedCombined = function (filter) {
  var all = this.combined && this.combined.length ? this.combined
    : (this.index ? this.index.channels : []);
  if (!filter || (!filter.country && !filter.kind)) return all;
  var key = (filter.kind || '') + '|' + (filter.country || '') + '|' +
    all.length + '|' + (this.catalogueVersion || '');
  if (this._orderedKey === key && this._ordered) return this._ordered;
  var first = [], rest = [];
  all.forEach(function (c) {
    var t = c.streamUrlTemplate || '';
    var kind = c.kind === 'movie' || t.indexOf('/movie/') >= 0 ? 'movie'
      : c.kind === 'series' || t.indexOf('/series/') >= 0 ? 'series'
      : 'live';
    var hit = (!filter.kind || kind === filter.kind) &&
      (!filter.country || (c.country || Country.detect(c) || 'OTHER') === filter.country);
    (hit ? first : rest).push(c);
  });
  this._orderedKey = key;
  this._ordered = first.concat(rest);
  this._orderedFirst = first.length;
  return this._ordered;
};
PlaylistJob.prototype.channelsPage = function (offset, limit, filter) {
  var all = this.orderedCombined(filter);
  offset = Math.max(0, offset || 0);
  limit = Math.max(1, Math.min(limit || 1000, 5000));
  var channels = all.slice(offset, offset + limit);
  return { total: all.length, combined: !!(this.combined && this.combined.length),
    rawTotal: this.index ? this.index.channels.length : all.length,
    catalogueVersion: this.catalogueVersion,
    relevantTotal: filter ? (this._orderedFirst || 0) : all.length,
    offset: offset, limit: limit,
    nextOffset: offset + channels.length,
    hasMore: channels.length === limit && offset + channels.length < all.length,
    channels: channels };
};
/* Relevant logos first (0.6.31): app asks for just its visible /
   saved-country channel keys and merges them in one call, instead
   of paging all ~59k logo entries before any card gets artwork. */
PlaylistJob.prototype.localLogosFor = function (keys) {
  var entries = {};
  (keys || []).slice(0, 5000).forEach(function (k) {
    if (this.localLogos && this.localLogos[k]) entries[k] = this.localLogos[k];
  }, this);
  return { total: Object.keys(this.localLogos || {}).length,
    entries: entries };
};
PlaylistJob.prototype.localLogosPage = function (offset, limit) {
  var keys = Object.keys(this.localLogos || {});
  offset = Math.max(0, offset || 0);
  limit = Math.max(1, Math.min(limit || 500, 5000));
  var entries = {};
  keys.slice(offset, offset + limit).forEach(function (k) { entries[k] = this.localLogos[k]; }, this);
  return { total: keys.length, offset: offset, limit: limit,
    nextOffset: offset + Object.keys(entries).length,
    hasMore: Object.keys(entries).length === limit &&
      offset + Object.keys(entries).length < keys.length,
    entries: entries };
};
/* Re-run Xtream/M3U load with credentials already stored on the TV
   (e.g. catalogue predates VOD/series or a VOD fetch failed silently).
   No phone re-pair / playlist re-add needed. */
PlaylistJob.prototype.refresh = function (payload) {
  payload = payload || {};
  var creds = this.credentials;
  if (!creds || !creds.providerBase || !creds.username || !creds.password) {
    var e = new Error('No playlist stored on this TV yet. Add it from your phone.');
    e.code = 'invalid_url';
    return Promise.reject(e);
  }
  var url = String(creds.providerBase).replace(/\/+$/, '') +
    '/get.php?username=' + encodeURIComponent(creds.username) +
    '&password=' + encodeURIComponent(creds.password) +
    '&type=m3u_plus&output=ts';
  return this.load({
    playlistUrl: url,
    providerBase: creds.providerBase,
    username: creds.username,
    password: creds.password,
    apiBase: payload.apiBase, deviceId: payload.deviceId,
    deviceToken: payload.deviceToken
  });
};

PlaylistJob.prototype.getSeriesInfo = function (seriesId) {
  if (!this._seriesCache) this._seriesCache = {};
  var key = String(seriesId);
  if (this._seriesCache[key]) return Promise.resolve(this._seriesCache[key]);
  var self = this;
  var fetchInfo = this.fetchSeriesInfo || xtream.getSeriesInfo;
  return fetchInfo(this.credentials, seriesId).then(function (result) {
    self._seriesCache[key] = result;
    return result;
  });
};

/* External subtitles for a movie (get_vod_info), cached per id.
   Failure is an empty list: embedded tracks may still exist. */
PlaylistJob.prototype.getSubtitles = function (kind, refId) {
  if (kind !== 'movie' || !refId) return Promise.resolve({ subtitles: [] });
  if (!this._subtitleCache) this._subtitleCache = {};
  var key = String(refId);
  if (this._subtitleCache[key]) return Promise.resolve(this._subtitleCache[key]);
  var self = this;
  var fetchSubs = this.fetchVodSubtitles || xtream.getVodSubtitles;
  return fetchSubs(this.credentials, refId).then(function (result) {
    self._subtitleCache[key] = result;
    return result;
  }).catch(function () { return { subtitles: [] }; });
};

/* Fetch one sidecar (template rebuilt with TV-only credentials)
   and return WebVTT text for a Blob <track>. SRT is converted;
   size capped, errors carry no URL/host/credentials. */
PlaylistJob.prototype.getSubtitleText = function (urlTemplate) {
  var creds = this.credentials || {};
  var tpl = String(urlTemplate || '');
  if (!tpl || tpl.length > 2048) {
    var bad = new Error('No subtitle file selected.');
    bad.code = 'invalid_url';
    return Promise.reject(bad);
  }
  var url = tpl.charAt(0) === '/'
    ? String(creds.providerBase || '').replace(/\/+$/, '') + tpl : tpl;
  url = url.split('{username}').join(encodeURIComponent(creds.username || ''))
    .split('{password}').join(encodeURIComponent(creds.password || ''));
  var fetchText = this.fetchSubtitleText || fetcher.fetchText;
  return fetchText(url, { timeoutMs: 15000, maxBytes: 2 * 1024 * 1024,
    accept: 'text/vtt, application/x-subrip, text/plain, */*' })
    .then(function (text) {
      return { vtt: subtitleLib.srtToVtt(text) };
    });
};

PlaylistJob.prototype.clear = function () {
  this.index = null;
  this.combined = null;
  this.catalogueVersion = null;
  this.localLogos = {};
  this.credentials = null;
  if (this.store) {
    this.store.remove('catalogue.json');
    this.store.remove('combined.json');
    this.store.remove('credentials.json');
    this.store.remove('local-logos.json');
    this.store.remove('stream-profile.json');
  }
  return this.emit({ status: 'idle', stage: 'idle', channels: 0, bytes: 0, error: null, code: null });
};

module.exports = { PlaylistJob: PlaylistJob, kindCounts: kindCounts };
