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
// size are capped; gzip is decompressed under the same cap.
// Dependencies (DNS lookup, transport) are injected for tests.
const dns = require('node:dns');
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const zlib = require('node:zlib');

const MAX_BYTES = 32 * 1024 * 1024;
const TIMEOUT_MS = 30 * 1000;
const MAX_REDIRECTS = 3;

function fail(status = 502) {
  return Object.assign(
    new Error('Could not download the playlist from that link. Check the link, or upload/paste the .m3u file instead.'),
    { status });
}
function blocked() {
  return Object.assign(
    new Error('That playlist link points to a non-public address and cannot be fetched. Upload/paste the .m3u file instead.'),
    { status: 400 });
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
  try { url = new URL(String(raw || '').trim()); } catch { throw fail(400); }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw blocked();
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (!host || host === 'localhost' || host.endsWith('.localhost')
      || host.endsWith('.local') || host.endsWith('.internal') || host.endsWith('.home.arpa')) {
    throw blocked();
  }
  return url;
}

// Default transport: one HTTP(S) request pinned to a validated IP.
// Host header + TLS SNI keep the original hostname; the custom lookup
// returns only the pre-validated address, so DNS cannot rebind between
// validation and connect.
function pinnedTransport(url, addresses, { timeoutMs, maxBytes }) {
  return new Promise((resolve, reject) => {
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
      headers: {
        Host: url.host,
        'User-Agent': 'Kanalisto/1.0 (+playlist fetch)',
        Accept: 'application/x-mpegurl, audio/x-mpegurl, text/plain, */*;q=0.5',
        'Accept-Encoding': 'gzip',
      },
    }, (res) => {
      const chunks = [];
      let size = 0;
      const stream = /gzip/i.test(res.headers['content-encoding'] || '')
        ? res.pipe(zlib.createGunzip()) : res;
      stream.on('data', (chunk) => {
        size += chunk.length;
        if (size > maxBytes) { req.destroy(); reject(fail(413)); return; }
        chunks.push(chunk);
      });
      stream.on('end', () => resolve({
        status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks),
      }));
      stream.on('error', () => reject(fail()));
    });
    req.setTimeout(timeoutMs, () => { req.destroy(); reject(fail(504)); });
    req.on('error', () => reject(fail()));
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

  async _validatedAddresses(url) {
    const host = url.hostname.replace(/^\[|\]$/g, '');
    if (net.isIP(host)) {
      if (!isPublicIp(host)) throw blocked();
      return [{ address: host, family: net.isIPv6(host) ? 6 : 4 }];
    }
    let answers;
    try { answers = await this.lookup(host); } catch { throw fail(); }
    if (!Array.isArray(answers) || !answers.length) throw fail();
    // Every answer must be public: a mixed answer is a rebinding attempt.
    for (const answer of answers) {
      if (!answer || !isPublicIp(answer.address)) throw blocked();
    }
    return answers;
  }

  // Resolves {text, finalUrl}. finalUrl is for in-memory credential
  // extraction only; callers must never store or log it.
  async fetch(rawUrl) {
    let url = parsePlaylistUrl(rawUrl);
    const deadline = this.now() + this.timeoutMs;
    for (let hop = 0; hop <= this.maxRedirects; hop++) {
      const remaining = deadline - this.now();
      if (remaining <= 0) throw fail(504);
      const addresses = await this._validatedAddresses(url);
      const res = await this.transport(url, addresses, {
        timeoutMs: remaining, maxBytes: this.maxBytes,
      });
      if ([301, 302, 303, 307, 308].includes(res.status)) {
        const location = res.headers && (res.headers.location || res.headers.Location);
        if (!location || hop === this.maxRedirects) throw fail();
        url = parsePlaylistUrl(new URL(location, url).toString());
        continue;
      }
      if (res.status < 200 || res.status >= 300) throw fail();
      const body = Buffer.isBuffer(res.body) ? res.body : Buffer.from(String(res.body || ''));
      if (body.length > this.maxBytes) throw fail(413);
      const type = String((res.headers && res.headers['content-type']) || '').toLowerCase();
      if (type && !/(mpegurl|text\/|octet-stream|application\/x-mpeg|vnd\.apple)/.test(type)) {
        throw fail(415);
      }
      const text = body.toString('utf8');
      if (!text.includes('#EXTINF')) throw fail(415);
      return { text, finalUrl: url };
    }
    throw fail();
  }
}

module.exports = {
  SafePlaylistFetcher, isPublicIp, parsePlaylistUrl,
  MAX_BYTES, TIMEOUT_MS, MAX_REDIRECTS,
};
