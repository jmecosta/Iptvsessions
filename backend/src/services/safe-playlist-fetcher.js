'use strict';
// Single responsibility: SSRF-hardened transient fetch of a user-supplied
// playlist URL. The URL (which may embed provider credentials) exists only
// in memory for the duration of fetch(); it is never stored or logged, and
// every error is generic so no host/credential can leak through messages.
//
// Hardening: http/https only; localhost/.local/.internal names blocked;
// every DNS answer must be a public IP (private/loopback/link-local/
// CGNAT/documentation/multicast/reserved blocked, IPv4+IPv6 incl.
// v4-mapped); the connection is pinned to a validated address with the
// original hostname as Host/SNI (DNS-rebinding safe); redirects are
// limited and each hop is revalidated from scratch; total time and body
// size are capped; gzip/deflate/brotli are decompressed under the same
// cap. Failures carry a safe diagnostic `code` (dns, tls,
// http_status_403, timeout, too_large, bad_content, redirect_blocked, …)
// that contains no URL/host/credential, so the phone can show why a
// provider fetch failed. On retryable failures we try Xtream
// type=m3u_plus&output=ts params and the opposite http/https scheme.
// Dependencies (DNS lookup, transport) are injected for tests.
const dns = require('node:dns');
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const zlib = require('node:zlib');

const MAX_BYTES = 64 * 1024 * 1024;
const TIMEOUT_MS = 60 * 1000;
const MAX_REDIRECTS = 3;

// Providers often gate get.php on a browser/player-like client; a bare
// Node UA gets 403s. Send ordinary browser headers (no credentials in
// headers — they stay in the URL the user supplied, transiently).
const BROWSER_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 '
    + '(KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
  Accept: 'application/x-mpegurl, audio/x-mpegurl, application/vnd.apple.mpegurl, '
    + 'text/plain, application/octet-stream, text/html;q=0.8, */*;q=0.5',
  'Accept-Language': 'en-US,en;q=0.9',
  'Accept-Encoding': 'gzip, deflate, br',
  'Cache-Control': 'no-cache',
  Connection: 'close',
};

const SAFE_CODE = /^(dns|tls|timeout|too_large|bad_content|redirect_blocked|blocked|invalid_url|network|http_status_\d{3})$/;
function isSafeDiagnosticCode(code) {
  return typeof code === 'string' && SAFE_CODE.test(code);
}

function fail(status = 502, code = 'network') {
  return Object.assign(
    new Error('Could not download the playlist from that link. Check the link, or upload/paste the .m3u file instead.'),
    { status, code: isSafeDiagnosticCode(code) ? code : 'network' });
}
function blocked(code = 'blocked') {
  return Object.assign(
    new Error('That playlist link points to a non-public address and cannot be fetched. Upload/paste the .m3u file instead.'),
    { status: 400, code });
}

// Map a raw transport/DNS error to a safe diagnostic code. Only the
// error's symbolic code/message class is read; nothing is echoed back.
function classifyError(err) {
  if (err && isSafeDiagnosticCode(err.code)) return err;
  const raw = String((err && (err.code || err.message)) || '');
  if (/ENOTFOUND|EAI_AGAIN|ENODATA|getaddrinfo/i.test(raw)) return fail(502, 'dns');
  if (/CERT|TLS|SSL|EPROTO|UNABLE_TO_VERIFY|DEPTH_ZERO|SELF_SIGNED|ERR_TLS/i.test(raw)) {
    return fail(502, 'tls');
  }
  if (/ETIMEDOUT|ESOCKETTIMEDOUT|timeout/i.test(raw)) return fail(504, 'timeout');
  if (/Z_DATA_ERROR|Z_BUF_ERROR|incorrect header|invalid.*(?:gzip|brotli|deflate)/i.test(raw)) {
    return fail(415, 'bad_content');
  }
  return fail(502, 'network');
}

function ipv4ToInt(ip) {
  return ip.split('.').reduce((acc, part) => (acc * 256) + Number(part), 0);
}
function isPublicIpv4(ip) {
  const n = ipv4ToInt(ip);
  const inRange = (base, bits) => {
    const shift = 32 - bits;
    return Math.floor(n / 2 ** shift) === Math.floor(ipv4ToInt(base) / 2 ** shift);
  };
  const blockedRanges = [
    ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
    ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24],
    ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16],
    ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24],
    ['224.0.0.0', 4], ['240.0.0.0', 4],
  ];
  return !blockedRanges.some(([base, bits]) => inRange(base, bits));
}

// Expand an IPv6 address to 8 hextets, or null when unparseable.
function expandIpv6(ip) {
  let text = ip.toLowerCase().split('%')[0];
  const v4 = /(\d+\.\d+\.\d+\.\d+)$/.exec(text);
  if (v4) {
    if (!net.isIPv4(v4[1])) return null;
    const n = ipv4ToInt(v4[1]);
    text = `${text.slice(0, v4.index)}${Math.floor(n / 65536).toString(16)}:${(n % 65536).toString(16)}`;
  }
  const halves = text.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  if (halves.length === 1 && left.length !== 8) return null;
  const missing = 8 - left.length - right.length;
  if (missing < 0 || (halves.length === 2 && missing < 1)) return null;
  const parts = [...left, ...Array(missing).fill('0'), ...right];
  if (parts.length !== 8 || parts.some((p) => !/^[0-9a-f]{1,4}$/.test(p))) return null;
  return parts.map((p) => parseInt(p, 16));
}

function isPublicIp(ip) {
  if (net.isIPv4(ip)) return isPublicIpv4(ip);
  if (!net.isIPv6(ip)) return false;
  const h = expandIpv6(ip);
  if (!h) return false;
  // v4-mapped / v4-compatible: judge the embedded IPv4.
  if (h.slice(0, 5).every((x) => x === 0) && (h[5] === 0xffff || h[5] === 0)) {
    return isPublicIpv4(`${h[6] >> 8}.${h[6] & 255}.${h[7] >> 8}.${h[7] & 255}`);
  }
  if (h.every((x) => x === 0)) return false; // ::
  if (h.slice(0, 7).every((x) => x === 0) && h[7] === 1) return false; // ::1
  if ((h[0] & 0xfe00) === 0xfc00) return false; // fc00::/7 unique-local
  if ((h[0] & 0xffc0) === 0xfe80) return false; // fe80::/10 link-local
  if ((h[0] & 0xff00) === 0xff00) return false; // ff00::/8 multicast
  if (h[0] === 0x0100 && h[1] === 0 && h[2] === 0 && h[3] === 0) return false; // 100::/64 discard
  if (h[0] === 0x2001 && h[1] === 0x0db8) return false; // documentation
  if (h[0] === 0x2001 && h[1] === 0x0002) return false; // benchmarking
  if (h[0] === 0x0064 && h[1] === 0xff9b) return false; // NAT64 translation
  if (h[0] === 0x2002) return false; // 6to4 (embeds an IPv4 we cannot trust)
  if (h[0] === 0x2001 && (h[1] & 0xfff0) === 0x0010) return false; // ORCHID
  if ((h[0] & 0xe000) !== 0x2000) return false; // only global unicast 2000::/3
  return true;
}

function parsePlaylistUrl(raw) {
  let url;
  try { url = new URL(String(raw || '').trim()); } catch { throw fail(400, 'invalid_url'); }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw blocked();
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (!host || host === 'localhost' || host.endsWith('.localhost')
      || host.endsWith('.local') || host.endsWith('.internal') || host.endsWith('.home.arpa')) {
    throw blocked();
  }
  return url;
}

// Retry variants, most-faithful first: the URL as given; for Xtream
// get.php links the canonical type=m3u_plus&output=ts form (username/
// password params preserved untouched); then the opposite scheme (many
// providers only serve one of http/https, or redirect-loop the other).
// Deduped; each variant is fully SSRF-revalidated before connecting.
function playlistUrlVariants(url) {
  const variants = [url];
  const push = (candidate) => {
    if (!variants.some((v) => v.toString() === candidate.toString())) variants.push(candidate);
  };
  const isXtream = /\/get\.php$/i.test(url.pathname)
    && (url.searchParams.has('username') || url.searchParams.has('user'))
    && (url.searchParams.has('password') || url.searchParams.has('pass'));
  let xtream = null;
  if (isXtream) {
    xtream = new URL(url.toString());
    xtream.searchParams.set('type', 'm3u_plus');
    xtream.searchParams.set('output', 'ts');
    push(xtream);
  }
  const flipped = new URL((xtream || url).toString());
  flipped.protocol = url.protocol === 'https:' ? 'http:' : 'https:';
  if ((url.protocol === 'https:' && flipped.port === '443')
      || (url.protocol === 'http:' && flipped.port === '80')) flipped.port = '';
  push(flipped);
  return variants;
}

// Failures where another variant could plausibly succeed. Blocked /
// oversized / malformed links and timeouts are not retried (SSRF safety,
// and a 60s timeout retried is just a longer hang).
function isRetryable(err) {
  const code = err && err.code;
  return code === 'bad_content' || code === 'tls' || code === 'network'
    || /^http_status_\d{3}$/.test(code || '');
}

function decoderFor(encoding) {
  const enc = String(encoding || '').toLowerCase();
  if (enc.includes('br')) return zlib.createBrotliDecompress();
  if (enc.includes('gzip')) return zlib.createGunzip();
  if (enc.includes('deflate')) return zlib.createInflate();
  return null;
}

// Default transport: one HTTP(S) request pinned to a validated IP.
// Host header + TLS SNI keep the original hostname; the custom lookup
// returns only the pre-validated address, so DNS cannot rebind between
// validation and connect.
function pinnedTransport(url, addresses, { timeoutMs, maxBytes, headers = BROWSER_HEADERS }) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (fn, value) => { if (!settled) { settled = true; fn(value); } };
    const isHttps = url.protocol === 'https:';
    const lib = isHttps ? https : http;
    const address = addresses[0];
    const req = lib.request({
      protocol: url.protocol,
      hostname: url.hostname,
      port: url.port || (isHttps ? 443 : 80),
      path: `${url.pathname}${url.search}`,
      method: 'GET',
      servername: isHttps && !net.isIP(url.hostname) ? url.hostname : undefined,
      lookup: (hostname, options, callback) => {
        if (options && options.all) {
          callback(null, [{ address: address.address, family: address.family }]);
        } else {
          callback(null, address.address, address.family);
        }
      },
      headers: { Host: url.host, ...headers },
    }, (res) => {
      const chunks = [];
      let size = 0;
      const decoder = decoderFor(res.headers['content-encoding']);
      const stream = decoder ? res.pipe(decoder) : res;
      if (decoder) res.on('error', (err) => done(reject, classifyError(err)));
      stream.on('data', (chunk) => {
        size += chunk.length;
        if (size > maxBytes) { req.destroy(); done(reject, fail(413, 'too_large')); return; }
        chunks.push(chunk);
      });
      stream.on('end', () => done(resolve, {
        status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks),
      }));
      stream.on('error', (err) => done(reject,
        decoder ? fail(415, 'bad_content') : classifyError(err)));
    });
    req.setTimeout(timeoutMs, () => { req.destroy(); done(reject, fail(504, 'timeout')); });
    req.on('error', (err) => done(reject, classifyError(err)));
    req.end();
  });
}

class SafePlaylistFetcher {
  constructor({
    lookup = (hostname) => dns.promises.lookup(hostname, { all: true, verbatim: true }),
    transport = pinnedTransport,
    maxBytes = MAX_BYTES,
    timeoutMs = TIMEOUT_MS,
    maxRedirects = MAX_REDIRECTS,
    now = () => Date.now(),
  } = {}) {
    this.lookup = lookup;
    this.transport = transport;
    this.maxBytes = maxBytes;
    this.timeoutMs = timeoutMs;
    this.maxRedirects = maxRedirects;
    this.now = now;
  }

  async _validatedAddresses(url, blockedCode = 'blocked') {
    const host = url.hostname.replace(/^\[|\]$/g, '');
    if (net.isIP(host)) {
      if (!isPublicIp(host)) throw blocked(blockedCode);
      return [{ address: host, family: net.isIPv6(host) ? 6 : 4 }];
    }
    let answers;
    try { answers = await this.lookup(host); } catch (err) { throw classifyError(err); }
    if (!Array.isArray(answers) || !answers.length) throw fail(502, 'dns');
    // Every answer must be public: a mixed answer is a rebinding attempt.
    for (const answer of answers) {
      if (!answer || !isPublicIp(answer.address)) throw blocked(blockedCode);
    }
    return answers;
  }

  async _fetchOnce(startUrl) {
    let url = startUrl;
    let blockedCode = 'blocked';
    const deadline = this.now() + this.timeoutMs;
    for (let hop = 0; hop <= this.maxRedirects; hop++) {
      const remaining = deadline - this.now();
      if (remaining <= 0) throw fail(504, 'timeout');
      const addresses = await this._validatedAddresses(url, blockedCode);
      let res;
      try {
        res = await this.transport(url, addresses, {
          timeoutMs: remaining, maxBytes: this.maxBytes, headers: BROWSER_HEADERS,
        });
      } catch (err) { throw classifyError(err); }
      if ([301, 302, 303, 307, 308].includes(res.status)) {
        const location = res.headers && (res.headers.location || res.headers.Location);
        if (!location || hop === this.maxRedirects) throw fail(502, 'redirect_blocked');
        try {
          url = parsePlaylistUrl(new URL(location, url).toString());
        } catch { throw blocked('redirect_blocked'); }
        blockedCode = 'redirect_blocked';
        continue;
      }
      if (res.status < 200 || res.status >= 300) {
        throw fail(502, `http_status_${res.status}`);
      }
      const body = Buffer.isBuffer(res.body) ? res.body : Buffer.from(String(res.body || ''));
      if (body.length > this.maxBytes) throw fail(413, 'too_large');
      const text = body.toString('utf8');
      // Sniff first: providers mislabel playlists as text/html or
      // octet-stream. A body with channel entries is a playlist.
      if (text.includes('#EXTINF')) return { text, finalUrl: url };
      // Accepted playlist types (application/x-mpegurl, text/plain,
      // application/octet-stream, …) still need channel entries; a
      // login/challenge/error page under any type is bad_content.
      throw fail(415, 'bad_content');
    }
    throw fail(502, 'redirect_blocked');
  }

  // Resolves {text, finalUrl}. finalUrl is for in-memory credential
  // extraction only; callers must never store or log it. Errors carry a
  // safe diagnostic `code` only — never URL/host/credentials.
  async fetch(rawUrl) {
    const variants = playlistUrlVariants(parsePlaylistUrl(rawUrl));
    let lastError = null;
    for (const variant of variants) {
      try {
        return await this._fetchOnce(variant);
      } catch (err) {
        lastError = classifyError(err);
        if (!isRetryable(lastError)) throw lastError;
      }
    }
    throw lastError || fail(502, 'network');
  }
}

module.exports = {
  SafePlaylistFetcher, isPublicIp, parsePlaylistUrl, playlistUrlVariants,
  isSafeDiagnosticCode, BROWSER_HEADERS, pinnedTransport,
  MAX_BYTES, TIMEOUT_MS, MAX_REDIRECTS,
};
