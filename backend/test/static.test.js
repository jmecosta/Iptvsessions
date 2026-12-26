'use strict';
// Same-origin flow: backend serves landing at / (+ /landing alias), PWA at /app,
// API prefixes stay API, traversal/dotfiles never escape the mount roots.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { StaticFileService } = require('../src/services/static-file-service');
const { generateIconPng } = require('../scripts/generate-pwa-icons');
const { buildServer } = require('../server');

function fixture() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'kanalisto-static-'));
  const pwa = path.join(base, 'pwa');
  const landing = path.join(base, 'landing');
  const scripts = path.join(base, 'scripts');
  fs.mkdirSync(path.join(pwa, 'js'), { recursive: true });
  fs.mkdirSync(landing, { recursive: true });
  fs.mkdirSync(scripts, { recursive: true });
  fs.writeFileSync(path.join(pwa, 'index.html'), '<title>Kanalisto phone</title>');
  fs.writeFileSync(path.join(pwa, 'sw.js'), '// sw');
  fs.writeFileSync(path.join(pwa, 'manifest.webmanifest'), '{"name":"Kanalisto"}');
  fs.writeFileSync(path.join(pwa, 'js', 'config.js'), '// config');
  fs.writeFileSync(path.join(pwa, 'icon-192.png'), generateIconPng(192));
  fs.writeFileSync(path.join(landing, 'index.html'), '<title>Landing</title>');
  fs.writeFileSync(path.join(scripts, 'install-kanalisto-tv.sh'), '#!/bin/bash\necho install\n');
  fs.writeFileSync(path.join(scripts, 'notes.txt'), 'do not serve');
  fs.writeFileSync(path.join(base, 'secret.txt'), 'do not serve');
  const service = new StaticFileService({
    mounts: [
      { prefix: '/app', root: pwa },
      { prefix: '/landing', root: landing },
      { prefix: '/downloads', root: scripts, allowedExtensions: ['.sh'] },
      { prefix: '/', root: landing },
    ],
    fileSystem: fs.promises,
  });
  return { base, pwa, landing, scripts, service };
}

test('resolvePath: root landing, /app assets, landing alias; traversal and dotfiles rejected', () => {
  const { pwa, landing, scripts, service } = fixture();
  assert.equal(service.resolvePath('/'), path.join(landing, 'index.html'));
  assert.equal(service.resolvePath('/index.html'), path.join(landing, 'index.html'));
  assert.equal(service.resolvePath('/app'), path.join(pwa, 'index.html'));
  assert.equal(service.resolvePath('/app/'), path.join(pwa, 'index.html'));
  assert.equal(service.resolvePath('/app/js/config.js'), path.join(pwa, 'js', 'config.js'));
  assert.equal(service.resolvePath('/landing'), path.join(landing, 'index.html'));
  assert.equal(service.resolvePath('/landing/'), path.join(landing, 'index.html'));
  assert.equal(
    service.resolvePath('/downloads/install-kanalisto-tv.sh'),
    path.join(scripts, 'install-kanalisto-tv.sh'),
  );
  // /downloads serves only .sh; no directory index, no other files.
  assert.equal(service.resolvePath('/downloads'), null);
  assert.equal(service.resolvePath('/downloads/notes.txt'), null);
  assert.equal(service.resolvePath('/downloads/../secret.txt'), null);
  for (const evil of [
    '/../secret.txt', '/..%2fsecret.txt', '/%2e%2e/secret.txt',
    '/js/../../secret.txt', '/.env', '/js/.hidden.js', '/..\\secret.txt',
    '/%00', '/landing/../secret.txt', '/server.js%00.png',
  ]) {
    const resolved = service.resolvePath(evil);
    assert.ok(resolved === null || resolved.startsWith(pwa) || resolved.startsWith(landing) || resolved.startsWith(scripts),
      `${evil} escaped mount roots: ${resolved}`);
    assert.notEqual(resolved && path.basename(resolved), 'secret.txt', `${evil} served secret`);
  }
});

test('icon generator emits valid PNGs at install sizes', () => {
  for (const size of [192, 512]) {
    const png = generateIconPng(size);
    assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    assert.equal(png.readUInt32BE(16), size);
    assert.equal(png.readUInt32BE(20), size);
  }
});

async function withServer(fn) {
  const { pwa, landing, scripts } = fixture();
  const app = buildServer({
    staticMounts: [
      { prefix: '/app', root: pwa },
      { prefix: '/landing', root: landing },
      { prefix: '/downloads', root: scripts, allowedExtensions: ['.sh'] },
      { prefix: '/', root: landing },
    ],
  });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  try { await fn(base); } finally { app.server.close(); }
}

test('HTTP: / is landing, /app phone app, /landing alias, assets MIME + cache, HEAD, ETag 304', async () => {
  await withServer(async (base) => {
    const root = await fetch(`${base}/`);
    assert.equal(root.status, 200);
    assert.match(root.headers.get('content-type'), /text\/html/);
    assert.equal(root.headers.get('cache-control'), 'no-cache');
    assert.match(await root.text(), /Landing/);
    const app = await fetch(`${base}/app`);
    assert.match(await app.text(), /Kanalisto phone/);
    const etag = root.headers.get('etag');
    assert.ok(etag);
    const cached = await fetch(`${base}/`, { headers: { 'if-none-match': etag } });
    assert.equal(cached.status, 304);

    const landing = await fetch(`${base}/landing`);
    assert.match(await landing.text(), /Landing/);

    const manifest = await fetch(`${base}/app/manifest.webmanifest`);
    assert.match(manifest.headers.get('content-type'), /application\/manifest\+json/);
    assert.equal(manifest.headers.get('cache-control'), 'no-cache');

    const sw = await fetch(`${base}/app/sw.js`);
    assert.match(sw.headers.get('content-type'), /text\/javascript/);
    assert.equal(sw.headers.get('cache-control'), 'no-cache');
    assert.equal(sw.headers.get('service-worker-allowed'), '/');

    const icon = await fetch(`${base}/app/icon-192.png`);
    assert.equal(icon.headers.get('content-type'), 'image/png');
    assert.match(icon.headers.get('cache-control'), /max-age=3600/);

    const installer = await fetch(`${base}/downloads/install-kanalisto-tv.sh`);
    assert.equal(installer.status, 200);
    assert.match(installer.headers.get('content-type'), /text\/x-shellscript/);
    assert.equal(installer.headers.get('cache-control'), 'no-cache');
    assert.match(await installer.text(), /echo install/);
    for (const blocked of ['/downloads', '/downloads/notes.txt', '/downloads/../secret.txt']) {
      const res = await fetch(`${base}${blocked}`);
      assert.equal(res.status, 404, blocked);
      assert.ok(!(await res.text()).includes('do not serve'), blocked);
    }

    const head = await fetch(`${base}/`, { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(await head.text(), '');
  });
});

test('HTTP: API still wins over static; traversal + unknown paths 404, no leaks', async () => {
  await withServer(async (base) => {
    const health = await fetch(`${base}/health`);
    assert.equal(health.status, 200);
    assert.equal((await health.json()).status, 'ok');

    const providers = await fetch(`${base}/auth/providers`);
    assert.equal(providers.status, 200);
    assert.ok(Array.isArray((await providers.json()).providers));

    const register = await fetch(`${base}/auth/register`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'phone@example.fi', password: 'correct horse battery' }),
    });
    assert.equal(register.status, 410); // passwordless
    assert.equal((await register.json()).errorCode, 'passwordless');

    for (const evil of ['/../secret.txt', '/%2e%2e/secret.txt', '/.env', '/nope.html', '/auth/nope']) {
      const res = await fetch(`${base}${evil}`);
      assert.equal(res.status, 404, evil);
      assert.ok(!(await res.text()).includes('do not serve'), evil);
    }
    // Static handler never answers non-GET/HEAD.
    const post = await fetch(`${base}/index.html`, { method: 'POST' });
    assert.equal(post.status, 404);
  });
});

test('HTTP: /embed wrapper frameable by TV, strict-origin, player-only CSP (Error 153)', async () => {
  const app = buildServer({});
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  try {
    const res = await fetch(`${base}/embed/`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /text\/html/);
    // TV (local file origin) must be able to iframe the wrapper.
    assert.equal(res.headers.get('x-frame-options'), null);
    const csp = res.headers.get('content-security-policy');
    assert.ok(!csp.includes('frame-ancestors'), csp);
    assert.match(csp, /frame-src https:\/\/www\.youtube\.com/);
    assert.match(csp, /https:\/\/player\.twitch\.tv/);
    assert.equal(res.headers.get('referrer-policy'), 'strict-origin');
    const body = await res.text();
    assert.match(body, /referrerpolicy', 'strict-origin'/);
    assert.match(body, /location\.hash/);
    // Everywhere else stays unframeable + no-referrer.
    const rootRes = await fetch(`${base}/`);
    assert.equal(rootRes.headers.get('x-frame-options'), 'DENY');
    assert.equal(rootRes.headers.get('referrer-policy'), 'no-referrer');
    await rootRes.text();
  } finally { app.server.close(); }
});
