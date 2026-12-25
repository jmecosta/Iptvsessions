'use strict';
/* TV-local stream proxy (single responsibility).
   Direct HLS from the provider fails in the webOS <video> element for
   many Xtream providers (User-Agent gates, redirects, relative segment
   URLs, TLS quirks). This proxy runs inside the TV JS service on
   127.0.0.1 only: the app plays a localhost URL, the service fetches
   the provider stream natively with player-like headers, follows
   redirects, rewrites HLS playlist segment/key/variant URLs back
   through the proxy, and streams TS segments through.
   Credentials exist only in target URLs held in TV memory / signed
   localhost URLs — the Kanalisto backend never sees the stream.
   Diagnostics carry only status/content-type/safe codes, never
   URL/host/credentials. */
var http = require('http');
var https = require('https');
var crypto = require('crypto');
var zlib = require('zlib');
var streamProbe = require('./stream-probe');
var ImageCache = require('./image-cache').ImageCache;

var MAX_PLAYLIST_BYTES = 2 * 1024 * 1024;
var HEADER_TIMEOUT_MS = 20000;
var MAX_REDIRECTS = 5;
/* Player-like headers: several providers gate streams by User-Agent
   (SmartOne/Smart IPTV style) or require a Referer from their origin. */
var USER_AGENT = 'Mozilla/5.0 (SMART-TV; Linux; Tizen 6.5) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) SamsungBrowser/4.0 TV Safari/537.36 SmartOne/1.0';

function fail(code, message) {
  var e = new Error(message);
  e.code = code;
  return e;
}
function b64urlEncode(text) {
  return Buffer.from(String(text), 'utf8').toString('base64')
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function b64urlDecode(text) {
  var s = String(text || '').replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  return Buffer.from(s, 'base64').toString('utf8');
}
function extOf(url) {
  var clean = String(url || '').split('?')[0].toLowerCase();
  var m = /\.(m3u8|ts|m4s|cmfv|mp4|mkv|avi|mov|webm|m4v|aac|mp3|key)$/.exec(clean);
  return m ? '.' + m[1] : '';
}
function originOf(url) {
  var m = /^(https?:\/\/[^/?#]+)/i.exec(String(url || ''));
  return m ? m[1] : '';
}
function resolveUrl(base, rel) {
  try { return new URL(rel, base).href; } catch (e) { /* manual below */ }
  if (/^https?:\/\//i.test(rel)) return rel;
  if (rel.charAt(0) === '/') return originOf(base) + rel;
  return base.replace(/[^/]*(\?.*)?$/, '') + rel;
}
function isFileTarget(url) {
  return /\.(mp4|mkv|avi|mov|webm|m4v)(\?|$)/i.test(String(url || ''));
}
function fileContentType(url, upstreamType) {
  var ct = String(upstreamType || '').toLowerCase();
  if (ct && ct.indexOf('octet-stream') < 0 && ct.indexOf('text/') !== 0) {
    return upstreamType;
  }
  if (/\.mkv(\?|$)/i.test(url)) return 'video/x-matroska';
  if (/\.avi(\?|$)/i.test(url)) return 'video/x-msvideo';
  if (/\.webm(\?|$)/i.test(url)) return 'video/webm';
  return 'video/mp4';
}
function isPlaylist(contentType, url, head) {
  var ct = String(contentType || '').toLowerCase();
  if (ct.indexOf('mpegurl') >= 0 || ct.indexOf('x-mpegurl') >= 0) return true;
  if (/\.m3u8(\?|$)/i.test(String(url || ''))) return true;
  return !!head && head.indexOf('#EXTM3U') === 0;
}

/* Parse a single HTTP Range (0.6.52). Suffix ranges resolve once
   the total size is known. Multi-range: first range wins. */
function parseRange(header) {
  var m = /^bytes=(\d*)-(\d*)/.exec(String(header || '').trim());
  if (!m || (m[1] === '' && m[2] === '')) return null;
  if (m[1] === '') return { suffix: parseInt(m[2], 10) };
  return { start: parseInt(m[1], 10),
    end: m[2] === '' ? null : parseInt(m[2], 10) };
}
function parseContentRange(header) {
  var m = /^bytes (\d+)-(\d+)\/(\d+|\*)$/.exec(String(header || '').trim());
  if (!m) return null;
  return { start: parseInt(m[1], 10), end: parseInt(m[2], 10),
    total: m[3] === '*' ? null : parseInt(m[3], 10) };
}

function StreamProxy(options) {
  options = options || {};
  this.secret = options.secret || crypto.randomBytes(24).toString('hex');
  this.server = null;
  this.port = null;
  this.starting = null;
  this.diagnostics = { status: null, contentType: '', code: '', bytes: 0,
    at: null, kind: '', codec: '', requests: 0, segments: 0, playlists: 0, resumes: 0 };
  this.userAgent = options.userAgent || USER_AGENT;
  this.uaId = options.uaId || 'smartone';
  this.headerProfile = options.headerProfile || 'referer';
  this.headerTimeoutMs = options.headerTimeoutMs || HEADER_TIMEOUT_MS;
  /* Retained attempt history (safe fields only): overlay must show
     every proxy attempt result, not just the latest prepare. */
  this.attempts = [];
  this.currentAttempt = null;
  /* Keepalive agents, ONE socket (0.6.50): the proxy must hold a
     single provider connection, sequentially — playlist, segment
     and file-range requests queue on the agent instead of opening
     parallel upstream sockets that trip a max_connections=1 gate
     and kill the movie. Connection:close per segment caused a
     black rebuffer every segment boundary, so reuse the socket. */
  this.httpAgent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  this.httpsAgent = new https.Agent({ keepAlive: true, maxSockets: 1 });
  /* Short segment cache + next-segment prefetch (HLS): player asks
     for segment N+1, it is already here. Cap ~24MB TV memory. */
  this.segmentCache = {};
  this.segmentCacheBytes = 0;
  this.prefetching = {};
  this.prefetchWaiters = {};
  this.imageCache = options.imageCache || new ImageCache(options.store);
}
StreamProxy.prototype.sign = function (target) {
  return crypto.createHmac('sha256', this.secret).update(String(target))
    .digest('hex').slice(0, 32);
};
StreamProxy.prototype.proxyUrlForImage = function (target) {
  return 'http://127.0.0.1:' + this.port + '/img/' + this.sign(target) +
    '?u=' + b64urlEncode(target);
};
StreamProxy.prototype.proxyUrlFor = function (target) {
  return 'http://127.0.0.1:' + this.port + '/p/' + this.sign(target) +
    extOf(target) + '?u=' + b64urlEncode(target);
};
StreamProxy.prototype.verify = function (sig, target) {
  var expected = this.sign(target);
  if (!sig || sig.length !== expected.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
  } catch (e) { return sig === expected; }
};
/* Apply the probe-winning UA/header combo for this provider. */
StreamProxy.prototype.setProfile = function (profile) {
  if (!profile) return;
  if (profile.uaId && streamProbe.USER_AGENTS[profile.uaId]) {
    this.uaId = profile.uaId;
    this.userAgent = streamProbe.USER_AGENTS[profile.uaId];
  }
  if (profile.headerProfile) this.headerProfile = profile.headerProfile;
};
StreamProxy.prototype.note = function (patch) {
  var d = this.diagnostics;
  Object.keys(patch).forEach(function (k) { d[k] = patch[k]; });
  d.at = Date.now();
  if (this.currentAttempt) {
    var a = this.currentAttempt;
    a.status = d.status; a.code = d.code; a.contentType = d.contentType;
    a.kind = d.kind; a.codec = d.codec; a.bytes = d.bytes;
    a.requests = d.requests; a.playlists = d.playlists;
    a.segments = d.segments; a.at = d.at;
    a.ua = this.uaId; a.headers = this.headerProfile;
  }
};
StreamProxy.prototype.getDiagnostics = function () {
  var d = this.diagnostics;
  return {
    returnValue: true, status: d.status, contentType: d.contentType,
    code: d.code, bytes: d.bytes, at: d.at, port: this.port,
    kind: d.kind, codec: d.codec, requests: d.requests,
    segments: d.segments, playlists: d.playlists, resumes: d.resumes||0,
    ua: this.uaId, headers: this.headerProfile,
    attempts: this.attempts.slice(-12).map(function (a) {
      return Object.assign({}, a);
    })
  };
};
StreamProxy.prototype.start = function () {
  var self = this;
  if (this.server && this.port) return Promise.resolve(this.port);
  if (this.starting) return this.starting;
  this.starting = new Promise(function (resolve, reject) {
    var server = http.createServer(function (req, res) { self.handle(req, res); });
    server.on('error', function (err) {
      self.starting = null;
      reject(fail('network', 'TV stream proxy could not start.'));
    });
    /* Localhost only: never reachable from the LAN. */
    server.listen(0, '127.0.0.1', function () {
      self.server = server;
      self.port = server.address().port;
      self.starting = null;
      resolve(self.port);
    });
  });
  return this.starting;
};
StreamProxy.prototype.stop = function () {
  if (this.server) { try { this.server.close(); } catch (e) { /* ignore */ } }
  this.server = null;
  this.port = null;
  this.attempts = [];
  this.currentAttempt = null;
  this.secret = crypto.randomBytes(24).toString('hex');
};
/* App entry point: register a provider stream URL, get a localhost URL. */
StreamProxy.prototype.prepare = function (target, mode, profile) {
  var url = String(target || '').trim();
  this.setProfile(profile);
  /* Fresh counters per prepare, but the attempt RESULT list is
     retained across prepares so the overlay shows the full history
     (a reset used to erase exactly the evidence needed). */
  this.diagnostics = { status: null, contentType: '', code: 'prepared',
    bytes: 0, at: Date.now(),
    kind: mode === 'ts' ? 'proxy-ts'
      : (mode === 'file' || isFileTarget(url)) ? 'proxy-file' : 'proxy-hls',
    codec: '', requests: 0, segments: 0, playlists: 0, resumes: 0 };
  this.currentAttempt = { kind: this.diagnostics.kind, status: null,
    code: 'prepared', contentType: '', codec: '', bytes: 0, requests: 0,
    playlists: 0, segments: 0, at: Date.now(),
    ua: this.uaId, headers: this.headerProfile };
  this.attempts.push(this.currentAttempt);
  if (this.attempts.length > 24) {
    this.attempts = this.attempts.slice(-24);
  }
  if (!/^https?:\/\//i.test(url)) {
    return Promise.reject(fail('invalid_url', 'Stream link is not a valid http(s) URL.'));
  }
  var self = this;
  return this.start().then(function () {
    return {
      returnValue: true, proxyUrl: self.proxyUrlFor(url),
      diagnostics: self.getDiagnostics()
    };
  });
};
/* Logo/poster fallback: same localhost proxy + player headers, but
   must not reset stream diagnostics/attempts. */
StreamProxy.prototype.prepareImage = function (target) {
  var url = String(target || '').trim();
  if (!/^https?:\/\//i.test(url)) {
    return Promise.reject(fail('invalid_url', 'Image link is not a valid http(s) URL.'));
  }
  var self = this;
  return this.start().then(function () {
    var proxyUrl = self.proxyUrlForImage(url);
    if (self.imageCache.has(url)) {
      return { returnValue: true, proxyUrl: proxyUrl, cached: true };
    }
    /* Warm the disk cache now (preload hero/trending/continue), so
       the card paints from TV disk, not the provider CDN. */
    return new Promise(function (resolve) {
      self.fetchImageBuffer(url, function (err, img) {
        resolve({ returnValue: true, proxyUrl: proxyUrl,
          cached: !err && !!img, code: err ? (err.code || 'network') : 'ok' });
      });
    });
  });
};
/* Batch disk-cache lookup (0.6.31): one Luna call returns proxy
   URLs for every already-cached logo, so boot paints from TV disk
   immediately instead of 447 sequential prepareImage calls while
   cards show initials. Missing URLs are not fetched here; the app
   queues those through prepareImage as before. */
StreamProxy.prototype.prepareImages = function (targets) {
  var urls = (targets || []).filter(function (u) {
    return /^https?:\/\//i.test(String(u || ''));
  }).slice(0, 2000);
  var self = this;
  return this.start().then(function () {
    var proxyUrls = {}, cached = {};
    urls.forEach(function (url) {
      if (self.imageCache.has(url)) {
        proxyUrls[url] = self.proxyUrlForImage(url);
        cached[url] = true;
      }
    });
    return { returnValue: true, proxyUrls: proxyUrls, cached: cached,
      total: urls.length, cachedCount: Object.keys(cached).length };
  });
};
StreamProxy.prototype.fetchImageBuffer = function (url, cb) {
  var cached = this.imageCache.get(url);
  if (cached) return cb(null, cached);
  var self = this;
  this.fetchUpstream(url, undefined, MAX_REDIRECTS, function (err, up) {
    if (err || !up) return cb(err || fail('network', 'Image unavailable.'));
    var chunks = [], size = 0;
    var encoding = String(up.res.headers['content-encoding'] || '').toLowerCase();
    var stream = up.res;
    try {
      if (encoding.indexOf('gzip') >= 0) stream = up.res.pipe(zlib.createGunzip());
      else if (encoding.indexOf('deflate') >= 0) stream = up.res.pipe(zlib.createInflate());
      else if (encoding.indexOf('br') >= 0 && zlib.createBrotliDecompress) {
        stream = up.res.pipe(zlib.createBrotliDecompress());
      }
    } catch (e) { stream = up.res; }
    stream.on('data', function (c) {
      chunks.push(c); size += c.length;
      if (size > 2 * 1024 * 1024) { try { up.res.destroy(); } catch (e) {} }
    });
    stream.on('end', function () {
      var body = Buffer.concat(chunks);
      var ct = String(up.res.headers['content-type'] || '');
      if (!self.imageCache.put(url, body, ct)) {
        return cb(fail('not_image', 'Artwork was not a usable image.'));
      }
      cb(null, self.imageCache.get(url) ||
        { body: body, contentType: ct || 'image/png', cached: false });
    });
    stream.on('error', function () { cb(fail('network', 'Image unavailable.')); });
  });
};
StreamProxy.prototype.rewritePlaylist = function (text, baseUrl) {
  var self = this;
  return String(text).split(/\r?\n/).map(function (line) {
    var trimmed = line.trim();
    if (!trimmed) return line;
    if (trimmed.charAt(0) === '#') {
      /* EXT-X-KEY / EXT-X-MAP / EXT-X-MEDIA URI="..." attributes. */
      return line.replace(/URI=(?:"([^"]+)"|'([^']+)')/g,
        function (all, dq, sq) {
          return 'URI="' +
            self.proxyUrlFor(resolveUrl(baseUrl, dq || sq)) + '"';
        });
    }
    return self.proxyUrlFor(resolveUrl(baseUrl, trimmed));
  }).join('\n');
};
StreamProxy.prototype.prefetchSegments = function (text, baseUrl) {
  var self = this, uris = [];
  String(text).split(/\r?\n/).forEach(function (line) {
    var t = line.trim();
    if (t && t.charAt(0) !== '#') uris.push(resolveUrl(baseUrl, t));
  });
  uris.slice(-3).forEach(function (uri) {
    if (self.segmentCache[uri] || self.prefetching[uri]) return;
    self.prefetching[uri] = 1;
    self.fetchUpstream(uri, undefined, MAX_REDIRECTS, function (err, up) {
      if (err || !up) { self.finishPrefetch(uri); return; }
      var chunks = [], size = 0;
      up.res.on('data', function (c) {
        chunks.push(c); size += c.length;
        if (size > 12 * 1024 * 1024) { try { up.res.destroy(); } catch (e) {} }
      });
      up.res.on('end', function () {
        if (size > 12 * 1024 * 1024) { self.finishPrefetch(uri); return; }
        var body = Buffer.concat(chunks);
        if (body.indexOf('#EXTM3U') === 0) { self.finishPrefetch(uri); return; }
        self.segmentCache[uri] = {
          body: body,
          contentType: String(up.res.headers['content-type'] || 'video/mp2t'),
          at: Date.now()
        };
        self.segmentCacheBytes += size;
        /* Evict oldest over cap. */
        Object.keys(self.segmentCache)
          .sort(function (a, b) {
            return self.segmentCache[a].at - self.segmentCache[b].at;
          })
          .forEach(function (k) {
            if (self.segmentCacheBytes <= 48 * 1024 * 1024) return;
            self.segmentCacheBytes -= self.segmentCache[k].body.length;
            delete self.segmentCache[k];
          });
        self.finishPrefetch(uri);
      });
      up.res.on('error', function () { self.finishPrefetch(uri); });
    });
  });
};
StreamProxy.prototype.finishPrefetch = function (uri) {
  delete this.prefetching[uri];
  var waiters = this.prefetchWaiters[uri] || [];
  delete this.prefetchWaiters[uri];
  var cached = this.segmentCache[uri] || null;
  waiters.forEach(function (w) { try { w(cached); } catch (e) {} });
};
StreamProxy.prototype.handle = function (req, res) {
  var self = this;
  /* Starfish/hls.js may preflight or HEAD the localhost URL first. */
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
      'Access-Control-Allow-Headers': 'Range, Content-Type',
      'Access-Control-Expose-Headers':
        'Content-Length, Content-Range, X-Kanalisto-Error'
    });
    return res.end();
  }
  var m = /^\/(p|img)\/([a-f0-9]+)(?:\.[a-z0-9]+)?\?u=([^&]+)/i.exec(req.url || '');
  var target = '';
  try { target = m ? b64urlDecode(decodeURIComponent(m[3])) : ''; } catch (e) { target = ''; }
  if (!m || !/^https?:\/\//i.test(target) || !this.verify(m[2], target)) {
    this.note({ status: 403, contentType: '', code: 'proxy_forbidden' });
    res.writeHead(403, { 'Content-Type': 'text/plain' });
    return res.end('forbidden');
  }
  if (m[1] === 'img') return this.serveImage(req, res, target);
  var isTsTarget = /\.ts(\?|$)/i.test(target);
  this.note({ kind: isTsTarget ? 'proxy-ts'
      : /\.(png|jpe?g|gif|webp|svg)(\?|$)/i.test(target) ? 'proxy-image'
      : isFileTarget(target) ? 'proxy-file' : 'proxy-hls',
    requests: (this.diagnostics.requests || 0) + 1 });
  /* Never forward Range for playlists: a 206 partial playlist is
     unplayable. Range only helps VOD/TS segment seeking. */
  var range = /\.m3u8(\?|$)/i.test(target) ? undefined : req.headers.range;
  if (!range && this.segmentCache[target]) {
    var cached = this.segmentCache[target];
    this.note({ status: 200, code: 'ok', kind: 'proxy-ts',
      contentType: cached.contentType,
      requests: this.diagnostics.requests });
    res.writeHead(200, {
      'Content-Type': cached.contentType,
      'Content-Length': cached.body.length,
      'Cache-Control': 'no-cache',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Expose-Headers':
        'Content-Length, Content-Range, X-Kanalisto-Error'
    });
    this.diagnostics.bytes += cached.body.length;
    this.diagnostics.segments += 1;
    return res.end(req.method === 'HEAD' ? undefined : cached.body);
  }
  if (!range && this.prefetching[target]) {
    /* Coalesce: a duplicate fetch competes for the provider's
       connection limit and stalls both. Wait for the prefetch. */
    var waiter = function (cached) {
      if (cached) {
        res.writeHead(200, { 'Content-Type': cached.contentType,
          'Content-Length': cached.body.length,
          'Cache-Control': 'no-cache',
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Expose-Headers':
            'Content-Length, Content-Range, X-Kanalisto-Error' });
        self.diagnostics.bytes += cached.body.length;
        self.diagnostics.segments += 1;
        return res.end(req.method === 'HEAD' ? undefined : cached.body);
      }
      self.handle(req, res); /* prefetch failed: normal fetch */
    };
    (this.prefetchWaiters[target] = this.prefetchWaiters[target] || [])
      .push(waiter);
    setTimeout(function () {
      var arr = self.prefetchWaiters[target] || [];
      var i = arr.indexOf(waiter);
      if (i >= 0) { arr.splice(i, 1); waiter(self.segmentCache[target] || null); }
    }, 10000);
    return;
  }
  this.fetchUpstream(target, range, MAX_REDIRECTS, function (err, up) {
    if (err) {
      self.note({ status: err.status || 502, contentType: '', code: err.code || 'network' });
      if (!res.headersSent) {
        res.writeHead(502, {
          'Content-Type': 'text/plain',
          'X-Kanalisto-Error': err.code || 'network',
          'Access-Control-Allow-Origin': '*'
        });
      }
      return res.end('stream unavailable');
    }
    self.serve(req, res, target, up, range);
  }, (req.method === 'HEAD' && isFileTarget(target)) ? 'HEAD' : undefined);
};
StreamProxy.prototype.serveImage = function (req, res, target) {
  var self = this;
  this.fetchImageBuffer(target, function (err, img) {
    if (err || !img) {
      res.writeHead(502, { 'Content-Type': 'text/plain',
        'Access-Control-Allow-Origin': '*' });
      return res.end('image unavailable');
    }
    res.writeHead(200, {
      'Content-Type': img.contentType,
      'Content-Length': img.body.length,
      'Cache-Control': 'public, max-age=604800, immutable',
      'Access-Control-Allow-Origin': '*'
    });
    return res.end(req.method === 'HEAD' ? undefined : img.body);
  });
};
StreamProxy.prototype.fetchUpstream = function (url, range, redirectsLeft, cb, method) {
  var self = this, called = false, originalCb = cb;
  cb = function (err, up) {
    if (called) return; called = true; originalCb(err, up);
  };
  var parsed;
  try { parsed = new URL(url); } catch (e) {
    return cb(fail('invalid_url', 'Stream link is not valid.'));
  }
  var transport = parsed.protocol === 'https:' ? https : http;
  var headers = streamProbe.headersFor(this.uaId, this.headerProfile, url);
  headers['User-Agent'] = this.userAgent;
  if (range) headers.Range = range;
  /* A gzipped movie breaks Range/Content-Length accounting and
     Starfish seeking: files always transfer identity-encoded. */
  if (range || isFileTarget(url)) headers['Accept-Encoding'] = 'identity';
  var req = transport.request({
    protocol: parsed.protocol,
    hostname: parsed.hostname,
    port: parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
    path: parsed.pathname + parsed.search,
    method: method || 'GET',
    auth: parsed.username
      ? decodeURIComponent(parsed.username) + ':' + decodeURIComponent(parsed.password || '')
      : undefined,
    headers: headers,
    agent: parsed.protocol === 'https:' ? this.httpsAgent : this.httpAgent
  }, function (res) {
    var status = res.statusCode || 0;
    if (status >= 300 && status < 400 && res.headers.location) {
      res.resume();
      if (redirectsLeft <= 0) {
        return cb(fail('redirect_blocked', 'Provider redirected too many times.'));
      }
      return self.fetchUpstream(
        resolveUrl(url, res.headers.location), range, redirectsLeft - 1, cb,
        method);
    }
    if (status < 200 || status >= 300) {
      res.resume();
      var e = fail('http_status_' + status, 'Provider returned HTTP ' + status + ' for the stream.');
      e.status = status;
      return cb(e);
    }
    cb(null, { res: res, finalUrl: url, status: status });
  });
  /* Socket inactivity timeout: 20s is right for playlists/segments,
     but a throttled movie file legitimately pauses between chunks;
     killing it at 20s was a reconnect loop. Files/Range get 120s
     of inactivity (resets on every chunk). */
  /* 25s (0.6.52): a stalled movie socket is destroyed and the
     file proxy Range-resumes it, instead of sitting dead for
     120s while the player watchdog tears the candidate down. */
  var inactivityMs = (range || isFileTarget(url))
    ? Math.max(this.headerTimeoutMs, 25000) : this.headerTimeoutMs;
  req.setTimeout(inactivityMs, function () {
    req.destroy();
    cb(fail('timeout', 'Provider stream timed out.'));
  });
  req.on('error', function (err) {
    var code = err && err.code ? String(err.code) : '';
    if (/CERT|SSL|TLS|EPROTO/.test(code)) cb(fail('tls', 'Secure connection to the provider failed.'));
    else if (/ENOTFOUND|EAI_AGAIN/.test(code)) cb(fail('dns', 'Provider address could not be resolved.'));
    else cb(fail('network', 'TV could not reach the provider stream.'));
  });
  req.end();
};
StreamProxy.prototype.serve = function (req, res, target, up, range) {
  var self = this;
  var upstream = up.res;
  var contentType = String(upstream.headers['content-type'] || '');
  /* Sniff the first bytes even when the provider mislabels HLS as
     video/mp2t/octet-stream (common Xtream .ts behaviour): if the
     body is #EXTM3U it must be rewritten, not piped as raw TS.
     Range/206 responses (VOD seeking) stream untouched. */
  var maybePlaylist = up.status !== 206;
  var file = isFileTarget(target) || isFileTarget(up.finalUrl);
  this.note({ status: up.status,
    contentType: file ? fileContentType(up.finalUrl, contentType) : contentType,
    code: 'ok',
    kind: file ? 'proxy-file'
      : /\.ts(\?|$)/i.test(up.finalUrl) ? 'proxy-ts' : 'proxy-hls' });
  /* VOD/series files: pipe untouched with Range passthrough (206 +
     Content-Range/Length, Accept-Ranges) — never sniff-buffer a
     movie, Starfish seeks with Range requests. */
  if (file) {
    return this.serveFile(req, res, target, up, range,
      fileContentType(up.finalUrl, contentType));
  }
  if (!maybePlaylist) return this.pipeSegment(req, res, upstream, contentType, up.status);
  /* Buffer small bodies to detect/rewrite HLS; large ones stream. */
  var chunks = [], size = 0, decided = false;
  var encoding = String(upstream.headers['content-encoding'] || '').toLowerCase();
  var stream = upstream;
  try {
    if (encoding.indexOf('gzip') >= 0) stream = upstream.pipe(zlib.createGunzip());
    else if (encoding.indexOf('deflate') >= 0) stream = upstream.pipe(zlib.createInflate());
    else if (encoding.indexOf('br') >= 0 && zlib.createBrotliDecompress) {
      stream = upstream.pipe(zlib.createBrotliDecompress());
    }
  } catch (e) { stream = upstream; }
  stream.on('data', function (chunk) {
    if (decided) { res.write(chunk); self.diagnostics.bytes += chunk.length; return; }
    chunks.push(chunk);
    size += chunk.length;
    var head = Buffer.concat(chunks).toString('utf8', 0, Math.min(size, 64));
    if (head.indexOf('#EXTM3U') !== 0 && size > 64) {
      decided = true;
      self.diagnostics.segments += 1;
      self.sendHeaders(res, contentType || 'video/mp2t', up.status, upstream.headers);
      chunks.forEach(function (c) { res.write(c); });
      chunks = [];
    } else if (size > MAX_PLAYLIST_BYTES) {
      decided = true;
      self.note({ code: 'too_large' });
      self.sendHeaders(res, contentType, up.status, upstream.headers);
      chunks.forEach(function (c) { res.write(c); });
      chunks = [];
    }
  });
  stream.on('end', function () {
    if (decided) return res.end();
    var text = Buffer.concat(chunks).toString('utf8');
    if (text.indexOf('#EXTM3U') === 0 || isPlaylist(contentType, up.finalUrl, text)) {
      var rewritten = self.rewritePlaylist(text, up.finalUrl);
      /* No segment prefetch (0.6.21): it competed with the player
         for the provider connection limit and stalled both. The
         native pipeline buffers ahead itself. */
      var codecMatch = /CODECS="([^"]+)"/i.exec(text);
      self.diagnostics.playlists += 1;
      self.note({ status: up.status, contentType: 'application/vnd.apple.mpegurl',
        code: 'ok', codec: codecMatch ? codecMatch[1] : self.diagnostics.codec });
      res.writeHead(200, {
        'Content-Type': 'application/vnd.apple.mpegurl',
        'Content-Length': Buffer.byteLength(rewritten),
        'Cache-Control': 'no-cache',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Expose-Headers':
          'Content-Length, Content-Range, X-Kanalisto-Error'
      });
      return res.end(req.method === 'HEAD' ? undefined : rewritten);
    }
    self.sendHeaders(res, contentType || 'video/mp2t', up.status, upstream.headers);
    res.end(Buffer.concat(chunks));
  });
  stream.on('error', function () {
    self.note({ code: 'network' });
    if (!res.headersSent) res.writeHead(502, { 'X-Kanalisto-Error': 'network' });
    res.end();
  });
  res.on('close', function () { if (!res.writableEnded) { try { upstream.destroy(); } catch (e) { /* ignore */ } } });
};
StreamProxy.prototype.sendHeaders = function (res, contentType, status, upstreamHeaders) {
  var headers = {
    'Content-Type': contentType || 'application/octet-stream',
    'Cache-Control': 'no-cache',
    'Access-Control-Allow-Origin': '*'
  };
  if (status === 206 && upstreamHeaders['content-range']) headers['Content-Range'] = upstreamHeaders['content-range'];
  headers['Accept-Ranges'] = upstreamHeaders['accept-ranges'] || 'bytes';
  if (upstreamHeaders['content-length']) {
    headers['Content-Length'] = upstreamHeaders['content-length'];
  }
  headers['Access-Control-Expose-Headers'] =
    'Content-Length, Content-Range, X-Kanalisto-Error';
  res.writeHead(status === 206 ? 206 : 200, headers);
};
/* Movie/series file proxy (0.6.52, quality): buffered read-ahead
   decouples provider bursts from Starfish pauses, a provider drop
   mid-movie is healed here with a Range resume on the SAME
   response (player never sees the stop), and an upstream that
   ignores Range gets a synthesized 206 slice instead of a 200
   full body that breaks seeking/resume. */
var FILE_BUFFER_HIGH = 24 * 1024 * 1024;
var FILE_BUFFER_LOW = 4 * 1024 * 1024;
var FILE_MAX_RESUMES = 8;
StreamProxy.prototype.serveFile = function (req, res, target, up, range,
    contentType) {
  var self = this;
  this.diagnostics.segments += 1;
  var clientRange = parseRange(range);
  var total = null, clientStart = 0, clientEnd = null;
  var cr = parseContentRange(up.res.headers['content-range']);
  if (cr && cr.total) total = cr.total;
  else if (up.status === 200 && up.res.headers['content-length']) {
    total = parseInt(up.res.headers['content-length'], 10);
  }
  if (clientRange) {
    if (clientRange.suffix != null) {
      clientStart = total ? Math.max(0, total - clientRange.suffix) : 0;
      clientEnd = total ? total - 1 : null;
    } else {
      clientStart = clientRange.start;
      clientEnd = clientRange.end;
    }
    if (total && (clientEnd == null || clientEnd >= total)) {
      clientEnd = total - 1;
    }
  } else if (total) clientEnd = total - 1;
  var status = (clientRange && total) ? 206 : up.status;
  var headers = {
    'Content-Type': contentType || 'application/octet-stream',
    'Cache-Control': 'no-cache',
    'Access-Control-Allow-Origin': '*',
    'Accept-Ranges': 'bytes',
    'Access-Control-Expose-Headers':
      'Content-Length, Content-Range, X-Kanalisto-Error'
  };
  if (status === 206 && total) {
    headers['Content-Range'] = 'bytes ' + clientStart + '-' +
      clientEnd + '/' + total;
    headers['Content-Length'] = clientEnd - clientStart + 1;
  } else if (total) {
    headers['Content-Length'] = total - clientStart;
  } else if (up.res.headers['content-length']) {
    headers['Content-Length'] = up.res.headers['content-length'];
  }
  res.writeHead(status, headers);
  if (req.method === 'HEAD') {
    try { up.res.destroy(); } catch (e) { /* ignore */ }
    return res.end();
  }
  var pos = clientStart; /* absolute file offset delivered next */
  var queue = [], queued = 0, upstream = null, upstreamEnded = false;
  var finished = false, resumes = 0, waitingDrain = false;
  function expectedEnd() { return clientEnd; }
  function pump() {
    if (finished || waitingDrain) return;
    while (queue.length) {
      var chunk = queue.shift();
      queued -= chunk.length;
      self.diagnostics.bytes += chunk.length;
      if (!res.write(chunk)) {
        waitingDrain = true;
        res.once('drain', function () { waitingDrain = false; pump(); });
        break;
      }
    }
    if (upstream && queued < FILE_BUFFER_LOW && !upstreamEnded) {
      try { upstream.resume(); } catch (e) { /* ignore */ }
    }
    if (!queue.length && upstreamEnded) finishOrResume();
  }
  function finishOrResume() {
    if (finished) return;
    var end = expectedEnd();
    if (end == null || pos > end) {
      finished = true;
      try { res.end(); } catch (e) { /* ignore */ }
      return;
    }
    /* Provider dropped/ended early: Range-resume seamlessly. */
    if (resumes >= FILE_MAX_RESUMES) {
      finished = true;
      self.note({ code: 'network' });
      try { res.destroy(); } catch (e) { /* ignore */ }
      return;
    }
    resumes += 1;
    self.diagnostics.resumes = (self.diagnostics.resumes || 0) + 1;
    self.note({ code: 'resumed' });
    var resumeRange = 'bytes=' + pos + '-' +
      (clientRange && clientRange.end != null ? clientEnd : '');
    setTimeout(function () {
      if (finished) return;
      self.fetchUpstream(target, resumeRange, MAX_REDIRECTS,
        function (err, next) {
          if (finished) return;
          if (err || !next) { upstreamEnded = true; finishOrResume(); return; }
          attach(next);
        });
    }, Math.min(400 * resumes, 2000));
  }
  function attach(next) {
    upstream = next.res;
    upstreamEnded = false;
    var ncr = parseContentRange(upstream.headers['content-range']);
    var upstreamStart = (next.status === 206 && ncr) ? ncr.start : 0;
    if (!total && ncr && ncr.total) total = ncr.total;
    var skip = Math.max(0, pos - upstreamStart);
    var ended = false;
    function onEnd() {
      if (ended || finished) return;
      ended = true;
      upstreamEnded = true;
      pump();
    }
    upstream.on('data', function (chunk) {
      if (finished) return;
      if (skip > 0) {
        if (chunk.length <= skip) { skip -= chunk.length; return; }
        chunk = chunk.slice(skip);
        skip = 0;
      }
      var end = expectedEnd();
      if (end != null && pos + chunk.length > end + 1) {
        chunk = chunk.slice(0, end + 1 - pos);
      }
      if (!chunk.length) return;
      pos += chunk.length;
      queue.push(chunk);
      queued += chunk.length;
      if (queued > FILE_BUFFER_HIGH) {
        try { upstream.pause(); } catch (e) { /* ignore */ }
      }
      pump();
    });
    upstream.on('end', onEnd);
    upstream.on('aborted', onEnd);
    upstream.on('error', onEnd);
  }
  res.on('close', function () {
    if (!res.writableEnded) {
      finished = true;
      if (upstream) { try { upstream.destroy(); } catch (e) { /* ignore */ } }
    }
  });
  attach(up);
};

StreamProxy.prototype.pipeSegment = function (req, res, upstream, contentType, status) {
  var self = this;
  this.diagnostics.segments += 1;
  this.sendHeaders(res, contentType, status, upstream.headers);
  if (req.method === 'HEAD') {
    try { upstream.destroy(); } catch (e) { /* ignore */ }
    return res.end();
  }
  upstream.on('data', function (chunk) { self.diagnostics.bytes += chunk.length; });
  upstream.on('error', function () {
    self.note({ code: 'network' });
    /* Destroy, not end: a clean EOF mid-movie reads as 'ended' and
       loops reconnects; an abort lets the player Range-resume. */
    try { res.destroy(); } catch (e) { /* ignore */ }
  });
  upstream.on('aborted', function () {
    self.note({ code: 'network' });
    try { res.destroy(); } catch (e) { /* ignore */ }
  });
  res.on('close', function () { if (!res.writableEnded) { try { upstream.destroy(); } catch (e) { /* ignore */ } } });
  upstream.pipe(res);
};

module.exports = {
  StreamProxy: StreamProxy,
  USER_AGENT: USER_AGENT,
  b64urlEncode: b64urlEncode,
  b64urlDecode: b64urlDecode,
  resolveUrl: resolveUrl,
  isPlaylist: isPlaylist,
  isFileTarget: isFileTarget,
  parseRange: parseRange,
  parseContentRange: parseContentRange,
  fileContentType: fileContentType
};
