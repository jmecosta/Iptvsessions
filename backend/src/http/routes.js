'use strict';
// Thin HTTP layer: parse request, check role, call a service, send JSON.
// No business logic here — see src/services/*. Dependencies are injected.
const { generatePlaylist } = require('../playlist');

const ENDPOINTS = [
  'GET /health',
  'POST /catalogues/metadata {name, providerHash, channels:[{name,group,tvgId,streamUrlTemplate}]}',
  'POST /catalogues (raw M3U, demo-only, stripped before storage)',
  'GET /catalogues', 'GET /catalogues/:id/groups',
  'GET /catalogues/:id/search?q=&group=&limit=',
  'GET /catalogues/:id/playlist.m3u?group=&q=&limit= (path templates, no credentials)',
  'POST /pairing {deviceName, platform} -> {deviceId, deviceToken, pairingCode, expiresAt}',
  'POST /pairing/claim {code, controllerName} -> {deviceId, controllerToken}',
  'POST /devices/:id/commands (controller token) {type, channel?}',
  'GET /devices/:id/commands?wait=20000 (device token, long-poll)',
  'POST /devices/:id/commands/:commandId/ack (device token)',
  'POST /devices/:id/state (device token) {status, nowPlaying, favourites}',
  'GET /devices/:id/state (device or controller token)',
];

function sendJson(res, status, obj) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  });
  res.end(JSON.stringify(obj, null, 2));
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
async function readJson(req) {
  const body = await readBody(req);
  if (!body) return {};
  try { return JSON.parse(body); } catch { throw Object.assign(new Error('Invalid JSON body'), { status: 400 }); }
}
function bearer(req) {
  const m = /^Bearer\s+(.+)$/i.exec(req.headers.authorization || '');
  return m ? m[1].trim() : '';
}

function createRouter({ pairingService, remoteService, catalogueService }) {
  function requireRole(req, res, deviceId, roles) {
    const role = pairingService.authenticate(deviceId, bearer(req));
    if (!role || !roles.includes(role)) {
      sendJson(res, 401, { error: `Requires ${roles.join(' or ')} device token (Authorization: Bearer …)` });
      return null;
    }
    return role;
  }

  async function handleCreateCatalogue(req, res, url) {
    const body = await readBody(req);
    let name = url.searchParams.get('name') || 'Untitled catalogue';
    let m3u = body;
    if ((req.headers['content-type'] || '').includes('application/json')) {
      const data = JSON.parse(body || '{}');
      name = data.name || name;
      if (data.url) {
        return sendJson(res, 400, { error: 'Server-side playlist URL fetch is disabled (credential-free design). Strip credentials/hostname client-side and POST /catalogues/metadata, or POST raw M3U for local demo only.' });
      }
      m3u = data.m3u || '';
    }
    if (!m3u || !m3u.includes('#EXTINF')) {
      return sendJson(res, 400, { error: 'No M3U content. Prefer POST /catalogues/metadata; raw M3U POST is demo-only and is stripped to path templates before storage.' });
    }
    return sendJson(res, 201, catalogueService.addFromM3U(name, m3u).summary());
  }

  return async function handle(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
    try {
      if (req.method === 'OPTIONS') return sendJson(res, 204, {});
      if (req.method === 'GET' && url.pathname === '/health') {
        return sendJson(res, 200, {
          status: 'ok', catalogues: catalogueService.count(),
          devices: pairingService.countDevices(),
          uptimeSeconds: Math.round(process.uptime()),
        });
      }

      // Pairing + remote control
      if (req.method === 'POST' && url.pathname === '/pairing') {
        return sendJson(res, 201, pairingService.createPairing(await readJson(req)));
      }
      if (req.method === 'POST' && url.pathname === '/pairing/claim') {
        const data = await readJson(req);
        return sendJson(res, 200, pairingService.claimPairing(data.code, {
          controllerName: data.controllerName,
          sourceKey: req.socket.remoteAddress || 'unknown',
        }));
      }
      if (parts[0] === 'devices' && parts[1]) {
        const deviceId = parts[1];
        if (!pairingService.deviceExists(deviceId)) return sendJson(res, 404, { error: 'Device not found' });
        if (req.method === 'POST' && parts[2] === 'commands' && parts.length === 3) {
          if (!requireRole(req, res, deviceId, ['controller'])) return;
          return sendJson(res, 201, remoteService.enqueueCommand(deviceId, await readJson(req)));
        }
        if (req.method === 'GET' && parts[2] === 'commands' && parts.length === 3) {
          if (!requireRole(req, res, deviceId, ['device'])) return;
          const wait = Math.min(Math.max(parseInt(url.searchParams.get('wait'), 10) || 0, 0), 25000);
          await remoteService.waitForCommands(deviceId, wait);
          return sendJson(res, 200, { commands: remoteService.pendingCommands(deviceId) });
        }
        if (req.method === 'POST' && parts[2] === 'commands' && parts[4] === 'ack') {
          if (!requireRole(req, res, deviceId, ['device'])) return;
          return remoteService.ackCommand(deviceId, parts[3])
            ? sendJson(res, 200, { acked: parts[3] })
            : sendJson(res, 404, { error: 'Command not found' });
        }
        if (req.method === 'POST' && parts[2] === 'state') {
          if (!requireRole(req, res, deviceId, ['device'])) return;
          return sendJson(res, 200, remoteService.reportState(deviceId, await readJson(req)));
        }
        if (req.method === 'GET' && parts[2] === 'state') {
          if (!requireRole(req, res, deviceId, ['device', 'controller'])) return;
          return sendJson(res, 200, remoteService.publicState(deviceId));
        }
      }

      // Catalogues
      if (req.method === 'POST' && url.pathname === '/catalogues/metadata') {
        const data = await readJson(req);
        return sendJson(res, 201,
          catalogueService.addFromMetadata(data.name || 'Untitled catalogue', data.channels, data.providerHash).summary());
      }
      if (req.method === 'POST' && url.pathname === '/catalogues') return await handleCreateCatalogue(req, res, url);
      if (req.method === 'GET' && url.pathname === '/catalogues') return sendJson(res, 200, catalogueService.listSummaries());

      if (parts[0] === 'catalogues' && parts[1]) {
        const catalogue = catalogueService.get(parts[1]);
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
          return sendJson(res, 200, {
            catalogue: catalogue.id, providerHash: catalogue.providerHash,
            q, group, count: results.length, searchMs: +ms.toFixed(3), results,
          });
        }
        if (req.method === 'GET' && parts[2] === 'playlist.m3u') {
          // Path templates only; TV/client completes URLs locally.
          const channels = catalogue.select({ q, group, limit: limit || 200 });
          res.writeHead(200, { 'Content-Type': 'audio/x-mpegurl; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
          return res.end(generatePlaylist(channels, {}));
        }
      }
      return sendJson(res, 404, { error: 'Not found', endpoints: ENDPOINTS });
    } catch (err) {
      return sendJson(res, err.status || 500, { error: err.message });
    }
  };
}

module.exports = { createRouter, ENDPOINTS };
