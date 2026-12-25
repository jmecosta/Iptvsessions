'use strict';
/* Shared playback URL candidates (verbatim in webOS + Tizen apps).
   Xtream live streams: webOS/Tizen <video> plays HLS (.m3u8) natively,
   raw MPEG-TS (.ts) usually fails. So live URLs try .m3u8 first, then
   .ts, then no extension. VOD/series keep their container extension.
   Pure logic, no DOM — unit-tested in apps/tv/test/stream-url.test.js. */
(function (global) {
  function mimeFor(url) {
    var clean = String(url || '').split('?')[0].toLowerCase();
    if (/\.m3u8$/.test(clean)) return 'application/vnd.apple.mpegurl';
    if (/\.ts$/.test(clean)) return 'video/mp2t';
    if (/\.mp4$/.test(clean)) return 'video/mp4';
    if (/\.mkv$/.test(clean)) return 'video/x-matroska';
    return '';
  }
  function labelFor(url) {
    var clean = String(url || '').split('?')[0].toLowerCase();
    if (/\.m3u8$/.test(clean)) return 'HLS';
    if (/\.ts$/.test(clean)) return 'MPEG-TS';
    return 'direct';
  }
  /* Ordered unique candidates for one stream URL. Only /live/ paths get
     extension variants; movie/series containers are left untouched. */
  function candidates(url) {
    var raw = String(url || '');
    if (!raw) return [];
    var q = raw.indexOf('?');
    var path = q >= 0 ? raw.slice(0, q) : raw;
    var query = q >= 0 ? raw.slice(q) : '';
    if (!/\/live\//.test(path)) return [{ url: raw, type: mimeFor(raw), label: labelFor(raw) }];
    var base = path.replace(/\.(m3u8|ts)$/i, '');
    return ['.m3u8', '.ts', ''].map(function (ext) {
      var u = base + ext + query;
      return { url: u, type: mimeFor(u), label: labelFor(u) };
    });
  }
  var api = { candidates: candidates, mimeFor: mimeFor, labelFor: labelFor };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.KanalistoStreamUrl = api;
})(typeof window !== 'undefined' ? window : globalThis);
