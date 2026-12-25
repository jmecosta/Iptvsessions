'use strict';
/* Service-side embedded subtitles (0.6.53).
   CleanYourTV pattern: the page cannot switch MKV tracks, so it
   asks its TV service, which switches them on the film's media
   pipeline (com.webos.media selectTrack + setSubtitleEnable);
   the track list is read while the film loads. Our JS service
   does the same via service.call/subscribe — the app bridge may
   be ACL-denied for com.webos.media, the service bus identity
   is the one other webOS players use. Demux track order maps to
   pipeline text order by language occurrence (nth English demux
   track -> nth English pipeline track), so selection works even
   when sourceInfo never arrives: selectTrack type 'text' takes
   the text-track ordinal. */
var MEDIA = 'luna://com.webos.media';

function langOf(t) {
  return String((t && (t.language || t.lang || t.label)) || '')
    .toLowerCase().slice(0, 3);
}
/* Parse com.webos.media sourceInfo into text tracks. Explicit
   index/id is kept as streamIndex; lunaIndex (what selectTrack
   type:'text' receives) is the ordinal among text tracks unless
   the firmware already numbers text tracks from 0..n-1. */
function parseSourceInfo(info) {
  var root = info && (info.sourceInfo || info);
  if (!root || typeof root !== 'object') return [];
  if (root.sourceInfo && root.sourceInfo !== root)
    return parseSourceInfo(root.sourceInfo);
  var list = root.text || root.subtitle || root.subtitles ||
    root.textInfo || root.subtitleInfo || root.textTracks || null;
  if (!list && Array.isArray(root.tracks)) {
    list = root.tracks.filter(function (t) {
      return t && /text|subtitle|caption/i.test(
        String(t.type || t.kind || t.trackType || ''));
    });
  }
  if (!list) return [];
  if (!Array.isArray(list)) list = [list];
  var tracks = list.map(function (t, i) {
    t = t || {};
    var explicit = t.index !== undefined ? Number(t.index)
      : t.id !== undefined ? Number(t.id)
      : t.trackIndex !== undefined ? Number(t.trackIndex) : NaN;
    return {
      luna: true, embedded: true, ordinal: i,
      streamIndex: isFinite(explicit) ? explicit : null,
      lunaIndex: i,
      language: String(t.language || t.lang ||
        t.languageCode || ''),
      label: String(t.label || t.title || t.name || ''),
      codec: String(t.codec || t.codecId || '')
    };
  });
  /* Firmware numbering text tracks 0..n-1 explicitly: trust it. */
  var sequential = tracks.every(function (t, i) {
    return t.streamIndex === i;
  });
  if (!sequential && tracks.length &&
      tracks.every(function (t) { return t.streamIndex !== null; })) {
    /* Explicit ids are stream indexes (e.g. MKV track numbers);
       selectTrack type:'text' still wants the text ordinal, but
       keep streamIndex for diagnostics/mapping. */
  }
  return tracks;
}
/* Map demux (MKV index) tracks onto pipeline text tracks.
   Returns demux tracks annotated with lunaIndex/ordinal: matched
   by language occurrence when a pipeline list exists, otherwise
   by demux order alone (list read while the film loads). */
function mapDemuxToPipeline(demuxTracks, pipelineTracks) {
  var demux = Array.isArray(demuxTracks) ? demuxTracks : [];
  var pipe = Array.isArray(pipelineTracks) ? pipelineTracks : [];
  var seen = {};
  return demux.map(function (t, i) {
    var lang = langOf(t);
    var occurrence = seen[lang] || 0;
    seen[lang] = occurrence + 1;
    var match = null, matchCount = -1;
    for (var j = 0; j < pipe.length; j++) {
      if (langOf(pipe[j]) === lang) {
        matchCount++;
        if (matchCount === occurrence) { match = pipe[j]; break; }
      }
    }
    if (!match && pipe[i]) match = pipe[i];
    return Object.assign({}, t, {
      ordinal: i,
      lunaIndex: match ? match.lunaIndex : i,
      streamIndex: match ? match.streamIndex : null,
      mapped: !!match
    });
  });
}
function MediaSubtitles(service) {
  this.service = service || null;
}
MediaSubtitles.prototype.attach = function (service) {
  this.service = service;
};
MediaSubtitles.prototype.call = function (method, params, timeoutMs) {
  var service = this.service;
  return new Promise(function (resolve, reject) {
    if (!service || !service.call)
      return reject(Object.assign(new Error('no luna service'),
        { code: 'no_service' }));
    var settled = false;
    var timer = setTimeout(function () {
      if (settled) return;
      settled = true;
      reject(Object.assign(new Error('luna timeout'),
        { code: 'timeout' }));
    }, timeoutMs || 3000);
    try {
      service.call(MEDIA + '/' + method, params || {},
        function (message) {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          var data = (message && message.payload) || {};
          if (data.returnValue === false) {
            reject(Object.assign(
              new Error(data.errorText || 'luna error'),
              { code: data.errorCode || 'luna_error' }));
          } else resolve(data);
        });
    } catch (e) {
      clearTimeout(timer);
      reject(e);
    }
  });
};
/* Subscribe for sourceInfo while the film loads; resolves the
   first non-empty text list, or [] on timeout/error. */
MediaSubtitles.prototype.discover = function (mediaId, timeoutMs) {
  var self = this;
  if (!mediaId) return Promise.resolve([]);
  return new Promise(function (resolve) {
    var done = false, sub = null;
    function finish(tracks) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { if (sub && sub.cancel) sub.cancel(); } catch (e) {}
      resolve(tracks || []);
    }
    var timer = setTimeout(function () { finish([]); },
      timeoutMs || 8000);
    try {
      if (self.service && self.service.subscribe) {
        sub = self.service.subscribe(MEDIA + '/subscribe',
          { mediaId: String(mediaId), subscribe: true });
        sub.on('response', function (message) {
          var data = (message && message.payload) || {};
          var tracks = parseSourceInfo(data);
          if (tracks.length) finish(tracks);
          else if (data.returnValue === false) finish([]);
        });
        sub.on('cancel', function () { finish([]); });
      } else {
        self.call('subscribe',
          { mediaId: String(mediaId), subscribe: true }, 8000)
          .then(function (data) { finish(parseSourceInfo(data)); })
          .catch(function () { finish([]); });
      }
    } catch (e) { finish([]); }
  });
};
/* Select by demux track (mapped) or raw pipeline index.
   Enable -> select -> enable, sequential, service-side. */
MediaSubtitles.prototype.select = function (mediaId, index) {
  var self = this;
  if (!mediaId || !isFinite(Number(index)))
    return Promise.resolve(false);
  var params = { mediaId: String(mediaId), enable: true };
  return this.call('setSubtitleEnable', params, 2000)
    .catch(function () { return null; })
    .then(function () {
      return self.call('selectTrack', {
        mediaId: String(mediaId), type: 'text',
        index: Number(index)
      }, 2000);
    }).then(function () {
      return self.call('setSubtitleEnable', params, 2000);
    }).then(function () { return true; })
    .catch(function () { return false; });
};
MediaSubtitles.prototype.disable = function (mediaId) {
  if (!mediaId) return Promise.resolve(false);
  return this.call('setSubtitleEnable',
    { mediaId: String(mediaId), enable: false }, 2000)
    .then(function () { return true; })
    .catch(function () { return false; });
};
/* Full flow: discover pipeline list (while loads), map the chosen
   demux track onto it, switch. Falls back to demux ordinal when
   sourceInfo is empty — the list we already read from the file. */
MediaSubtitles.prototype.selectDemux = function (
    mediaId, demuxTracks, chosen) {
  var self = this;
  chosen = chosen || {};
  return this.discover(mediaId, 3000).then(function (pipe) {
    var mapped = mapDemuxToPipeline(demuxTracks, pipe);
    var pick = mapped.filter(function (t) {
      return chosen.trackNumber !== undefined &&
        Number(t.trackNumber) === Number(chosen.trackNumber);
    })[0] || mapped[Number(chosen.ordinal) || 0] || null;
    var index = pick ? pick.lunaIndex
      : Number(chosen.lunaIndex !== undefined
        ? chosen.lunaIndex : chosen.ordinal || 0);
    return self.select(mediaId, index).then(function (ok) {
      return { ok: ok, index: index,
        pipelineTracks: pipe.length,
        mapped: !!(pick && pick.mapped) };
    });
  });
};
module.exports = {
  MediaSubtitles: MediaSubtitles,
  parseSourceInfo: parseSourceInfo,
  mapDemuxToPipeline: mapDemuxToPipeline,
  MEDIA: MEDIA
};
