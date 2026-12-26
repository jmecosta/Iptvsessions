/* Embedded subtitles via luna://com.webos.media (0.6.53 service-side).
   Primary path, as Velvo/Lampa do: the TV pipeline itself demuxes
   and draws embedded tracks; the page only enumerates/selects.
   Pattern: poll video.mediaId (assigned by the pipeline), subscribe
   to com.webos.media for sourceInfo (embedded audio/text streams),
   selectTrack {mediaId,type:'text',index} + setSubtitleEnable
   {mediaId,enable:true}. Undocumented on webOS TV (LG documents
   only external WebVTT), so every failure resolves false/[] and
   the caller falls back to our MKV demux renderer. */
(function (global) {
  'use strict';
  var SERVICE = 'luna://com.webos.media';

  function bridge() {
    if (typeof global.PalmServiceBridge !== 'undefined')
      return new global.PalmServiceBridge();
    if (typeof global.WebOSServiceBridge !== 'undefined')
      return new global.WebOSServiceBridge();
    return null;
  }
  function call(method, params, timeoutMs) {
    return new Promise(function (resolve, reject) {
      var b = bridge();
      if (!b) return reject(new Error('no luna bridge'));
      var settled = false;
      var timer = global.setTimeout(function () {
        if (settled) return;
        settled = true;
        try { b.cancel(); } catch (e) { /* ignore */ }
        var err = new Error('luna timeout'); err.code = 'timeout';
        reject(err);
      }, timeoutMs || 5000);
      b.onservicecallback = function (msg) {
        if (settled) return;
        var data;
        try { data = JSON.parse(msg); } catch (e) { data = {}; }
        settled = true;
        global.clearTimeout(timer);
        try { b.cancel(); } catch (e) { /* ignore */ }
        if (data.returnValue === false) {
          var err = new Error(data.errorText || 'luna error');
          err.code = data.errorCode || 'luna_error';
          reject(err);
        } else resolve(data);
      };
      try {
        b.call(SERVICE + '/' + method, JSON.stringify(params || {}));
      } catch (e) {
        global.clearTimeout(timer);
        reject(e);
      }
    });
  }
  /* sourceInfo shapes vary by webOS version: text/subtitle arrays
     of {index,language,codec,label}. Normalise defensively. */
  function parseSourceInfo(info) {
    var root = info && (info.sourceInfo || info);
    if (!root || typeof root !== 'object') return [];
    var list = root.text || root.subtitle || root.subtitles ||
      root.textInfo || root.subtitleInfo || root.textTracks || null;
    if (!list && Array.isArray(root.tracks)) {
      /* Some firmwares report one mixed tracks array. */
      list = root.tracks.filter(function (t) {
        return t && /text|subtitle|caption/i.test(
          String(t.type || t.kind || t.trackType || ''));
      });
    }
    if (!list && root.sourceInfo) return parseSourceInfo(root.sourceInfo);
    if (!list) list = [];
    if (!Array.isArray(list)) list = [list];
    return list.map(function (t, i) {
      t = t || {};
      var index = t.index !== undefined ? Number(t.index)
        : t.id !== undefined ? Number(t.id)
        : t.trackIndex !== undefined ? Number(t.trackIndex) : i;
      return {
        luna: true, embedded: true, lunaIndex: index,
        language: String(t.language || t.lang ||
          t.languageCode || ''),
        label: String(t.label || t.title || t.name || ''),
        codec: String(t.codec || t.codecId || '')
      };
    }).filter(function (t) { return isFinite(t.lunaIndex); });
  }
  function mediaIdOf(video) {
    return video && video.mediaId ? String(video.mediaId) : '';
  }
  function waitMediaId(video, timeoutMs) {
    var deadline = Date.now() + (timeoutMs || 15000);
    return new Promise(function (resolve) {
      (function poll() {
        var id = mediaIdOf(video);
        if (id) return resolve(id);
        if (Date.now() > deadline) return resolve('');
        global.setTimeout(poll, 50);
      })();
    });
  }
  /* Enumerate embedded text tracks. onTracks(tracks, diag) may
     fire more than once as sourceInfo updates; resolves final. */
  function discover(video, onTracks, timeoutMs) {
    return waitMediaId(video, timeoutMs).then(function (mediaId) {
      /* Service-side first (0.6.53): our JS service switches the
         pipeline, as CleanYourTV's service does; the page bridge
         may be ACL-denied for com.webos.media. */
      if (mediaId && global.KanalistoTvService &&
          KanalistoTvService.getPipelineSubtitles) {
        return KanalistoTvService.getPipelineSubtitles(mediaId)
          .then(function (r) {
            var tracks = (r && r.subtitles) || [];
            if (onTracks) onTracks(tracks,
              tracks.length ? 'found ' + tracks.length
                : (r && r.diag) || 'no_tracks');
            return tracks;
          }).catch(function () {
            if (onTracks) onTracks([], 'luna_error');
            return [];
          });
      }
      if (!mediaId) {
        if (onTracks) onTracks([], 'no_media_id');
        return [];
      }
      return new Promise(function (resolve) {
        var b = bridge(), done = false, last = [];
        if (!b) {
          if (onTracks) onTracks([], 'no_bridge');
          return resolve([]);
        }
        var timer = global.setTimeout(finish, 8000);
        function finish() {
          if (done) return;
          done = true;
          global.clearTimeout(timer);
          try { b.cancel(); } catch (e) { /* ignore */ }
          /* Always settle (0.6.50): the caller gates demux network
             work on Luna settling, so a silent timeout would leave
             subtitles queued forever. */
          if (!last.length && onTracks) onTracks([], 'no_tracks');
          resolve(last);
        }
        b.onservicecallback = function (msg) {
          var data;
          try { data = JSON.parse(msg); } catch (e) { return; }
          var tracks = parseSourceInfo(data);
          if (tracks.length) {
            last = tracks;
            if (onTracks) onTracks(tracks, 'found ' + tracks.length);
            finish();
          } else if (data && data.returnValue === false) {
            if (onTracks) onTracks([], 'luna_error');
            finish();
          }
        };
        try {
          b.call(SERVICE + '/subscribe', JSON.stringify(
            { mediaId: mediaId, subscribe: true }));
        } catch (e) {
          if (onTracks) onTracks([], 'luna_error');
          finish();
        }
      });
    }).catch(function () { return []; });
  }
  function select(video, index, demuxTracks, chosen) {
    return waitMediaId(video, 8000).then(function (mediaId) {
      if (!mediaId) return false;
      if (global.KanalistoTvService &&
          KanalistoTvService.selectPipelineSubtitle) {
        return KanalistoTvService.selectPipelineSubtitle(
          mediaId, index, demuxTracks, chosen)
          .then(function (r) { return !!(r && r.ok); })
          .catch(function () { return false; });
      }
      /* Enable, select, enable again (0.6.51 instant: 50ms mediaId poll, 2s calls): some firmwares only
         honour selectTrack once subtitles are enabled, others reset
         enable on select. Sequential calls, no provider network. */
      return call('setSubtitleEnable',
        { mediaId: mediaId, enable: true }, 2000)
        .catch(function () { return null; })
        .then(function () {
          return call('selectTrack',
            { mediaId: mediaId, type: 'text', index: Number(index) },
            2000);
        }).then(function () {
          return call('setSubtitleEnable',
            { mediaId: mediaId, enable: true }, 2000);
        }).then(function () { return true; })
        .catch(function () { return false; });
    });
  }
  function disable(video) {
    var mediaId = mediaIdOf(video);
    if (!mediaId) return Promise.resolve(false);
    if (global.KanalistoTvService &&
        KanalistoTvService.disablePipelineSubtitles) {
      return KanalistoTvService.disablePipelineSubtitles(mediaId)
        .then(function (r) { return !!(r && r.ok); })
        .catch(function () { return false; });
    }
    return call('setSubtitleEnable',
      { mediaId: mediaId, enable: false }, 5000)
      .then(function () { return true; })
      .catch(function () { return false; });
  }
  var api = { call: call, parseSourceInfo: parseSourceInfo,
    mediaIdOf: mediaIdOf, waitMediaId: waitMediaId,
    discover: discover, select: select, disable: disable,
    SERVICE: SERVICE };
  global.KanalistoMediaSubs = api;
  if (typeof module !== 'undefined' && module.exports)
    module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
