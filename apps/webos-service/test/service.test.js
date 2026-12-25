'use strict';
/* TV JS-service tests: native fetch (no CORS), parse/index locally,
   credentials TV-only, metadata-only sync. Fake provider only. */
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const zlib = require('node:zlib');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const svcRoot = path.join(__dirname, '..', 'com.kanalisto.app.service');
const playlist = require(path.join(svcRoot, 'lib', 'playlist'));
const fetcher = require(path.join(svcRoot, 'lib', 'fetcher'));
const { PlaylistJob } = require(path.join(svcRoot, 'lib', 'job'));
const { Store } = require(path.join(svcRoot, 'lib', 'store'));

const M3U = [
  '#EXTM3U',
  '#EXTINF:-1 tvg-id="fin1" tvg-logo="http://provider.example/logos/fin1.png" group-title="Finland",Finland One HD',
  'http://provider.example/live/demo-user/demo-pass/101.ts',
  '#EXTINF:-1 group-title="Sports",Sports One',
  'http://provider.example/live/demo-user/demo-pass/202.ts',
  '#EXTINF:-1 group-title="Finland",Finland Two',
  'http://provider.example/movie/demo-user/demo-pass/303.mp4',
  ''
].join('\n');

function serve(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

test('parse strips credentials/host into templates; logos stay local', () => {
  const { channels, localLogos } = playlist.parseToMetadata(M3U, 'demo-user', 'demo-pass');
  assert.equal(channels.length, 3);
  assert.equal(channels[0].streamUrlTemplate, '/live/{username}/{password}/101.ts');
  assert.equal(channels[0].logoPathTemplate, '/logos/fin1.png');
  const stored = JSON.stringify(channels);
  assert.ok(!stored.includes('demo-user') && !stored.includes('demo-pass'));
  assert.ok(!stored.includes('provider.example'));
  assert.ok(localLogos['finland one hd|finland'].includes('provider.example'));
});

test('extract + providerHash match backend convention', () => {
  const from = playlist.extractFromUrl(
    'http://provider.example:8080/get.php?username=demo-user&password=demo-pass&type=m3u_plus');
  assert.deepEqual(from, {
    providerBase: 'http://provider.example:8080',
    username: 'demo-user', password: 'demo-pass'
  });
  const crypto = require('node:crypto');
  const expected = crypto.createHash('sha256').update(':provider.example:8080').digest('hex');
  assert.equal(playlist.providerHashHex(from.providerBase), expected);
});

test('native fetch: gzip, redirect, progress, no CORS involved', async () => {
  const { server, port } = await serve((req, res) => {
    if (req.url.startsWith('/redir')) {
      res.writeHead(302, { Location: '/get.php?username=demo-user&password=demo-pass' });
      return res.end();
    }
    res.writeHead(200, { 'Content-Type': 'application/x-mpegurl', 'Content-Encoding': 'gzip' });
    res.end(zlib.gzipSync(M3U));
  });
  try {
    let bytes = 0;
    const text = await fetcher.fetchPlaylistText(
      `http://127.0.0.1:${port}/redir`, { onProgress: (b) => { bytes = b; } });
    assert.ok(text.includes('#EXTINF'));
    assert.ok(bytes > 0);
  } finally { server.close(); }
});

test('native fetch error codes are safe (no URL/host/password)', async () => {
  const { server, port } = await serve((req, res) => { res.writeHead(403); res.end('no'); });
  try {
    await assert.rejects(
      fetcher.fetchPlaylistText(`http://127.0.0.1:${port}/get.php?username=demo-user&password=demo-pass`),
      (err) => {
        assert.equal(err.code, 'http_status_403');
        assert.ok(!err.message.includes('demo-pass'));
        assert.ok(!err.message.includes('127.0.0.1'));
        return true;
      });
  } finally { server.close(); }
});

test('job: fetch -> parse/index -> sync metadata only, credentials TV-only', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kanalisto-svc-'));
  process.env.KANALISTO_SERVICE_DATA = dir;
  let synced = null;
  const stages = [];
  const job = new PlaylistJob({
    store: new Store(),
    fetchText: async (url, opts) => { opts.onProgress(1234); return M3U; },
    syncCatalogue: async (apiBase, deviceId, token, name, hash, channels) => {
      synced = { apiBase, deviceId, name, hash, channels };
      return { catalogue: { channelCount: channels.length } };
    }
  });
  job.onProgress((s) => stages.push(s.stage));
  const done = await job.load({
    playlistUrl: 'http://provider.example/get.php?username=demo-user&password=demo-pass',
    apiBase: 'https://kanalisto.example', deviceId: 'dev1', deviceToken: 'tok'
  });
  assert.equal(done.status, 'done');
  assert.equal(done.channels, 3);
  assert.deepEqual(stages.filter((v, i) => stages.indexOf(v) === i),
    ['downloading', 'parsing', 'syncing', 'done']);
  const syncedJson = JSON.stringify(synced);
  assert.ok(!syncedJson.includes('demo-user') && !syncedJson.includes('demo-pass'));
  assert.ok(!syncedJson.includes('provider.example'));
  assert.ok(synced.hash.length === 64);
  // Credentials persisted TV-only, catalogue restore + local search work.
  const creds = JSON.parse(fs.readFileSync(path.join(dir, 'credentials.json'), 'utf8'));
  assert.equal(creds.username, 'demo-user');
  const job2 = new PlaylistJob({ store: new Store() });
  assert.equal(job2.restore(), true);
  assert.equal(job2.search('finland', 'All', 10).length, 2);
  assert.equal(job2.search('sports', 'Sports', 10)[0].name, 'Sports One');
  assert.equal(job2.channelsPage(0, 2).total, 3);
  job2.clear();
  assert.equal(job2.search('finland', 'All', 10).length, 0);
  delete process.env.KANALISTO_SERVICE_DATA;
});

test('packaging files: service id begins with app id, commands match', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(svcRoot, 'package.json'), 'utf8'));
  const services = JSON.parse(fs.readFileSync(path.join(svcRoot, 'services.json'), 'utf8'));
  const appinfo = JSON.parse(fs.readFileSync(
    path.join(__dirname, '..', '..', 'webos', 'appinfo.json'), 'utf8'));
  assert.equal(pkg.name, 'com.kanalisto.app.service');
  assert.equal(pkg.main, 'service.js');
  assert.equal(services.id, pkg.name);
  assert.ok(pkg.name.startsWith(appinfo.id + '.'));
  assert.equal(appinfo.version, '0.5.0');
  const names = services.services[0].commands.map((c) => c.name);
  for (const n of ['ping', 'loadPlaylist', 'getStatus', 'search', 'getChannels', 'clear'])
    assert.ok(names.includes(n), n);
  assert.ok(services.services[0].commands.every((c) => c.public === false));
  const entry = fs.readFileSync(path.join(svcRoot, 'service.js'), 'utf8');
  assert.match(entry, /require\('webos-service'\)/);
  for (const n of names) assert.ok(entry.includes("'" + n + "'"), n);
});
