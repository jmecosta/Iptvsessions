/* Kanalisto webOS playback policy (single responsibility, pure logic).
   Native Starfish pipeline only via LG mediaOption (0.6.34): webOS has
   one hardware media pipeline, and hls.js/MSE transmuxing on the TV CPU
   was a stall source, not an escape from it. No DOM here; this module
   is unit-tested in apps/tv/test/stream-url.test.js.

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
  /* LG mediaOption adaptiveStreaming.bps.start: begin multivariant HLS
     at a modest bitrate so first frame is fast, then let Starfish
     adapt up. Single-variant IPTV playlists ignore it harmlessly. */
  var START_BPS = 2500000;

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
    var option = { mediaFormat: { type: 'video' } };
    if (transport === 'HLS') {
      option.adaptiveStreaming = {
        audioOnly: false, adaptiveResolution: true,
        seamlessPlay: true, maxWidth: 1920, maxHeight: 1080,
        bps: { start: START_BPS }
      };
    }
    return encodeURI(JSON.stringify({
      mediaTransportType: transport, option: option
    }));
  }
  /* <source type> for the native Starfish pipeline. */
  function sourceType(url, vod) {
    var clean = String(url || '').split('?')[0].toLowerCase();
    /* Samsung HTML5 fallback: mediaOption is LG-only syntax and a
       Tizen <source> carrying it may be rejected outright. Plain
       MIME types there; AVPlay is the primary Tizen engine. */
    if (global.KanalistoPlatform && global.KanalistoPlatform.plainSourceTypes) {
      if (/\.m3u8$/.test(clean)) return 'application/x-mpegURL';
      if (/\.ts$/.test(clean)) return 'video/mp2t';
      if (/\.(mp4|mkv|avi|mov|webm|m4v)$/.test(clean)) return 'video/mp4';
      return vod ? 'video/mp4' : '';
    }
    if (/\.m3u8$/.test(clean)) {
      return 'application/vnd.apple.mpegurl;mediaOption=' + mediaOption('HLS');
    }
    if (/\.ts$/.test(clean)) {
      return 'video/mp2t;mediaOption=' + mediaOption('URI');
    }
    /* File containers MUST carry mediaOption URI transport: a bare
       video/x-matroska (or empty) <source type> is skipped by the
       webOS Chromium/Starfish source selection without ever
       requesting the URL — exactly the series proxy req 0 failure.
       video/mp4 mime forces selection; Starfish sniffs the real
       container (mkv/avi/mov) from the stream itself. */
    if (/\.(mp4|mkv|avi|mov|webm|m4v)$/.test(clean)) {
      return 'video/mp4;mediaOption=' + mediaOption('URI');
    }
    /* Unknown/no extension (common VOD): force Starfish selection,
       it sniffs container/codec. Bare type = never requested. */
    return vod ? 'video/mp4;mediaOption=' + mediaOption('URI') : '';
  }
  /* Apply probe-winning scheme/pathStyle/ext to a live channel URL. */
  function transformStreamUrl(url, profile, kindHint) {
    if (!profile) return url;
    var m = /^(https?):\/\/([^/?#]+)(\/[^?#]*)(\?[^#]*)?$/i
      .exec(String(url || ''));
    if (!m) return url;
    var seg = m[3].split('/').filter(function (x) { return x !== ''; });
    var kind = null, user, pass, idExt, prefix, explicitKind = false;
    var kindAt = seg.length - 4;
    if (kindAt >= 0 && /^(live|movie|series)$/i.test(seg[kindAt])) {
      kind = seg[kindAt].toLowerCase(); explicitKind = true;
      user = seg[kindAt + 1]; pass = seg[kindAt + 2];
      idExt = seg[kindAt + 3]; prefix = seg.slice(0, kindAt);
    } else if (seg.length >= 3) {
      var hint = kindHint || (profile.streamKind !== 'vod'
        ? profile.streamKind : '');
      kind = /^(movie|series)$/i.test(String(hint || ''))
        ? String(hint).toLowerCase() : 'live';
      user = seg[seg.length - 3];
      pass = seg[seg.length - 2]; idExt = seg[seg.length - 1];
      prefix = seg.slice(0, seg.length - 3);
    } else return url;
    var id = idExt.replace(/\.[a-z0-9]{2,5}$/i, '');
    var origExt = (idExt.match(/\.[a-z0-9]{2,5}$/i) || [''])[0].toLowerCase();
    if (kind !== 'live') {
      /* VOD/series profile (probed separately from live): apply
         scheme always; ext only when this title's container matches
         the probed one (ext is per-title, scheme/UA are provider). */
      if (profile.streamKind !== kind && profile.streamKind !== 'vod') return url;
      var ext = (profile.ext && (!profile.origExt ||
        profile.origExt === origExt)) ? profile.ext : origExt;
      var style = profile.pathStyle;
      if (!style || style === 'live') style = explicitKind ? kind : 'bare';
      var filePath = (prefix.length ? '/' + prefix.join('/') : '') +
        (style === 'bare' ? '' : '/' + style) +
        '/' + user + '/' + pass + '/' + id + ext;
      return (profile.scheme || m[1]) + '://' + m[2] + filePath + (m[4] || '');
    }
    var path = (prefix.length ? '/' + prefix.join('/') : '') +
      (profile.pathStyle === 'bare' ? '' : '/live') +
      '/' + user + '/' + pass + '/' + id +
      (profile.ext !== undefined ? profile.ext : '.m3u8');
    return (profile.scheme || m[1]) + '://' + m[2] + path + (m[4] || '');
  }
  /* Fallback file URL variants when no probe profile: original,
     flipped scheme, then container ext swaps (episode
     container_extension is often missing/wrong on panels). */
  function fileUrlVariants(url) {
    var m = /^(https?):\/\/([^/?#]+)(\/[^?#]*?)(\.[a-z0-9]{2,5})?(\?[^#]*)?$/i
      .exec(String(url || ''));
    if (!m) return url ? [{ url: url, ext: '', scheme: '' }] : [];
    var scheme = m[1].toLowerCase();
    var flipped = scheme === 'https' ? 'http' : 'https';
    var origExt = (m[4] || '.mp4').toLowerCase();
    var combos = [[scheme, origExt], [flipped, origExt]];
    ['.mp4', '.mkv', '.avi', '.m3u8', '.ts'].forEach(function (ext) {
      if (ext !== origExt) combos.push([scheme, ext]);
    });
    combos.push([flipped, '.mp4']);
    var seen = {}, out = [];
    combos.forEach(function (c) {
      var u = c[0] + '://' + m[2] + m[3] + c[1] + (m[5] || '');
      if (seen[u]) return;
      seen[u] = 1;
      out.push({ url: u, ext: c[1], scheme: c[0] });
    });
    return out;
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
  function formatUserInfo(info) {
    if (!info) return 'Provider user_info: unavailable';
    var parts = [];
    if (info.allowedOutputFormats && info.allowedOutputFormats.length) {
      parts.push('formats ' + info.allowedOutputFormats.join('/'));
    }
    if (info.maxConnections !== null && info.maxConnections !== undefined) {
      parts.push('max_conn ' + info.maxConnections);
    }
    if (info.activeCons !== null && info.activeCons !== undefined) {
      parts.push('active ' + info.activeCons);
    }
    if (info.status) parts.push(info.status);
    if (info.auth === false) parts.push('AUTH REJECTED');
    return 'Provider: ' + (parts.join(' · ') || 'no user_info fields');
  }
  /* Retained probe attempt list: one compact line per attempt,
     safe fields only (variant/UA/headers/status/kind/code). */
  function formatProbeAttempts(attempts, profile, cached) {
    var lines = [];
    if (profile) {
      lines.push('Probe winner' + (cached ? ' (cached)' : '') + ': ' +
        profile.scheme + ' ' + profile.pathStyle + ' ' +
        (profile.ext || 'no-ext') + ' · UA ' + profile.uaId +
        ' · ' + profile.headerProfile + ' headers · ' + profile.kind);
    } else if (attempts && attempts.length) {
      lines.push('Probe: no working variant/UA combo found');
    }
    (attempts || []).slice(-10).forEach(function (a, i) {
      lines.push(' probe ' + (i + 1) + ': ' + a.variant + ' UA ' + a.ua +
        '/' + a.headers + ' -> ' +
        (a.status ? 'HTTP ' + a.status : a.code) + ' ' + a.kind +
        (a.contentType ? ' ' + a.contentType : '') +
        ' ' + (a.bytes || 0) + 'B' +
        (a.redirects ? ' redir ' + a.redirects : '') +
        (a.segmentStatus !== undefined
          ? ' seg HTTP ' + a.segmentStatus + ' ' + a.segmentKind : ''));
    });
    return lines;
  }
  /* Retained proxy attempt results across prepares. */
  function formatProxyAttempts(attempts) {
    return (attempts || []).slice(-8).map(function (a, i) {
      return ' proxy ' + (i + 1) + ': ' + a.kind + ' UA ' + (a.ua || '?') +
        '/' + (a.headers || '?') + ' -> ' +
        (a.status ? 'HTTP ' + a.status : 'no status') + ' ' + a.code +
        ' req ' + (a.requests || 0) + ' pl ' + (a.playlists || 0) +
        ' seg ' + (a.segments || 0) + ' ' + (a.bytes || 0) + 'B';
    });
  }
  /* Stream watchdog policy (0.6.5): a live stream that dies mid-play
     (provider drops the connection, segment 403s, pipeline wedges)
     must reconnect by itself instead of sitting on a frozen/black
     frame. Pure decision logic; app.js owns timers/DOM. */
  /* Live stall tolerance (0.6.26): HLS segments are 6-10s; a 6s
     watchdog fired on normal segment-boundary buffering and the
     reload loop was the constant Reconnecting cover. 10s of no
     advance is a real stall. */
  var STALL_MS = 10000, MAX_RECOVERIES = 2;
  /* VOD (0.6.24): a movie file buffers in bursts (moov seek, Range
     refill, provider throttling) — 6s is a false stall, and every
     false recovery reloads the file and re-buffers: the constant
     Reconnecting loop. Movies get 30s before the watchdog acts,
     more recoveries, and a natural end is not a stall. */
  var VOD_STALL_MS = 30000, MAX_RECOVERIES_VOD = 4;
  function backoffDelay(attempt) {
    return Math.min(500 * Math.pow(2, Math.max(0, attempt - 1)), 4000);
  }
  /* state: {userPaused, recovering, ended, error, paused,
     bufferingSince, lastAdvanceAt}; returns reason or null. */
  function stallReason(state, now) {
    if (!state || state.userPaused || state.recovering) return null;
    var limit = state.vod ? VOD_STALL_MS : STALL_MS;
    if (state.ended) return state.vod ? null : 'ended';
    /* Never kill a playing stream (0.6.47): Starfish can leave a
       stale v.error set while currentTime keeps advancing; the
       watchdog treated that as fatal every tick and tore down a
       playing movie (5 recoveries, candidate 131s). Advancing
       recently = healthy, whatever error/buffering flags say. */
    if (state.lastAdvanceAt != null &&
        now - state.lastAdvanceAt < Math.min(limit, 5000))
      return null;
    /* Subtitle-work grace (0.6.50): a demux scan/extraction burst
       shares the provider with the movie; buffering it causes must
       not make the watchdog tear the candidate down mid-burst —
       that teardown + immediate reload was the stopping loop.
       Bounded: grace expires, then normal recovery resumes. */
    if (state.subtitleGraceUntil && now < state.subtitleGraceUntil)
      return null;
    if (state.error) return 'media error';
    if (state.bufferingSince && now - state.bufferingSince > limit) {
      return 'buffering >' + (limit / 1000) + 's';
    }
    if (!state.paused && state.lastAdvanceAt != null &&
        now - state.lastAdvanceAt > limit) {
      return 'currentTime frozen >' + (limit / 1000) + 's';
    }
    return null;
  }
  /* Recovery policy (0.6.26, requirement #1 streams must not fail):
     NEVER reload the same live candidate and never skip the rest of
     a channel. First stall: soft resume in place. Any further stall
     or media error: move to the NEXT candidate (direct -> proxy ->
     next quality), so every native path for the channel is
     actually tried before giving up / re-probing. VOD keeps
     resume-position reloads (file Range), then next candidate. */
  function recoveryAction(state) {
    if (!state || !state.started) return 'fail';
    var hard = state.reason === 'media error' || state.reason === 'ended';
    if (state.vod) {
      /* One resume-reload, then NEXT candidate (proxy fallback):
         4 reloads of the same dead file at ~30s watchdog each was
         the 131s candidate grind. */
      if (state.consecutive >= 2) return 'next-candidate';
      if (state.consecutive >= MAX_RECOVERIES_VOD) return 'next-candidate';
      return (!hard && state.consecutive === 0) ? 'soft' : 'reload';
    }
    return (!hard && state.consecutive === 0) ? 'soft' : 'next-candidate';
  }
  /* Sequential provider access (0.6.50): movie, probe, subtitle
     scan/extraction and candidate reloads must never hold provider
     connections at the same time — max_connections=1 accounts kill
     one of them, so the movie stopped AND subtitles never landed.
     Demux network work is allowed only once Luna has settled with
     no tracks (Luna needs no connection at all) and playback is
     stable (advancing, readyState>=3, not recovering/buffering),
     paused, or already failed. */
  function subtitleWorkAllowed(state) {
    if (!state) return false;
    if (state.lunaFound) return false;
    if (!state.lunaSettled) return false;
    if (state.recovering || state.buffering) return false;
    if (state.userPaused || state.failed) return true;
    return !!(state.playing && state.readyState >= 3 &&
      state.advanceAgeMs != null && state.advanceAgeMs < 3000);
  }
  /* Release delay between tearing one candidate down and opening
     the next provider connection, so a 1-connection session is
     actually released instead of colliding with its replacement. */
  function candidateReleaseDelay(vod, started) {
    if (vod) return started ? 1500 : 800;
    return started ? 600 : 250;
  }

  /* After MAX_RECOVERIES on one variant, skip its remaining engine
     candidates and continue at the next variant. */
  function nextVariantIndex(list, from, variantKey) {
    for (var i = from; i < (list || []).length; i++) {
      if (list[i].variantKey !== variantKey) return i;
    }
    return (list || []).length;
  }

  /* VOD/series controls policy (0.6.14): movies/episodes get a
     timeline + seek, live keeps channel zapping. Pure logic. */
  function isVod(channel) {
    if (!channel) return false;
    if (channel.kind === 'movie' || channel.kind === 'series' ||
        channel._episode) return true;
    var t = String(channel.streamUrlTemplate || channel.url || '');
    return t.indexOf('/movie/') >= 0 || t.indexOf('/series/') >= 0;
  }
  function formatTime(sec) {
    if (!isFinite(sec) || sec < 0) return '--:--';
    sec = Math.floor(sec);
    var h = Math.floor(sec / 3600), m = Math.floor(sec % 3600 / 60),
      s = sec % 60, mm = (m < 10 && h ? '0' : '') + m,
      ss = (s < 10 ? '0' : '') + s;
    return h ? h + ':' + mm + ':' + ss : mm + ':' + ss;
  }
  function seekTarget(current, delta, duration) {
    var t = (isFinite(current) ? current : 0) + delta;
    if (t < 0) t = 0;
    if (isFinite(duration) && duration > 0 && t > duration - 1) {
      t = Math.max(0, duration - 1);
    }
    return t;
  }
  function timeline(current, duration, bufferedEnd) {
    var ok = isFinite(duration) && duration > 0;
    var pct = ok ? Math.max(0, Math.min(100, current / duration * 100)) : 0;
    var bpct = ok && isFinite(bufferedEnd)
      ? Math.max(pct, Math.min(100, bufferedEnd / duration * 100)) : pct;
    return { percent: pct, bufferedPercent: bpct,
      elapsed: formatTime(current),
      remaining: ok ? '-' + formatTime(Math.max(0, duration - current))
        : '--:--',
      duration: ok ? formatTime(duration) : '--:--', seekable: ok };
  }
  /* Next episode in picker order (season/episode sorted by service). */
  function nextEpisode(episodes, index) {
    if (!episodes || index == null || index < 0 ||
        index + 1 >= episodes.length) return null;
    return { episode: episodes[index + 1], index: index + 1 };
  }
  /* Cycle tracks: -1 = off (subtitles) then 0..count-1. */
  function cycleTrack(current, count, allowOff) {
    if (!count) return -1;
    var next = current + 1;
    if (next >= count) return allowOff ? -1 : 0;
    return next;
  }
  /* Fast start (0.6.34): fail a silent candidate quickly, but if
     bytes/metadata are arriving give buffering time — no blocks
     from an over-eager timeout. */
  function startTimeout(vod, progress, proxy) {
    /* Fast fail (0.6.38): a silent movie candidate gets 6s, one
       with bytes/metadata 12s. The old 10s/25s per candidate over
       a 10-candidate chain was the ~60s Donnie Darko start.
       Live (0.6.74): the 0.6.73 cut to 4s/7s killed slow-but-
       working starts — every IPTV channel stopped while SmartOne
       played. Direct reverts to 5s/10s; the TV-local proxy (the
       candidate that sends the probe-winning UA/Referer and
       fetches playlist+segments before first frame) gets 9s/15s.
       Streams must not fail beats shaving seconds. */
    if (vod) return progress ? 12000 : 6000;
    if (proxy) return progress ? 15000 : 9000;
    return progress ? 10000 : 5000;
  }
  /* Whole start budget before re-probing/falling back: no single
     candidate chain may sit near a minute again, but exhausting
     it must never skip the re-probe/fallback chains (0.6.74). */
  function startBudget(vod) { return vod ? 24000 : 30000; }
  /* Playback timing diagnostics (0.6.34): elapsed ms from the play
     request to each native pipeline milestone. Safe fields only. */
  function formatTiming(t) {
    if (!t) return 'Timing: unavailable';
    function ms(v) {
      return v === null || v === undefined ? '-' : Math.round(v) + 'ms';
    }
    return 'Timing: total ' + ms(t.totalMs) +
      ' · probe ' + ms(t.probeMs) +
      ' · candidate ' + ms(t.candidateMs) +
      ' · progress ' + ms(t.progressMs) +
      ' · metadata ' + ms(t.metadataMs) +
      ' · canplay ' + ms(t.canplayMs) +
      ' · playing ' + ms(t.playingMs) +
      ' · start ' + (START_BPS / 1000000) + 'Mbps native-only';
  }
  var api = {
    STALL_MS: STALL_MS, MAX_RECOVERIES: MAX_RECOVERIES,
    VOD_STALL_MS: VOD_STALL_MS, MAX_RECOVERIES_VOD: MAX_RECOVERIES_VOD,
    START_BPS: START_BPS, formatTiming: formatTiming,
    backoffDelay: backoffDelay, startTimeout: startTimeout,
    startBudget: startBudget, stallReason: stallReason,
    recoveryAction: recoveryAction,
    subtitleWorkAllowed: subtitleWorkAllowed,
    candidateReleaseDelay: candidateReleaseDelay,
    nextVariantIndex: nextVariantIndex,
    TEST_STREAM_URL: TEST_STREAM_URL,
    isHevc: isHevc, orderVariants: orderVariants,
    mediaOption: mediaOption, sourceType: sourceType, isHls: isHls,
    transformStreamUrl: transformStreamUrl,
    fileUrlVariants: fileUrlVariants,
    formatProxyDiag: formatProxyDiag, formatUserInfo: formatUserInfo,
    formatProbeAttempts: formatProbeAttempts,
    formatProxyAttempts: formatProxyAttempts,
    isVod: isVod, formatTime: formatTime, seekTarget: seekTarget,
    timeline: timeline, nextEpisode: nextEpisode,
    cycleTrack: cycleTrack
  };
  global.KanalistoPlayer = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
