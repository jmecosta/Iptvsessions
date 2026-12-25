'use strict';
// Zero-dependency prototype server. Run: node server.js  (PORT env optional)
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { CatalogueStore } = require('./src/catalogue');
const { generatePlaylist } = require('./src/playlist');

const store = new CatalogueStore();

// Auto-load the fake sample catalogue so the demo works instantly.
try {
  const sample = fs.readFileSync(path.join(__dirname, 'sample.m3u'), 'utf8');
  store.add('Sample (fake data)', sample, 'sample');
} catch { /* sample.m3u missing: run node generate-sample.js */ }

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj, null, 2);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(body);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > 25 * 1024 * 1024) { reject(new Error('Body too large (25 MB max)')); req.destroy(); }
      else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function handleCreate(req, res, url) {
  const body = await readBody(req);
  let name = url.searchParams.get('name') || 'Untitled catalogue';
  let m3u = body;

  if ((req.headers['content-type'] || '').includes('application/json')) {
    const data = JSON.parse(body || '{}');
    name = data.name || name;
    if (data.url) {
      const resp = await fetch(data.url, { signal: AbortSignal.timeout(15000) });
      if (!resp.ok) return sendJson(res, 502, { error: `Fetching playlist URL failed: HTTP ${resp.status}` });
      m3u = await resp.text();
    } else {
      m3u = data.m3u || '';
    }
  }
  if (!m3u || !m3u.includes('#EXTINF')) {
    return sendJson(res, 400, { error: 'No M3U content. POST raw M3U text, or JSON {"name","m3u"}, or JSON {"name","url"}.' });
  }
  const catalogue = store.add(name, m3u);
  return sendJson(res, 201, catalogue.summary());
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const parts = url.pathname.split('/').filter(Boolean);
  try {
    if (req.method === 'GET' && url.pathname === '/health') {
      return sendJson(res, 200, { status: 'ok', catalogues: store.list().length, uptimeSeconds: Math.round(process.uptime()) });
    }
    if (req.method === 'POST' && url.pathname === '/catalogues') return await handleCreate(req, res, url);
    if (req.method === 'GET' && url.pathname === '/catalogues') return sendJson(res, 200, store.list());

    if (parts[0] === 'catalogues' && parts[1]) {
      const catalogue = store.get(decodeURIComponent(parts[1]));
      if (!catalogue) return sendJson(res, 404, { error: `Catalogue not found: ${parts[1]}` });
      const q = url.searchParams.get('q') || '';
      const group = url.searchParams.get('group') || '';
      const limit = url.searchParams.get('limit') || undefined;

      if (req.method === 'GET' && parts.length === 2) return sendJson(res, 200, catalogue.summary());
      if (req.method === 'GET' && parts[2] === 'groups') {
        return sendJson(res, 200, { catalogue: catalogue.id, groups: catalogue.listGroups() });
      }
      if (req.method === 'GET' && parts[2] === 'search') {
        const started = process.hrtime.bigint();
        const results = catalogue.search({ q, group, limit });
        const ms = Number(process.hrtime.bigint() - started) / 1e6;
        return sendJson(res, 200, { catalogue: catalogue.id, q, group, count: results.length, searchMs: +ms.toFixed(3), results });
      }
      if (req.method === 'GET' && parts[2] === 'playlist.m3u') {
        // Per-user credentials: query params for the demo, headers preferred.
        // They are used only to build this response and are never stored/logged.
        const credentials = {
          username: req.headers['x-iptv-username'] || url.searchParams.get('username') || 'demo-user',
          password: req.headers['x-iptv-password'] || url.searchParams.get('password') || 'demo-pass',
        };
        const channels = catalogue.select({ q, group, limit: limit || 200 });
        res.writeHead(200, { 'Content-Type': 'audio/x-mpegurl; charset=utf-8' });
        return res.end(generatePlaylist(channels, credentials));
      }
    }
    return sendJson(res, 404, { error: 'Not found', endpoints: ['GET /health', 'POST /catalogues', 'GET /catalogues', 'GET /catalogues/:id/groups', 'GET /catalogues/:id/search?q=&group=&limit=', 'GET /catalogues/:id/playlist.m3u?group=&q=&limit='] });
  } catch (err) {
    return sendJson(res, 500, { error: err.message });
  }
});

if (require.main === module) {
  const port = process.env.PORT || 3000;
  server.listen(port, '0.0.0.0', () => {
    console.log(`Kanalisto prototype listening on http://localhost:${port}`);
    console.log(`Try: curl "http://localhost:${port}/catalogues/sample/search?q=euro"`);
  });
}
module.exports = { server, store };
