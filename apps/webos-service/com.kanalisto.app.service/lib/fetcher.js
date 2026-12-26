'use strict';
/* Native playlist download on the TV (single responsibility).
   Runs in the Node JS service, so browser CORS does not apply — this is
   the whole point of the TV-side service. http/https, redirects,
   gzip/deflate/brotli, size/time caps, byte progress, safe error codes.
   Error messages never contain the URL/host/credentials. */
var http = require('http');
var https = require('https');
var zlib = require('zlib');

var MAX_BYTES = 64 * 1024 * 1024;
var TIMEOUT_MS = 120000;
var USER_AGENT = 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36';

function fail(code, message) {
  var e = new Error(message);
  e.code = code;
  return e;
}

function parseUrl(raw) {
  var m = /^(https?):\/\/([^/?#]+)([^?#]*)(\?[^#]*)?/i.exec(String(raw || '').trim());
  if (!m) return null;
  var authority = m[2];
  var at = authority.lastIndexOf('@');
  var auth = null;
  if (at >= 0) {
    auth = authority.slice(0, at);
    authority = authority.slice(at + 1);
    try { auth = decodeURIComponent(auth); } catch (e) { /* raw */ }
  }
  var host = authority, port = null;
  var ipv6 = /^\[(.+)\](?::(\d+))?$/.exec(authority);
  if (ipv6) { host = ipv6[1]; port = ipv6[2] ? Number(ipv6[2]) : null; }
  else {
    var colon = authority.lastIndexOf(':');
    if (colon > 0 && /^\d+$/.test(authority.slice(colon + 1))) {
      host = authority.slice(0, colon);
      port = Number(authority.slice(colon + 1));
    }
  }
  return {
    protocol: m[1].toLowerCase() + ':',
    hostname: host,
    port: port,
    path: (m[3] || '/') + (m[4] || ''),
    auth: auth,
    href: String(raw).trim()
  };
}

function fetchOnce(url, opts, redirectsLeft, onProgress) {
  return new Promise(function (resolve, reject) {
    var u = parseUrl(url);
    if (!u) return reject(fail('invalid_url', 'Playlist link is not a valid http(s) URL.'));
    var transport = u.protocol === 'https:' ? https : http;
    var req = transport.request({
      protocol: u.protocol,
      hostname: u.hostname,
      port: u.port || (u.protocol === 'https:' ? 443 : 80),
      path: u.path,
      method: 'GET',
      auth: u.auth || undefined,
      headers: Object.assign({
        'User-Agent': USER_AGENT,
        Accept: opts.accept || 'application/x-mpegurl, audio/x-mpegurl, text/plain, */*',
        'Accept-Encoding': 'gzip, deflate, br',
        'Accept-Language': 'en',
        Connection: 'close'
      }, opts.headers || {})
    }, function (res) {
      var status = res.statusCode || 0;
      if (status >= 300 && status < 400 && res.headers.location) {
        res.resume();
        if (redirectsLeft <= 0) {
          return reject(fail('redirect_blocked', 'Provider redirected too many times.'));
        }
        var next = res.headers.location;
        if (!/^https?:\/\//i.test(next)) {
          next = u.protocol + '//' + u.hostname +
            (u.port ? ':' + u.port : '') +
            (next.charAt(0) === '/' ? next : '/' + next);
        }
        return resolve(fetchOnce(next, opts, redirectsLeft - 1, onProgress));
      }
      if (status < 200 || status >= 300) {
        res.resume();
        return reject(fail('http_status_' + status,
          'Provider returned HTTP ' + status + ' for the playlist.'));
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
      var chunks = [], size = 0, done = false;
      stream.on('data', function (chunk) {
        size += chunk.length;
        if (size > opts.maxBytes) {
          if (!done) {
            done = true;
            req.destroy();
            reject(fail('too_large', 'Playlist is larger than 64 MB.'));
          }
          return;
        }
        chunks.push(chunk);
        if (onProgress) onProgress(size);
      });
      stream.on('end', function () {
        if (!done) { done = true; resolve(Buffer.concat(chunks).toString('utf8')); }
      });
      stream.on('error', function () {
        if (!done) { done = true; reject(fail('network', 'Playlist download broke mid-transfer.')); }
      });
    });
    req.setTimeout(opts.timeoutMs, function () {
      req.destroy();
      reject(fail('timeout', 'Playlist download timed out on the TV.'));
    });
    req.on('error', function (err) {
      var code = err && err.code ? String(err.code) : '';
      if (/CERT|SSL|TLS|EPROTO/.test(code)) {
        reject(fail('tls', 'Secure connection to the provider failed.'));
      } else if (/ENOTFOUND|EAI_AGAIN/.test(code)) {
        reject(fail('dns', 'Provider address could not be resolved.'));
      } else {
        reject(fail('network', 'TV could not reach the provider.'));
      }
    });
    req.end();
  });
}

/* Xtream get.php variants + scheme flip, like players do. Each variant
   keeps the original credentials (they never leave the TV). */
function variants(rawUrl) {
  var url = String(rawUrl || '').trim();
  var out = [url];
  if (/\/get\.php(\?|$)/i.test(url)) {
    var base = url.replace(/([?&])type=[^&]*/i, '$1').replace(/([?&])output=[^&]*/i, '$1')
      .replace(/[?&]+$/, '');
    out.push(base + (base.indexOf('?') >= 0 ? '&' : '?') + 'type=m3u_plus&output=ts');
  }
  if (/^https:\/\//i.test(url)) out.push('http://' + url.slice(8));
  else if (/^http:\/\//i.test(url)) out.push('https://' + url.slice(7));
  return out.filter(function (v, i) { return out.indexOf(v) === i; });
}

function fetchPlaylistText(rawUrl, options) {
  options = options || {};
  var opts = {
    maxBytes: options.maxBytes || MAX_BYTES,
    timeoutMs: options.timeoutMs || TIMEOUT_MS,
    accept: options.accept || null
  };
  var onProgress = options.onProgress || null;
  var list = variants(rawUrl);
  var attempt = function (i, firstMeaningful) {
    return fetchOnce(list[i], opts, 5, onProgress).then(function (text) {
      if (text.indexOf('#EXTINF') === -1) {
        throw fail('bad_content', 'Provider did not return an M3U playlist (check the link).');
      }
      return text;
    }).catch(function (err) {
      var meaningful = err && (/^http_status_/.test(err.code || '') ||
        err.code === 'bad_content');
      var retryable = meaningful || (err &&
        (err.code === 'tls' || err.code === 'network'));
      if (retryable && i + 1 < list.length) {
        return attempt(i + 1, firstMeaningful || (meaningful ? err : null));
      }
      /* A scheme-flip TLS failure must not mask the provider's real
         HTTP answer from the original URL. */
      throw firstMeaningful || err;
    });
  };
  return attempt(0, null);
}

/* Generic native text fetch (Xtream player_api.php JSON etc.):
   one URL, scheme-flip retry on tls/network/http errors, safe codes. */
function fetchText(rawUrl, options) {
  options = options || {};
  var opts = {
    maxBytes: options.maxBytes || MAX_BYTES,
    timeoutMs: options.timeoutMs || TIMEOUT_MS,
    accept: options.accept || null,
    headers: options.headers || null
  };
  var url = String(rawUrl || '').trim();
  var flipped = /^https:\/\//i.test(url) ? 'http://' + url.slice(8)
    : (/^http:\/\//i.test(url) ? 'https://' + url.slice(7) : null);
  return fetchOnce(url, opts, 5, options.onProgress || null).catch(function (err) {
    var retryable = err && (err.code === 'tls' || err.code === 'network' ||
      /^http_status_/.test(err.code || ''));
    if (retryable && flipped && flipped !== url) {
      return fetchOnce(flipped, opts, 5, options.onProgress || null)
        .catch(function () { throw err; });
    }
    throw err;
  });
}

/* Byte-range fetch (embedded subtitle demux): identity encoding,
   player-like headers, redirects. A 200 answer to a ranged request
   is only usable from offset 0 (capped read); deeper ranges need a
   real 206 or the bytes would be the wrong part of the file. */
function fetchRangeOnce(url, start, end, opts, redirectsLeft) {
  return new Promise(function (resolve, reject) {
    var u = parseUrl(url);
    if (!u) return reject(fail('invalid_url', 'Stream link is not a valid http(s) URL.'));
    var transport = u.protocol === 'https:' ? https : http;
    var headers = {
      'User-Agent': opts.userAgent || USER_AGENT,
      Accept: '*/*',
      'Accept-Encoding': 'identity',
      Connection: 'close',
      Range: 'bytes=' + start + '-' + end
    };
    if (opts.referer) headers.Referer = opts.referer;
    var req = transport.request({
      protocol: u.protocol, hostname: u.hostname,
      port: u.port || (u.protocol === 'https:' ? 443 : 80),
      path: u.path, method: 'GET', auth: u.auth || undefined,
      headers: headers
    }, function (res) {
      var status = res.statusCode || 0;
      if (status >= 300 && status < 400 && res.headers.location) {
        res.resume();
        if (redirectsLeft <= 0)
          return reject(fail('redirect_blocked', 'Provider redirected too many times.'));
        var next = res.headers.location;
        if (!/^https?:\/\//i.test(next)) {
          next = u.protocol + '//' + u.hostname +
            (u.port ? ':' + u.port : '') +
            (next.charAt(0) === '/' ? next : '/' + next);
        }
        return resolve(fetchRangeOnce(next, start, end, opts,
          redirectsLeft - 1));
      }
      if (status !== 200 && status !== 206) {
        res.resume();
        return reject(fail('http_status_' + status,
          'Provider returned HTTP ' + status + ' for the stream.'));
      }
      if (status === 200 && start > 0) {
        res.resume();
        return reject(fail('range_unsupported',
          'Provider does not support range requests.'));
      }
      var total = null;
      var range = /\/(\d+)\s*$/.exec(
        String(res.headers['content-range'] || ''));
      if (range) total = Number(range[1]);
      else if (res.headers['content-length'])
        total = start + Number(res.headers['content-length']);
      var want = end - start + 1, chunks = [], size = 0, done = false;
      res.on('data', function (chunk) {
        if (done) return;
        chunks.push(chunk);
        size += chunk.length;
        if (size >= want) {
          done = true;
          req.destroy();
          resolve({ buffer: Buffer.concat(chunks).slice(0, want),
            total: total });
        }
      });
      res.on('end', function () {
        if (!done) {
          done = true;
          resolve({ buffer: Buffer.concat(chunks), total: total });
        }
      });
      res.on('error', function () {
        if (!done) {
          done = true;
          reject(fail('network', 'Stream download broke mid-transfer.'));
        }
      });
    });
    req.setTimeout(opts.timeoutMs || 20000, function () {
      req.destroy();
      reject(fail('timeout', 'Stream range request timed out on the TV.'));
    });
    req.on('error', function (err) {
      var code = err && err.code ? String(err.code) : '';
      if (/CERT|SSL|TLS|EPROTO/.test(code))
        reject(fail('tls', 'Secure connection to the provider failed.'));
      else if (/ENOTFOUND|EAI_AGAIN/.test(code))
        reject(fail('dns', 'Provider address could not be resolved.'));
      else reject(fail('network', 'TV could not reach the provider.'));
    });
    req.end();
  });
}
function fetchRange(url, start, end, options) {
  return fetchRangeOnce(url, start, end, options || {}, 5);
}

module.exports = {
  fetchText: fetchText,
  fetchRange: fetchRange,
  fetchPlaylistText: fetchPlaylistText,
  variants: variants,
  parseUrl: parseUrl,
  MAX_BYTES: MAX_BYTES
};
