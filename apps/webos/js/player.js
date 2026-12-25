/* Kanalisto webOS playback policy (single responsibility, pure logic).
   Native Starfish pipeline first via LG mediaOption, bundled hls.js/MSE
   as fallback. No DOM here except the optional Hls constructor check in
   app.js; this module is unit-tested in apps/tv/test/stream-url.test.js.

   LG webOS mediaOption (developer.lge.com mediaOption Parameters):
   source type is "<mime>;mediaOption=" + encodeURI(JSON.stringify({
     mediaTransportType: "HLS", option: { adaptiveStreaming: {...},
     mediaFormat: {type:"video"} } })). HLS MIME types also auto-select
   the HLS transport, but explicit mediaOption is what forces the
   native pipeline on sets where a bare .m3u8 source stalls at
   readyState 0. DRM (Widevine/PlayReady) options are deliberately not
   set: bring-your-own IPTV streams are clear; adding a drm block to a
   clear stream breaks Starfish pipeline selection. */
(function (global) {
  'use strict';
  var TEST_STREAM_URL = 'https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8';

  function isHevc(variant) {
    if (!variant) return false;
    if (variant.hevc) return true;
    return /hevc|h\.?265/i.test(String(variant.name || '') + ' ' +
      String(variant.qualityLabel || '') + ' ' + String(variant.codec || ''));
  }
  /* Strict playback order: every non-HEVC variant before any HEVC one,
     regardless of remembered quality — a remembered HEVC choice was
     exactly what stalled CANAL 11 while an H.264 variant existed.
     Only an explicit quality-picker selection (explicit=true) may put
     the chosen HEVC variant first. Within each codec class, higher
     playbackRank (FHD > HD > SD > 4K) wins. */
  function orderVariants(channel, explicit) {
    var variants = (channel && channel.variants && channel.variants.length)
      ? channel.variants.slice() : [channel];
    var current = variants[(channel && channel.variantIndex) || 0] || variants[0];
    variants.sort(function (a, b) {
      var ah = isHevc(a) ? 1 : 0, bh = isHevc(b) ? 1 : 0;
      if (ah !== bh) return ah - bh;
      return (b.playbackRank || 0) - (a.playbackRank || 0) ||
        (b.qualityRank || 0) - (a.qualityRank || 0);
    });
    if (explicit && current) {
      variants = [current].concat(variants.filter(function (v) {
        return v !== current;
      }));
    }
    return variants;
  }
  function mediaOption(transport) {
    var options = {
      mediaTransportType: transport,
      option: {
        mediaFormat: { type: 'video' },
        adaptiveStreaming: {
          audioOnly: false, adaptiveResolution: false,
          seamlessPlay: false, maxWidth: 1920, maxHeight: 1080
        }
      }
    };
    return encodeURI(JSON.stringify(options));
  }
  /* <source type> for the native Starfish pipeline. */
  function sourceType(url) {
    var clean = String(url || '').split('?')[0].toLowerCase();
    if (/\.m3u8$/.test(clean)) {
      return 'application/vnd.apple.mpegurl;mediaOption=' + mediaOption('HLS');
    }
    if (/\.ts$/.test(clean)) {
      return 'video/mp2t;mediaOption=' + mediaOption('URI');
    }
    if (/\.mp4$/.test(clean)) return 'video/mp4';
    if (/\.mkv$/.test(clean)) return 'video/x-matroska';
    return '';
  }
  function isHls(url) {
    return /\.m3u8(\?|$)/i.test(String(url || ''));
  }
  /* One-line proxy diagnostics, always rendered (never blank): status,
     safe code, content-type and counters, or an explicit "no request
     reached proxy yet" so a photo distinguishes app vs proxy vs
     provider failure. No URL/host/credentials. */
  function formatProxyDiag(d) {
    if (!d) return 'Proxy: diagnostics unavailable (service not answering)';
    var parts = [];
    parts.push(d.status ? 'HTTP ' + d.status : 'no HTTP status yet');
    if (d.code) parts.push('code ' + d.code);
    if (d.contentType) parts.push(d.contentType);
    if (d.kind) parts.push(d.kind);
    if (d.codec) parts.push('codec ' + d.codec);
    parts.push('req ' + (d.requests || 0) +
      ' · playlists ' + (d.playlists || 0) +
      ' · segments ' + (d.segments || 0) +
      ' · ' + (d.bytes || 0) + ' bytes');
    if (!d.requests) parts.push('player has not requested proxy yet');
    return 'Proxy: ' + parts.join(' · ');
  }
  var api = {
    TEST_STREAM_URL: TEST_STREAM_URL,
    isHevc: isHevc, orderVariants: orderVariants,
    mediaOption: mediaOption, sourceType: sourceType, isHls: isHls,
    formatProxyDiag: formatProxyDiag
  };
  global.KanalistoPlayer = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
