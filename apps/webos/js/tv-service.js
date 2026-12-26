/* Kanalisto TV JS-service client (single responsibility).
   Talks to the packaged Node service (com.kanalisto.app.service) over
   the Luna bus via PalmServiceBridge. The service downloads/parses/
   indexes the playlist natively on the TV — no browser CORS.
   Resolves null/false when unavailable (older package, desktop dev)
   so the app can fall back to in-browser fetch. */
(function (global) {
  'use strict';
  var SERVICE = 'luna://com.kanalisto.app.service';

  function bridge() {
    if (typeof global.PalmServiceBridge !== 'undefined') return new global.PalmServiceBridge();
    if (typeof global.WebOSServiceBridge !== 'undefined') return new global.WebOSServiceBridge();
    return null;
  }
  function available() { return !!bridge(); }

  /* One-shot call. Rejects on timeout / returnValue:false. */
  function call(method, params, timeoutMs) {
    return new Promise(function (resolve, reject) {
      var b = bridge();
      if (!b) return reject(new Error('TV service unavailable'));
      var settled = false;
      var timer = global.setTimeout(function () {
        if (settled) return;
        settled = true;
        try { b.cancel(); } catch (e) { /* ignore */ }
        var e=new Error('TV service timed out');e.code='timeout';reject(e);
      }, timeoutMs || 15000);
      b.onservicecallback = function (msg) {
        if (settled) return;
        var data;
        try { data = JSON.parse(msg); } catch (e) { data = {}; }
        settled = true;
        global.clearTimeout(timer);
        try { b.cancel(); } catch (e) { /* ignore */ }
        if (data.returnValue === false) {
          var err = new Error(data.errorText || data.error || 'TV service error');
          err.code = data.code || data.errorCode || '';
          reject(err);
        } else resolve(data);
      };
      b.call(SERVICE + '/' + method, JSON.stringify(params || {}));
    });
  }

  /* Install binding: installId lives in app localStorage, which the
     TV clears on uninstall. The service data dir (/media/internal)
     survives uninstall, so the service wipes its playlist/user data
     when it sees a different installId (fresh reinstall). Upgrades
     keep localStorage, so data is preserved. */
  function installId() {
    try {
      var id = global.localStorage.getItem('kanalisto.installId');
      if (!id) {
        id = 'i' + Date.now().toString(36) + Math.random().toString(36).slice(2, 12);
        global.localStorage.setItem('kanalisto.installId', id);
      }
      return id;
    } catch (e) { return ''; }
  }
  function ping(timeoutMs) {
    var configured = false;
    try { configured = !!(global.localStorage.getItem('kanalisto.deviceId') ||
      global.localStorage.getItem('kanalisto.ready') === '1'); } catch (e) {}
    return call('ping', { installId: installId(), configured: configured },
      timeoutMs || 8000).catch(function () { return null; });
  }

  /* Load a playlist in the service. onProgress(snapshot) receives real
     stages (downloading bytes -> parsing -> done) via a
     getStatus subscription; resolves the final snapshot + credentials. */
  function loadPlaylist(payload, onProgress) {
    var sub = bridge();
    var progressTimer = null;
    function stopProgress() {
      if (progressTimer) { global.clearInterval(progressTimer); progressTimer = null; }
      if (sub) { try { sub.cancel(); } catch (e) { /* ignore */ } sub = null; }
    }
    if (sub && onProgress) {
      sub.onservicecallback = function (msg) {
        try { onProgress(JSON.parse(msg)); } catch (e) { /* ignore */ }
      };
      try {
        sub.call(SERVICE + '/getStatus', JSON.stringify({ subscribe: true }));
      } catch (e) { sub = null; }
      /* Poll too: subscription delivery varies by webOS version. */
      progressTimer = global.setInterval(function () {
        call('getStatus', {}, 5000).then(function (s) {
          if (onProgress) onProgress(s);
        }).catch(function () { /* service busy */ });
      }, 2000);
    }
    /* Large playlists: download+parse+index can take minutes. */
    return call('loadPlaylist', payload, 10 * 60 * 1000).then(function (result) {
      stopProgress();
      return result;
    }, function (err) {
      stopProgress();
      throw err;
    });
  }

  function search(query, group, limit) {
    return call('search', { query: query || '', group: group || 'All', limit: limit || 60 }, 10000);
  }
  function getChannelsPage(offset, limit, timeoutMs, filter) {
    return call('getChannels', { offset: offset || 0, limit: limit || 5000,
      filter: filter || undefined }, timeoutMs || 30000);
  }
  function getCredentials(timeoutMs) {
    return call('getCredentials', {}, timeoutMs || 10000)
      .catch(function () { return null; });
  }
  function getLocalLogosPage(offset, limit) {
    return call('getLocalLogos', { offset: offset || 0, limit: limit || 500 }, 15000);
  }
  function getLocalLogosKeys(keys) {
    return call('getLocalLogos', { keys: keys || [] }, 15000)
      .catch(function () { return null; });
  }
  function clear() {
    return call('clear', {}, 8000).catch(function () { return null; });
  }
  /* TV-local stream proxy: returns a 127.0.0.1 URL the <video> element
     plays while the service fetches the provider stream natively.
     Resolves null when unavailable so the app falls back to direct. */
  function prepareStream(url, profile) {
    return call('prepareStream', { url: url, profile: profile || undefined,
      mode: /\.ts(\?|$)/i.test(url) ? 'ts'
        : /\.(mp4|mkv|avi|mov)(\?|$)/i.test(url) ? 'file' : 'hls' }, 4000)
      .catch(function () { return null; });
  }
  /* Provider stream-access probe (variants/UA/headers + user_info).
     Sequential bounded requests in the service; cached per provider.
     Resolves null when unavailable (older package). */
  function probeStream(url, force, kind) {
    return call('probeStream', { url: url, force: !!force,
      kind: kind || undefined }, 30000)
      .catch(function () { return null; });
  }
  /* TV-local image proxy fallback for logos the <img> cannot load
     directly (hotlink/UA/referer blocks, http CDN). */
  function prepareImage(url) {
    return call('prepareImage', { url: url }, 10000)
      .catch(function () { return null; });
  }
  /* Batch disk-cache proxy lookup: one call for all relevant logos. */
  function prepareImages(urls) {
    return call('prepareImages', { urls: urls || [] }, 15000)
      .catch(function () { return null; });
  }
  /* Native source-feed fetch (0.6.82): YouTube/RSS send no CORS
     headers; the service downloads the feed text on the TV.
     Resolves null when unavailable so browser fetch is tried. */
  function fetchText(url, headers) {
    return call('fetchText', { url: url, headers: headers || {} }, 60000)
      .then(function (r) {
        if (r && typeof r.text === 'string') return r.text;
        /* Empty/truncated Luna response (oversized provider JSON):
           a real failure, not "service unavailable" (0.6.87). */
        var e = new Error('Source feed response was empty');
        e.code = 'source_unreachable'; throw e; })
      .catch(function (e) {
        /* Coded service errors (http_status_*, timeout, tls, dns,
           too_large, network) are real verdicts, not "service
           unavailable": propagate them (0.6.86/0.6.87) instead of
           falling back to a CORS-blocked browser fetch that throws
           "Illegal invocation" on webOS and masks the real cause.
           Only an uncoded failure (no bridge / old package without
           the method) resolves null for the browser fallback. */
        if (e && e.code) throw e;
        return null; });
  }
  function getStreamDiagnostics() {
    return call('getStreamDiagnostics', {}, 5000)
      .catch(function () { return null; });
  }

  function refreshPlaylist(payload, onProgress) {
    /* Same progress subscription shape as loadPlaylist. */
    var sub = bridge(); var progressTimer = null;
    function stopProgress() {
      if (progressTimer) { global.clearInterval(progressTimer); progressTimer = null; }
      if (sub) { try { sub.cancel(); } catch (e) { /* ignore */ } sub = null; }
    }
    if (sub && onProgress) {
      sub.onservicecallback = function (msg) {
        try { onProgress(JSON.parse(msg)); } catch (e) { /* ignore */ }
      };
      try { sub.call(SERVICE + '/getStatus', JSON.stringify({ subscribe: true })); }
      catch (e) { sub = null; }
      progressTimer = global.setInterval(function () {
        call('getStatus', {}, 5000).then(function (st) {
          if (onProgress) onProgress(st);
        }).catch(function () { /* busy */ });
      }, 2000);
    }
    return call('refreshPlaylist', payload || {}, 10 * 60 * 1000).then(
      function (r) { stopProgress(); return r; },
      function (err) { stopProgress(); throw err; });
  }
  function getSeriesInfo(seriesId) {
    return call('getSeriesInfo', { seriesId: String(seriesId) }, 60000);
  }
  function getSubtitles(kind, refId) {
    return call('getSubtitles',
      { kind: String(kind), refId: String(refId) }, 20000);
  }
  function getSubtitleText(urlTemplate) {
    return call('getSubtitleText', { urlTemplate: String(urlTemplate) }, 20000);
  }
  function getEmbeddedSubtitles(urlTemplate) {
    return call('getEmbeddedSubtitles',
      { urlTemplate: String(urlTemplate) }, 30000);
  }
  function getEmbeddedSubtitleText(urlTemplate, trackNumber,
      atSeconds, durationSeconds, maxMs) {
    return call('getEmbeddedSubtitleText',
      { urlTemplate: String(urlTemplate),
        trackNumber: Number(trackNumber),
        atSeconds: Number(atSeconds) || 0,
        durationSeconds: Number(durationSeconds) || 0,
        maxMs: Number(maxMs) || 20000 }, 120000);
  }
  function getPipelineSubtitles(mediaId) {
    return call('getPipelineSubtitles',
      { mediaId: String(mediaId || '') }, 12000);
  }
  function selectPipelineSubtitle(mediaId, index, demuxTracks, chosen) {
    return call('selectPipelineSubtitle',
      { mediaId: String(mediaId || ''), index: Number(index),
        demuxTracks: demuxTracks || undefined,
        chosen: chosen || undefined }, 12000);
  }
  function disablePipelineSubtitles(mediaId) {
    return call('disablePipelineSubtitles',
      { mediaId: String(mediaId || '') }, 6000)
      .catch(function () { return null; });
  }
  var api = {
    available: available, call: call, ping: ping,
    loadPlaylist: loadPlaylist, search: search,
    getLocalLogosPage: getLocalLogosPage, getLocalLogosKeys: getLocalLogosKeys,
    getChannelsPage: getChannelsPage,
    getCredentials: getCredentials, clear: clear,
    prepareStream: prepareStream, probeStream: probeStream,
    getStreamDiagnostics: getStreamDiagnostics, prepareImage: prepareImage,
    prepareImages: prepareImages, fetchText: fetchText,
    refreshPlaylist: refreshPlaylist, getSeriesInfo: getSeriesInfo,
    getSubtitles: getSubtitles, getSubtitleText: getSubtitleText,
    getEmbeddedSubtitles: getEmbeddedSubtitles,
    getEmbeddedSubtitleText: getEmbeddedSubtitleText,
    getPipelineSubtitles: getPipelineSubtitles,
    selectPipelineSubtitle: selectPipelineSubtitle,
    disablePipelineSubtitles: disablePipelineSubtitles,
    SERVICE: SERVICE
  };
  global.KanalistoTvService = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
