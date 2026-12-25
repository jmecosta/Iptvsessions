'use strict';
/* Provider stream-access probe (single responsibility).
   Test stream plays but real Xtream channels stall: the player is
   fine, provider access is the unknown (output format gate, UA gate,
   scheme, /live/ prefix, Referer gate, connection limit). This module
   probes, on the TV only and sequentially (connection limits!):
     1. player_api.php user_info: allowed_output_formats,
        max_connections, active_cons, auth/status.
     2. Stream URL variants (m3u8/ts/no ext x http/https x
        /live/user/pass/id vs user/pass/id) x User-Agents (SmartOne,
        VLC, IPTV Smarters, browser) x header profiles (Referer/Origin
        vs minimal), staged so a working combo is usually found in a
        few requests, capped, first playable wins. Playlists are only
        "working" if their first variant/segment also answers playable.
   Diagnostics record ONLY status/content-type/first-bytes kind/bytes/
   redirect count/safe code — never URL, host, or credentials. The
   winning combo is cached per providerHash in TV-local storage
   (stream-profile.json, no credentials/host in it) and applied to
   every later channel + the stream proxy UA/headers. */
var http = require('http');
var https = require('https');
var zlib = require('zlib');
var playlist = require('./playlist');

var USER_AGENTS = {
  smartone: 'Mozilla/5.0 (SMART-TV; Linux; Tizen 6.5) AppleWebKit/537.36 ' +
    '(KHTML, like Gecko) SamsungBrowser/4.0 TV Safari/537.36 SmartOne/1.0',
  vlc: 'VLC/3.0.20 LibVLC/3.0.20',
  smarters: 'IPTVSmartersPlayer',
  browser: 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 ' +
    '(KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36'
};
var UA_ORDER = ['smartone', 'vlc', 'smarters', 'browser'];
var SAMPLE_BYTES = 32768;
var TIMEOUT_MS = 1800;
var MAX_ATTEMPTS = 28;
var CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

function headersFor(uaId, headerProfile, url, range) {
  var headers = {
    'User-Agent': USER_AGENTS[uaId] || USER_AGENTS.smartone,
    Accept: '*/*',
    Connection: 'keep-alive'
  };
  if (range) headers.Range = range;
  if (headerProfile !== 'minimal') {
    var m = /^(https?:\/\/[^/?#]+)/i.exec(String(url || ''));
    if (m) { headers.Referer = m[1] + '/'; headers.Origin = m[1]; }
    headers['Accept-Language'] = 'en';
  }
  return headers;
}

/* Parse an Xtream stream URL into parts. Handles /live|movie|series/
   user/pass/id.ext and bare user/pass/id.ext. Returns null for
   non-Xtream URLs (probe then only tries scheme/ext of the raw URL). */
function parseStreamUrl(raw, kindHint) {
  var url = String(raw || '').trim();
  var m = /^(https?):\/\/([^/?#]+)(\/[^?#]*)(\?[^#]*)?$/i.exec(url);
  if (!m) return null;
  var scheme = m[1].toLowerCase(), authority = m[2], path = m[3] || '/';
  var query = m[4] || '';
  var at = authority.lastIndexOf('@');
  if (at >= 0) authority = authority.slice(at + 1);
  var seg = path.split('/').filter(function (s) { return s !== ''; });
  var kind = null, user = '', pass = '', idExt = '', explicitKind = false;
  var kindAt = seg.length - 4;
  if (kindAt >= 0 && /^(live|movie|series)$/i.test(seg[kindAt])) {
    kind = seg[kindAt].toLowerCase(); explicitKind = true;
    user = seg[kindAt + 1]; pass = seg[kindAt + 2]; idExt = seg[kindAt + 3];
  } else if (seg.length >= 3) {
    /* Bare user/pass/id has no kind in the URL. A movie/series hint
       from the catalogue must win over the old live default: probing
       a film under /live/ only earns HTTP 551/network-empty. */
    kind = /^(movie|series)$/i.test(String(kindHint || ''))
      ? String(kindHint).toLowerCase() : 'live';
    user = seg[seg.length - 3]; pass = seg[seg.length - 2];
    idExt = seg[seg.length - 1];
  } else return null;
  var idMatch = /^(.+?)(\.[a-z0-9]{2,5})?$/i.exec(idExt);
  var prefixSeg = explicitKind ? seg.slice(0, kindAt)
    : seg.slice(0, seg.length - 3);
  return {
    scheme: scheme, authority: authority, kind: kind,
    username: safeDecode(user), password: safeDecode(pass),
    streamId: idMatch ? idMatch[1] : idExt,
    ext: idMatch && idMatch[2] ? idMatch[2].toLowerCase() : '',
    prefix: prefixSeg.length ? '/' + prefixSeg.join('/') : '',
    query: query, explicitKind: explicitKind,
    pathStyle: explicitKind ? kind : 'bare',
    providerBase: scheme + '://' + authority +
      (prefixSeg.length ? '/' + prefixSeg.join('/') : '')
  };
}
function safeDecode(s) {
  try { return decodeURIComponent(s); } catch (e) { return s; }
}

function buildUrl(parts, variant) {
  var path = parts.prefix;
  /* pathStyle is the literal kind segment (live/movie/series) or
     'bare'. Never force /live/ onto a movie/series probe. */
  if (variant.pathStyle && variant.pathStyle !== 'bare') {
    path += '/' + variant.pathStyle;
  }
  path += '/' + encodeURIComponent(parts.username) + '/' +
    encodeURIComponent(parts.password) + '/' +
    encodeURIComponent(parts.streamId) + variant.ext;
  return variant.scheme + '://' + parts.authority + path + parts.query;
}

/* Apply a cached/winning profile to any channel URL of the provider. */
function transformUrl(raw, profile, kindHint) {
  if (!profile) return raw;
  var parts = parseStreamUrl(raw, kindHint ||
    (profile.streamKind !== 'vod' ? profile.streamKind : ''));
  if (!parts) return raw;
  if (parts.kind !== 'live') {
    if (profile.streamKind !== parts.kind && profile.streamKind !== 'vod') {
      return raw;
    }
    var ext = (profile.ext && (!profile.origExt ||
      profile.origExt === parts.ext)) ? profile.ext : parts.ext;
    var style = profile.pathStyle;
    if (!style || style === 'live') style = parts.pathStyle;
    return buildUrl(parts, {
      scheme: profile.scheme || parts.scheme, pathStyle: style, ext: ext
    });
  }
  return buildUrl(parts, {
    scheme: profile.scheme || parts.scheme,
    pathStyle: profile.pathStyle || 'live',
    ext: profile.ext !== undefined ? profile.ext : '.m3u8'
  });
}

function classify(buf, contentType) {
  if (!buf || !buf.length) return 'empty';
  var head = buf.toString('utf8', 0, Math.min(buf.length, 512));
  var trimmed = head.replace(/^\uFEFF/, '').trim();
  if (trimmed.indexOf('#EXTM3U') === 0) return 'playlist';
  if (buf[0] === 0x47 && (buf.length < 189 || buf[188] === 0x47)) return 'ts';
  if (buf.length > 8 && buf.toString('ascii', 4, 8) === 'ftyp') return 'mp4';
  if (buf.length > 4 && buf[0] === 0x1a && buf[1] === 0x45 &&
      buf[2] === 0xdf && buf[3] === 0xa3) return 'mkv';
  if (buf.length > 12 && buf.toString('ascii', 0, 4) === 'RIFF' &&
      buf.toString('ascii', 8, 12) === 'AVI ') return 'avi';
  if (/^<!doctype|^<html/i.test(trimmed)) return 'html';
  if (/^[[{]/.test(trimmed)) return 'json';
  var ct = String(contentType || '').toLowerCase();
  if (/mpegurl/.test(ct)) return 'playlist';
  if (/mp2t/.test(ct)) return 'ts';
  if (/text|html/.test(ct)) return 'text';
  return 'binary';
}
function isPlayableKind(kind) {
  return kind === 'playlist' || kind === 'ts' || kind === 'mp4' ||
    kind === 'mkv' || kind === 'avi';
}

/* One bounded GET: follows redirects, samples first bytes, aborts.
   Resolves (never rejects) a safe result; body text is internal only
   (playlist segment extraction / user_info JSON) and never returned
   in diagnostics. */
function requestSample(url, uaId, headerProfile, options, redirects) {
  options = options || {};
  redirects = redirects || 0;
  return new Promise(function (resolve) {
    var parsed;
    try { parsed = new URL(url); } catch (e) {
      return resolve({ status: null, contentType: '', kind: 'empty',
        bytes: 0, redirects: redirects, code: 'invalid_url', text: '' });
    }
    var transport = parsed.protocol === 'https:' ? https : http;
    var done = false;
    function finish(result) { if (!done) { done = true; resolve(result); } }
    var req = transport.request({
      protocol: parsed.protocol, hostname: parsed.hostname,
      port: parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
      path: parsed.pathname + parsed.search, method: 'GET',
      auth: parsed.username
        ? safeDecode(parsed.username) + ':' + safeDecode(parsed.password || '')
        : undefined,
      headers: headersFor(uaId, headerProfile, url, options.range)
    }, function (res) {
      var status = res.statusCode || 0;
      var contentType = String(res.headers['content-type'] || '');
      if (status >= 300 && status < 400 && res.headers.location) {
        res.resume();
        if (redirects >= 5) {
          return finish({ status: status, contentType: contentType,
            kind: 'empty', bytes: 0, redirects: redirects,
            code: 'redirect_blocked', text: '' });
        }
        var next;
        try { next = new URL(res.headers.location, url).href; }
        catch (e) { next = res.headers.location; }
        return requestSample(next, uaId, headerProfile, options, redirects + 1)
          .then(finish);
      }
      var stream = res;
      var encoding = String(res.headers['content-encoding'] || '').toLowerCase();
      try {
        if (encoding.indexOf('gzip') >= 0) stream = res.pipe(zlib.createGunzip());
        else if (encoding.indexOf('deflate') >= 0) stream = res.pipe(zlib.createInflate());
        else if (encoding.indexOf('br') >= 0 && zlib.createBrotliDecompress) {
          stream = res.pipe(zlib.createBrotliDecompress());
        }
      } catch (e) { stream = res; }
      var chunks = [], size = 0;
      var cap = options.sampleBytes || SAMPLE_BYTES;
      function settle() {
        var buf = Buffer.concat(chunks);
        finish({
          status: status, contentType: contentType,
          kind: classify(buf, contentType), bytes: size,
          redirects: redirects,
          code: status >= 200 && status < 300 ? 'ok' : 'http_status_' + status,
          text: buf.toString('utf8'), finalUrl: url
        });
      }
      stream.on('data', function (chunk) {
        chunks.push(chunk); size += chunk.length;
        if (size >= cap) { try { req.destroy(); } catch (e) { /* sampled */ } settle(); }
      });
      stream.on('end', settle);
      stream.on('error', function () {
        if (size > 0) settle();
        else finish({ status: status, contentType: contentType, kind: 'empty',
          bytes: 0, redirects: redirects, code: 'network', text: '' });
      });
    });
    req.setTimeout(options.timeoutMs || TIMEOUT_MS, function () {
      try { req.destroy(); } catch (e) { /* ignore */ }
      finish({ status: null, contentType: '', kind: 'empty', bytes: 0,
        redirects: redirects, code: 'timeout', text: '' });
    });
    req.on('error', function (err) {
      var code = err && err.code ? String(err.code) : '';
      finish({ status: null, contentType: '', kind: 'empty', bytes: 0,
        redirects: redirects, text: '',
        code: /CERT|SSL|TLS|EPROTO/.test(code) ? 'tls'
          : /ENOTFOUND|EAI_AGAIN/.test(code) ? 'dns' : 'network' });
    });
    req.end();
  });
}

function safeUserInfo(info) {
  if (!info || typeof info !== 'object') return null;
  var formats = Array.isArray(info.allowed_output_formats)
    ? info.allowed_output_formats.map(function (f) {
        return String(f).toLowerCase().replace(/[^a-z0-9]/g, '');
      }).filter(Boolean).slice(0, 8)
    : [];
  function num(v) {
    var n = Number(v);
    return isFinite(n) ? n : null;
  }
  return {
    auth: info.auth === undefined ? null : Number(info.auth) === 1,
    status: String(info.status || '').slice(0, 32),
    allowedOutputFormats: formats,
    maxConnections: num(info.max_connections),
    activeCons: num(info.active_cons)
  };
}

function probeUserInfo(parts, options) {
  if (!parts || !parts.username) return Promise.resolve(null);
  var url = parts.providerBase + '/player_api.php?username=' +
    encodeURIComponent(parts.username) + '&password=' +
    encodeURIComponent(parts.password);
  return requestSample(url, 'smartone', 'referer', options).then(function (r) {
    try {
      var json = JSON.parse(r.text || '{}');
      return safeUserInfo(json.user_info);
    } catch (e) { return null; }
  });
}

/* Staged candidate combos: most likely first, bounded total. */
function candidateCombos(parts, userInfo) {
  var formats = (userInfo && userInfo.allowedOutputFormats) || [];
  var exts = ['.m3u8', '.ts', ''];
  if (formats.length) {
    var allowed = exts.filter(function (e) {
      return formats.indexOf(e.replace('.', '') || 'ts') >= 0 ||
        (e === '' && formats.indexOf('ts') >= 0);
    });
    if (allowed.length) {
      exts = allowed.concat(exts.filter(function (e) {
        return allowed.indexOf(e) < 0;
      }));
    }
  }
  var scheme = parts.scheme;
  var flipped = scheme === 'https' ? 'http' : 'https';
  var combos = [], seen = {};
  function add(s, pathStyle, ext, ua, headers) {
    var key = [s, pathStyle, ext, ua, headers].join('|');
    if (seen[key]) return;
    seen[key] = 1;
    combos.push({ scheme: s, pathStyle: pathStyle, ext: ext,
      uaId: ua, headerProfile: headers });
  }
  if (parts.kind !== 'live') {
    /* VOD/series (0.6.38): literal movie/series path (or the bare
       original first, canonical kind segment second), flipped
       scheme early, then container swaps. Bounded and fast: the
       old list labelled every VOD probe "live" and burned ~8s
       before a 10-candidate fallback chain. */
    var origExt = parts.ext || '.mp4';
    var style = parts.pathStyle || parts.kind;
    var altStyle = style === 'bare' ? parts.kind : 'bare';
    [scheme, flipped].forEach(function (s) {
      add(s, style, origExt, 'smartone', 'referer');
    });
    [scheme, flipped].forEach(function (s) {
      add(s, altStyle, origExt, 'smartone', 'referer');
    });
    ['.mp4', '.mkv', '.avi', '.m3u8', '.ts'].forEach(function (ext) {
      if (ext !== origExt) add(scheme, style, ext, 'smartone', 'referer');
    });
    ['.mp4', '.mkv', '.avi', '.m3u8', '.ts'].forEach(function (ext) {
      if (ext !== origExt) add(scheme, style, ext, 'vlc', 'referer');
    });
    add(scheme, style, origExt, 'vlc', 'referer');
    add(flipped, style, origExt, 'vlc', 'referer');
    add(scheme, style, origExt, 'smartone', 'minimal');
    return combos;
  }
  /* Flipped scheme EARLY (0.6.36): many providers only answer on
     http while the playlist says https (or vice versa). Flipped
     used to be ~25th, so first play burned ~25 sequential probe
     timeouts = almost a minute. Winner is usually in stage 1. */
  [scheme, flipped].forEach(function (s) {
    exts.forEach(function (e) { add(s, 'live', e, 'smartone', 'referer'); });
  });
  UA_ORDER.slice(1).forEach(function (ua) {
    [scheme, flipped].forEach(function (s) {
      exts.forEach(function (e) { add(s, 'live', e, ua, 'referer'); });
    });
  });
  [scheme, flipped].forEach(function (s) {
    exts.forEach(function (e) { add(s, 'live', e, 'smartone', 'minimal'); });
    exts.forEach(function (e) { add(s, 'live', e, 'vlc', 'minimal'); });
  });
  exts.forEach(function (e) { add(scheme, 'live', e, 'browser', 'minimal'); });
  [scheme, flipped].forEach(function (s) {
    exts.forEach(function (e) { add(s, 'bare', e, 'smartone', 'referer'); });
    exts.forEach(function (e) { add(s, 'bare', e, 'vlc', 'referer'); });
  });
  return combos;
}

function firstPlaylistUri(text) {
  var lines = String(text || '').split(/\r?\n/);
  for (var i = 0; i < lines.length; i++) {
    var line = lines[i].trim();
    if (line && line.charAt(0) !== '#') return line;
    var m = /URI="([^"]+)"/.exec(line);
    if (m && /EXT-X-KEY|EXT-X-MAP/.test(line)) continue;
  }
  return '';
}

function StreamProbe(deps) {
  deps = deps || {};
  this.store = deps.store || null;
  this.requestSample = deps.requestSample || requestSample;
  this.timeoutMs = deps.timeoutMs || TIMEOUT_MS;
  this.maxAttempts = deps.maxAttempts || MAX_ATTEMPTS;
  this.memoryCache = {};
}
StreamProbe.prototype.cacheKey = function (parts) {
  /* Live and VOD/series profiles differ (ext/scheme/UA gates):
     never let a live .m3u8 profile poison episode playback. */
  var hash = playlist.providerHashHex(parts.providerBase);
  return hash ? hash + ':' + (parts.kind === 'live' ? 'live' : 'vod') : hash;
};
StreamProbe.prototype.readCache = function (parts) {
  var key = this.cacheKey(parts);
  if (!key) return null;
  var all = this.memoryCache;
  if (!Object.keys(all).length && this.store) {
    all = this.store.readJson('stream-profile.json') || {};
    this.memoryCache = all;
  }
  var profile = all[key];
  if (!profile || Date.now() - (profile.checkedAt || 0) > CACHE_TTL_MS) return null;
  return profile;
};
StreamProbe.prototype.writeCache = function (parts, profile) {
  var key = this.cacheKey(parts);
  if (!key) return;
  this.memoryCache[key] = profile;
  if (this.store) this.store.writeJson('stream-profile.json', this.memoryCache);
};
/* Invalidate one provider/kind profile (0.6.26): a forced re-probe
   must not leave the failed winner cached if no combo wins now. */
StreamProbe.prototype.invalidate = function (parts) {
  var key = this.cacheKey(parts);
  if (!key) return;
  this.readCache(parts); /* load memoryCache from disk first */
  delete this.memoryCache[key];
  if (this.store) this.store.writeJson('stream-profile.json', this.memoryCache);
};
StreamProbe.prototype.clearCache = function () {
  this.memoryCache = {};
  if (this.store) this.store.remove('stream-profile.json');
};

/* probe(url, {force}) -> {profile, attempts, userInfo, cached}
   profile: {scheme,pathStyle,ext,uaId,headerProfile,kind,checkedAt}
   attempts: safe diagnostics only (see header comment). */
StreamProbe.prototype.probe = function (rawUrl, options) {
  options = options || {};
  var self = this;
  var parts = parseStreamUrl(rawUrl, options.kind);
  if (!parts) {
    return Promise.resolve({ profile: null, attempts: [], userInfo: null,
      cached: false, code: 'invalid_url' });
  }
  if (options.force) this.invalidate(parts);
  if (!options.force) {
    var cached = this.readCache(parts);
    if (cached) {
      return Promise.resolve({ profile: cached, attempts: [],
        userInfo: cached.userInfo || null, cached: true });
    }
  }
  var vod = parts.kind !== 'live';
  var opts = { timeoutMs: options.timeoutMs ||
    (vod ? Math.min(this.timeoutMs, 1200) : this.timeoutMs) };
  if (vod) opts.range = 'bytes=0-' + (SAMPLE_BYTES - 1);
  /* user_info formats are a live-output gate; skip that request for
     movies/series instead of spending a probe timeout on it. */
  var infoPromise = vod ? Promise.resolve(null)
    : probeUserInfo(parts, opts);
  return infoPromise.then(function (userInfo) {
    var combos = candidateCombos(parts, userInfo)
      .slice(0, options.maxAttempts || (vod ? 16 : self.maxAttempts));
    var attempts = [];
    var index = 0;
    var probeStartedAt = Date.now();
    var deadlineMs = vod ? 8000 : 20000;
    function next() {
      if (index >= combos.length ||
          (attempts.length && Date.now() - probeStartedAt > deadlineMs)) {
        return { profile: null, attempts: attempts, userInfo: userInfo,
          cached: false };
      }
      var combo = combos[index++];
      var url = buildUrl(parts, combo);
      return self.requestSample(url, combo.uaId, combo.headerProfile, opts)
        .then(function (r) {
          var attempt = {
            variant: combo.scheme + ' ' + combo.pathStyle + ' ' +
              (combo.ext || 'no-ext'),
            ua: combo.uaId, headers: combo.headerProfile,
            status: r.status, contentType: r.contentType, kind: r.kind,
            bytes: r.bytes, redirects: r.redirects, code: r.code
          };
          attempts.push(attempt);
          var playable = r.status >= 200 && r.status < 300 &&
            isPlayableKind(r.kind);
          if (!playable) return next();
          if (r.kind !== 'playlist') return win(combo, r.kind);
          /* Playlist alone proves nothing: segments may 403. Verify
             the first variant/segment with the same UA/headers. */
          var uri = firstPlaylistUri(r.text);
          if (!uri) return win(combo, r.kind);
          var segUrl;
          try { segUrl = new URL(uri, r.finalUrl || url).href; }
          catch (e) { return next(); }
          return self.requestSample(segUrl, combo.uaId, combo.headerProfile, opts)
            .then(function (seg) {
              attempt.segmentStatus = seg.status;
              attempt.segmentKind = seg.kind;
              attempt.segmentCode = seg.code;
              if (seg.status >= 200 && seg.status < 300 &&
                  isPlayableKind(seg.kind)) {
                /* Master playlist: one more level to a real segment. */
                if (seg.kind === 'playlist') {
                  var uri2 = firstPlaylistUri(seg.text);
                  if (uri2) {
                    var seg2Url;
                    try { seg2Url = new URL(uri2, seg.finalUrl || segUrl).href; }
                    catch (e) { return next(); }
                    return self.requestSample(seg2Url, combo.uaId,
                      combo.headerProfile, opts).then(function (seg2) {
                      attempt.segmentStatus = seg2.status;
                      attempt.segmentKind = seg2.kind;
                      attempt.segmentCode = seg2.code;
                      return seg2.status >= 200 && seg2.status < 300 &&
                        isPlayableKind(seg2.kind)
                        ? win(combo, r.kind) : next();
                    });
                  }
                }
                return win(combo, r.kind);
              }
              return next();
            });
        });
    }
    function win(combo, kind) {
      var profile = {
        scheme: combo.scheme, pathStyle: combo.pathStyle, ext: combo.ext,
        uaId: combo.uaId, headerProfile: combo.headerProfile,
        kind: kind, streamKind: parts.kind,
        origExt: parts.ext || '', userInfo: userInfo,
        checkedAt: Date.now()
      };
      self.writeCache(parts, profile);
      return { profile: profile, attempts: attempts, userInfo: userInfo,
        cached: false };
    }
    return next();
  });
};

module.exports = {
  StreamProbe: StreamProbe,
  USER_AGENTS: USER_AGENTS,
  UA_ORDER: UA_ORDER,
  headersFor: headersFor,
  parseStreamUrl: parseStreamUrl,
  buildUrl: buildUrl,
  transformUrl: transformUrl,
  classify: classify,
  candidateCombos: candidateCombos,
  safeUserInfo: safeUserInfo,
  requestSample: requestSample
};
