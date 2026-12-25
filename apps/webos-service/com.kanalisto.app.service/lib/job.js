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
var mkvSubs = require('./mkv-subtitles');
var SubtitleCache = require('./subtitle-cache').SubtitleCache;
var Display = require('./channel-display');
var Country = require('./country');

function PlaylistJob(deps) {
  deps = deps || {};
  this.fetchText = deps.fetchText || fetcher.fetchPlaylistText;
  this.fetchXtream = deps.fetchXtream || xtream.loadCatalogue;
  this.syncCatalogue = deps.syncCatalogue || sync.syncCatalogue;
  this.store = deps.store || null;
  this.subtitleCache = deps.subtitleCache ||
    new SubtitleCache(this.store);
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

/* Combined cache v6 (0.6.43): title-year rules fixed (future years
   like 2049 in a title no longer become the release year); v5 caches
   rebuild. v5 (0.6.31): force DAZN recombine; v4 caches rebuild. v4 (0.6.28): annotate country before combining.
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
      version: 6, rawCount: (channels || []).length,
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
  if (cached && cached.version === 6 &&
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

/* Embedded MKV subtitles (0.6.42): webOS never exposes them via
   textTracks, so demux the Matroska index on the TV. Only the
   head, Tracks/Info/Cues and the subtitle blocks themselves are
   fetched (Range requests, player-like headers, scheme flip like
   the probe winner). Credentials rebuild the URL TV-only; track
   lists carry the template, never the playable URL. */
PlaylistJob.prototype.streamUrlFor = function (template) {
  var creds = this.credentials || {};
  var tpl = String(template || '');
  var url = tpl.charAt(0) === '/'
    ? String(creds.providerBase || '').replace(/\/+$/, '') + tpl : tpl;
  return url.split('{username}').join(encodeURIComponent(creds.username || ''))
    .split('{password}').join(encodeURIComponent(creds.password || ''));
};
PlaylistJob.prototype.embeddedSession = function (template) {
  if (!this._embeddedCache) this._embeddedCache = {};
  var key = String(template || '');
  if (this._embeddedCache[key]) return this._embeddedCache[key];
  var self = this;
  var fetchRange = this.fetchRange || fetcher.fetchRange;
  var creds = this.credentials || {};
  var opts = { timeoutMs: 20000,
    userAgent: 'SmartOne IPTV Player',
    referer: String(creds.providerBase || '') + '/' };
  var url = this.streamUrlFor(template);
  var flipped = /^https:\/\//i.test(url) ? 'http://' + url.slice(8)
    : (/^http:\/\//i.test(url) ? 'https://' + url.slice(7) : null);
  function head(u) {
    return fetchRange(u, 0, 3 * 1024 * 1024 - 1, opts)
      .then(function (r) {
        var parsed = mkvSubs.parseHead(r.buffer);
        if (parsed.segmentStart < 0 || !parsed.tracks &&
            parsed.seek[mkvSubs.ID.tracks] === undefined)
          throw Object.assign(new Error('Not a Matroska file.'),
            { code: 'bad_content' });
        return { url: u, total: r.total, parsed: parsed };
      });
  }
  var promise = head(url).catch(function (err) {
    if (!flipped) throw err;
    return head(flipped);
  }).then(function (session) {
    var parsed = session.parsed;
    var jobs = [];
    /* Fetch a whole element, growing the range until its declared
       size is covered (0.6.46): fixed 1MB/8MB reads truncated
       Tracks/Cues on long films, silently losing later cues. */
    function fetchElement(id, size, maxSize) {
      var at = parsed.seek[id];
      if (at === undefined) return Promise.resolve(null);
      var cap = maxSize || 32 * 1024 * 1024;
      function attempt(want) {
        return fetchRange(session.url, at, at + want - 1, opts)
          .then(function (r) {
            var el = mkvSubs.readElement(r.buffer, 0, r.buffer.length);
            if (el && !el.unknown && el.dataEnd > r.buffer.length &&
                want < cap)
              return attempt(Math.min(cap, el.dataEnd));
            return mkvSubs.parseElementAt(r.buffer, id);
          });
      }
      return attempt(size).catch(function () { return null; });
    }
    session.fetchElement = fetchElement;
    /* Sequential element fetches (0.6.50): Tracks and Info range
       requests used to run in parallel (Promise.all) — two more
       provider connections fighting the playing movie. */
    if (!parsed.tracks || !parsed.tracksComplete)
      jobs.push(function () {
        return fetchElement(mkvSubs.ID.tracks, 1024 * 1024)
          .then(function (t) { if (t) parsed.tracks = t; });
      });
    if (!parsed.info || !parsed.infoComplete)
      jobs.push(function () {
        return fetchElement(mkvSubs.ID.info, 256 * 1024)
          .then(function (i) { if (i) parsed.info = i; });
      });
    return jobs.reduce(function (chain, jobFn) {
      return chain.then(jobFn);
    }, Promise.resolve()).then(function () {
      session.tracks = mkvSubs.textTracks(parsed.tracks || []);
      session.timestampScale = parsed.info
        ? parsed.info.timestampScale : 1000000;
      session.cuesAt = parsed.seek[mkvSubs.ID.cues];
      session.segmentStart = parsed.segmentStart;
      session.firstCluster = parsed.firstCluster;
      session.firstClusterTime = parsed.firstClusterTime;
      session.allTracks = (parsed.tracks || []).length;
      session.trackNumbers = (parsed.tracks || []).map(function (t) {
        return t.number; });
      session.opts = opts;
      return session;
    });
  });
  this._embeddedCache[key] = promise;
  promise.catch(function () { delete self._embeddedCache[key]; });
  return promise;
};
PlaylistJob.prototype.getEmbeddedSubtitles = function (template) {
  if (!template || String(template).length > 2048)
    return Promise.resolve({ subtitles: [] });
  /* Persistent cache first (0.6.50): known track list returns
     instantly with no provider request at all. */
  var cached = this.subtitleCache.get(template);
  if (cached && Array.isArray(cached.tracks) && cached.tracks.length) {
    return Promise.resolve({ subtitles: cached.tracks.map(function (t) {
      return { language: t.language, label: t.label,
        trackNumber: t.number, embedded: true, demux: true,
        urlTemplate: String(template) };
    }), diagnostics: { textTracks: cached.tracks.length,
      allTracks: cached.allTracks || 0, cached: true, code: '' } });
  }
  var self = this;
  return this.embeddedSession(template).then(function (session) {
    if (session.tracks.length) {
      self.subtitleCache.put(template, undefined, {
        tracks: session.tracks.map(function (t) {
          return { language: t.language, label: t.label,
            number: t.number, codec: t.codec };
        }),
        allTracks: session.allTracks || 0 });
    }
    return { subtitles: session.tracks.map(function (t) {
      return { language: t.language, label: t.label,
        trackNumber: t.number, embedded: true, demux: true,
        urlTemplate: String(template) };
    }), diagnostics: { textTracks: session.tracks.length,
      allTracks: session.allTracks || 0,
      code: session.tracks.length ? '' : 'no_text_tracks' } };
  }).catch(function (err) {
    return { subtitles: [], diagnostics: { textTracks: 0,
      allTracks: 0, code: (err && err.code) || 'scan_failed' } };
  });
};
/* Embedded subtitle text (0.6.48): sequential, playhead-first
   extraction. 0.6.47 fetched thousands of overlapping 4MB ranges
   4-at-a-time against a provider that may allow one connection
   (already used by the player) and swallowed every failure into
   cues=0. Now ranges are scanned one at a time, clusters nearest
   the playhead first, inside a deadline, returning partial cues
   fast; the app re-asks as playback advances and accumulated
   cues/clusters are kept in the session so nothing refetches. */
PlaylistJob.prototype.getEmbeddedSubtitleText = function (
    template, trackNumber, atSeconds, durationSeconds, maxMs) {
  var self = this;
  var fetchRange = this.fetchRange || fetcher.fetchRange;
  /* Persistent cue cache (0.6.50): complete or well-covered cues
     return instantly, zero provider requests, movie untouched. */
  var atSec0 = Math.max(0, Number(atSeconds) || 0);
  var cachedCues = this.subtitleCache.get(template, trackNumber);
  if (cachedCues && Array.isArray(cachedCues.cues) &&
      cachedCues.cues.length &&
      (cachedCues.complete ||
       (cachedCues.coverageEnd || 0) > atSec0 + 600)) {
    var vtt0 = mkvSubs.cuesToVtt(cachedCues.cues,
      cachedCues.offsetMs || 0);
    return Promise.resolve({ vtt: vtt0, diagnostics: {
      cues: (vtt0.match(/-->/g) || []).length,
      offsetMs: cachedCues.offsetMs || 0,
      partial: !cachedCues.complete, cached: true,
      coverageEnd: cachedCues.coverageEnd || 0, code: '' } });
  }
  return this.embeddedSession(template).then(function (session) {
    var track = session.tracks.filter(function (t) {
      return t.number === Number(trackNumber);
    })[0];
    if (!track) throw Object.assign(
      new Error('Subtitle track not found.'), { code: 'bad_content' });
    if (!session._demuxState) session._demuxState = {};
    var state = session._demuxState[track.number] ||
      (session._demuxState[track.number] =
        { cues: [], scanned: {}, complete: false, nextOffset: -1 });
    /* Resume from persistent cues: extraction only fetches what
       is missing past the cached coverage. */
    if (!state.cues.length && cachedCues &&
        Array.isArray(cachedCues.cues) && cachedCues.cues.length) {
      state.cues = cachedCues.cues.slice();
      state.complete = !!cachedCues.complete;
    }
    var at = Math.max(0, Number(atSeconds) || 0);
    var scale = session.timestampScale || 1000000;
    var atTicks = at * 1000000 / scale;
    var offsetMs = session.firstClusterTime
      ? Math.round(session.firstClusterTime * scale / 1000000) : 0;
    /* Bounded burst (0.6.50): caller caps extraction so it shares
       the provider briefly, returns partial cues, and re-asks
       later when playback is stable again. */
    var budgetMs = Math.max(3000, Math.min(45000,
      Number(maxMs) || 45000));
    var deadline = Date.now() + budgetMs;
    var rangeErrors = 0, rangeErrorCode = '';
    var scanOpts = Object.assign({}, session.opts,
      { timeoutMs: 10000 });
    function coverageEndSec() {
      var last = 0;
      state.cues.forEach(function (c) {
        var endSec = ((c.endMs || c.startMs) - offsetMs) / 1000;
        if (endSec > last) last = endSec;
      });
      return last;
    }
    function finish() {
      if (state.cues.length) {
        self.subtitleCache.put(template, track.number, {
          cues: state.cues, complete: !!state.complete,
          offsetMs: offsetMs,
          coverageEnd: Math.round(coverageEndSec()) });
      }
      var vtt = mkvSubs.cuesToVtt(state.cues, offsetMs);
      var count = (vtt.match(/-->/g) || []).length;
      return { vtt: vtt, diagnostics: Object.assign({ cues: count,
        offsetMs: offsetMs, partial: !state.complete,
        coverageEnd: Math.round(coverageEndSec()),
        rangeErrors: rangeErrors, rangeErrorCode: rangeErrorCode,
        code: count ? '' : 'demux_no_cues' },
        session._demuxDiag || {}) };
    }
    if (state.complete) return finish();
    /* Already covered well past the playhead: no fetch at all. */
    if (state.cues.length && coverageEndSec() > at + 900)
      return finish();
    function scanRange(start, end, anchorTime, aligned) {
      var ctx = { track: track, codec: track.codec,
        timestampScale: scale, clusterTime: 0, anchored: false,
        anchorTime: anchorTime === undefined ? null : anchorTime,
        trackNumbers: session.trackNumbers || [],
        aligned: aligned !== false };
      return fetchRange(session.url, start, end, scanOpts)
        .then(function (r) {
          var found = mkvSubs.scanBlocks(r.buffer, ctx);
          return { cues: found, incompleteAt: ctx.incompleteAt,
            bytes: r.buffer.length };
        })
        .catch(function (err) {
          rangeErrors++;
          rangeErrorCode = (err && err.code) || 'network';
          return { cues: [], incompleteAt: -1, bytes: 0,
            failed: true };
        });
    }
    /* Sequential worker over prioritised ranges; stops at the
       deadline or once coverage passes playhead + 10 minutes. */
    function scanRanges(ranges) {
      var index = 0;
      function next() {
        if (index >= ranges.length) {
          if (!rangeErrors) state.complete = true;
          return Promise.resolve();
        }
        if (Date.now() > deadline ||
            (state.cues.length && coverageEndSec() > at + 900 &&
             index > 0))
          return Promise.resolve();
        var range = ranges[index++];
        if (state.scanned[range.key]) return next();
        state.scanned[range.key] = 1;
        return scanRange(range.start, range.end - 1, range.time,
          range.aligned).then(function (r) {
          if (r.failed) delete state.scanned[range.key];
          state.cues = state.cues.concat(r.cues);
          return next();
        });
      }
      return next();
    }
    function streamingScan(from, limit) {
      /* No cue index: walk clusters sequentially in 4MB chunks,
         advancing to the first truncated element so no chunk
         ever starts mid-video-block (the 0.6.47 cues=0 trap). */
      var atOffset = state.nextOffset >= 0 ? state.nextOffset : from;
      function next() {
        if (atOffset >= limit) {
          state.complete = true;
          return Promise.resolve();
        }
        if (Date.now() > deadline ||
            (state.cues.length && coverageEndSec() > at + 900))
          return Promise.resolve();
        var end = Math.min(atOffset + 4 * 1024 * 1024, limit);
        return scanRange(atOffset, end - 1, null, true)
          .then(function (r) {
            state.cues = state.cues.concat(r.cues);
            if (r.failed) return;
            var advance = r.incompleteAt > 0
              ? atOffset + r.incompleteAt : end;
            if (advance <= atOffset) advance = end;
            atOffset = advance;
            state.nextOffset = atOffset;
            return next();
          });
      }
      return next();
    }
    var total = session.total || Infinity;
    if (session.cuesAt === undefined) {
      var startAt = session.firstCluster >= 0
        ? session.firstCluster : session.segmentStart;
      session._demuxDiag = { cuesInIndex: 0, trackCues: 0,
        clusterFallback: true };
      return streamingScan(startAt, total).then(finish);
    }
    return session.fetchElement(mkvSubs.ID.cues, 8 * 1024 * 1024)
      .then(function (parsedCues) {
        var cues = parsedCues || [];
        if (!cues.length && session.firstCluster >= 0) {
          session._demuxDiag = { cuesInIndex: 0, trackCues: 0,
            clusterFallback: true };
          return streamingScan(session.firstCluster, total)
            .then(finish);
        }
        var mine = cues.filter(function (c) {
          return c.track === track.number && c.clusterPos >= 0 &&
            c.relativePos >= 0;
        });
        session._demuxDiag = { cuesInIndex: cues.length,
          trackCues: mine.length,
          clusterFallback: !mine.length };
        var ranges = [];
        if (mine.length) {
          /* Exact subtitle blocks: merge nearby into <=1MB
             ranges, nearest the playhead first. Range starts
             16 bytes early (relative-pos origin variance), so
             resync-validated scanning. */
          var points = mine.map(function (c) {
            return { at: session.segmentStart + c.clusterPos +
                Math.max(0, c.relativePos - 16), time: c.time };
          }).sort(function (a, b) { return a.at - b.at; });
          points.forEach(function (pt) {
            var last = ranges[ranges.length - 1];
            var wantEnd = Math.min(pt.at + 64 * 1024, total);
            if (last && pt.at - last.end < 256 * 1024 &&
                wantEnd - last.start <= 2 * 1024 * 1024) {
              last.end = Math.max(last.end, wantEnd);
            } else ranges.push({ start: pt.at, end: wantEnd,
              time: pt.time, aligned: false,
              key: 'x' + pt.at });
          });
        } else {
          /* Video-only cue index: scan each named cluster once,
             range to the next cluster, playhead-nearest first. */
          var byPos = {};
          cues.forEach(function (c) {
            if (c.clusterPos < 0) return;
            var pos = session.segmentStart + c.clusterPos;
            if (!byPos[pos] || c.time < byPos[pos].time)
              byPos[pos] = { start: pos, time: c.time };
          });
          var clusters = Object.keys(byPos).map(function (k) {
            return byPos[k];
          }).sort(function (a, b) { return a.start - b.start; });
          clusters.forEach(function (cl, i) {
            var nextPos = i + 1 < clusters.length
              ? clusters[i + 1].start : total;
            ranges.push({ start: cl.start,
              end: Math.min(nextPos, cl.start + 8 * 1024 * 1024,
                total),
              time: cl.time, aligned: true, key: 'c' + cl.start });
          });
        }
        ranges.sort(function (a, b) {
          return Math.abs(a.time - atTicks) -
            Math.abs(b.time - atTicks);
        });
        session._demuxDiag.ranges = ranges.length;
        return scanRanges(ranges).then(function () {
          /* Still nothing and ranges failed/were empty: streaming
             cluster scan from the first cluster as last resort. */
          if (!state.cues.length && session.firstCluster >= 0 &&
              state.nextOffset < 0)
            return streamingScan(session.firstCluster, total)
              .then(finish);
          return finish();
        });
      });
  });
};

PlaylistJob.prototype.clear = function () {
  this.index = null;
  this.combined = null;
  this.catalogueVersion = null;
  this.localLogos = {};
  this.credentials = null;
  this._embeddedCache = {};
  if (this.store) {
    this.store.remove('catalogue.json');
    this.store.remove('combined.json');
    this.store.remove('credentials.json');
    this.store.remove('local-logos.json');
    this.store.remove('stream-profile.json');
    this.subtitleCache.clear();
  }
  return this.emit({ status: 'idle', stage: 'idle', channels: 0, bytes: 0, error: null, code: null });
};

module.exports = { PlaylistJob: PlaylistJob, kindCounts: kindCounts };
