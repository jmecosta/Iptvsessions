'use strict';
// Static file serving for the phone PWA + landing page, same-origin with
// the API. Single responsibility: map a URL path to a file under one of the
// injected mount roots, safely. No API/auth logic here; routes.js reserves
// API prefixes before delegating GET/HEAD requests to this service.
const path = require('node:path');
const { SECURITY_HEADERS } = require('../http/security-headers');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.sh': 'text/x-shellscript; charset=utf-8',
  '.woff2': 'font/woff2',
};

// HTML, the service worker, and the manifest must revalidate so a deploy is
// picked up immediately; hashed-by-deploy assets get a short shared cache.
// Auth/API responses never pass through here (routes reserve those paths),
// so nothing private is ever cached by these headers.
function cacheControlFor(filePath) {
  const base = path.basename(filePath);
  if (base === 'sw.js' || base.endsWith('.html') || base.endsWith('.webmanifest') || base.endsWith('.sh')) {
    return 'no-cache';
  }
  return 'public, max-age=3600';
}

class StaticFileService {
  // mounts: [{ prefix: '/', root: '/abs/apps/pwa' },
  //          { prefix: '/landing', root: '/abs/web/landing' }]
  // Longest prefix wins. fileSystem is injected (fs.promises shape:
  // stat + readFile) so tests can use temp dirs / fakes.
  constructor({ mounts, fileSystem }) {
    if (!Array.isArray(mounts) || mounts.length === 0) throw new Error('StaticFileService: mounts required');
    if (!fileSystem || typeof fileSystem.stat !== 'function' || typeof fileSystem.readFile !== 'function') {
      throw new Error('StaticFileService: fileSystem with stat/readFile required');
    }
    this.mounts = mounts
      .map((m) => ({
        prefix: m.prefix === '/' ? '/' : `/${String(m.prefix).replace(/^\/+|\/+$/g, '')}`,
        root: path.resolve(m.root),
        // Optional per-mount extension allowlist (e.g. /downloads serves
        // only .sh installer scripts, nothing else from scripts/).
        allowedExtensions: Array.isArray(m.allowedExtensions)
          ? m.allowedExtensions.map((e) => String(e).toLowerCase())
          : null,
        // Optional per-mount header overrides (e.g. /embed must be
        // frameable by the TV and send a strict-origin Referer to
        // YouTube). A null value deletes the default header.
        headers: m.headers && typeof m.headers === 'object' ? m.headers : null,
      }))
      .sort((a, b) => b.prefix.length - a.prefix.length);
    this.fileSystem = fileSystem;
  }

  // Resolve a URL pathname to an absolute file path under a mount root, or
  // null when it escapes the root, names a dotfile, or uses an unlisted
  // extension. Pure + synchronous so traversal rules are unit-testable.
  resolvePath(urlPathname) {
    let decoded;
    try { decoded = decodeURIComponent(urlPathname); } catch { return null; }
    if (decoded.includes('\0') || decoded.includes('\\')) return null;
    const mount = this.mountFor(decoded);
    if (!mount) return null;
    let rel = mount.prefix === '/' ? decoded : decoded.slice(mount.prefix.length);
    if (rel === '' || rel === '/') rel = '/index.html';
    const segments = rel.split('/').filter(Boolean);
    if (segments.some((s) => s === '.' || s === '..' || s.startsWith('.'))) return null;
    const ext = path.extname(segments[segments.length - 1] || '').toLowerCase();
    if (mount.allowedExtensions && !mount.allowedExtensions.includes(ext)) return null;
    if (!MIME_TYPES[ext]) {
      // Extensionless directory-style path -> its index.html.
      segments.push('index.html');
    }
    const resolved = path.resolve(mount.root, ...segments);
    if (resolved !== mount.root && !resolved.startsWith(mount.root + path.sep)) return null;
    return resolved;
  }

  // Longest-prefix mount for a decoded pathname, or null.
  mountFor(decoded) {
    return this.mounts.find((m) => m.prefix === '/'
      || decoded === m.prefix
      || decoded.startsWith(`${m.prefix}/`)) || null;
  }

  // Serve one GET/HEAD request. Returns true when a file (or 304) was sent,
  // false when the path is not a static file (caller falls through to API
  // 404 handling). Never throws for missing files.
  async serve(req, res, urlPathname) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return false;
    // Mount root without trailing slash (/app): relative asset URLs in
    // index.html (js/..., sw.js, manifest) would resolve against /
    // and 404, killing the whole app script. Redirect to /app/ first,
    // preserving query (auth callbacks, ?tab=) and fragment is client-side.
    let decodedRoot = urlPathname;
    try { decodedRoot = decodeURIComponent(urlPathname); } catch { /* keep raw */ }
    const rootMount = this.mounts.find((m) => m.prefix !== '/' && decodedRoot === m.prefix);
    if (rootMount) {
      const query = String(req.url || '').includes('?')
        ? '?' + String(req.url).split('?').slice(1).join('?') : '';
      res.writeHead(308, { Location: rootMount.prefix + '/' + query, 'Cache-Control': 'no-cache' });
      res.end();
      return true;
    }
    const filePath = this.resolvePath(urlPathname);
    if (!filePath) return false;
    let stat;
    try {
      stat = await this.fileSystem.stat(filePath);
    } catch { return false; }
    if (!stat.isFile()) return false;
    const etag = `W/"${stat.size}-${Math.floor(stat.mtimeMs)}"`;
    const headers = {
      'Content-Type': MIME_TYPES[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': cacheControlFor(filePath),
      ETag: etag,
      'Last-Modified': new Date(stat.mtimeMs).toUTCString(),
      ...SECURITY_HEADERS,
    };
    let decodedPath = urlPathname;
    try { decodedPath = decodeURIComponent(urlPathname); } catch { /* keep raw */ }
    const mount = this.mountFor(decodedPath);
    if (mount && mount.headers) {
      for (const [name, value] of Object.entries(mount.headers)) {
        if (value === null) delete headers[name];
        else headers[name] = value;
      }
    }
    if (path.basename(filePath) === 'sw.js') headers['Service-Worker-Allowed'] = '/';
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304, headers);
      res.end();
      return true;
    }
    let body;
    try {
      body = await this.fileSystem.readFile(filePath);
    } catch { return false; }
    res.writeHead(200, { ...headers, 'Content-Length': body.length });
    res.end(req.method === 'HEAD' ? undefined : body);
    return true;
  }
}

module.exports = { StaticFileService, MIME_TYPES, cacheControlFor };
