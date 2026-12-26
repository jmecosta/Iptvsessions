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
const xtream = require(path.join(svcRoot, 'lib', 'xtream'));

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
    fetchXtream: async () => { const e = new Error('no'); e.code = 'network'; throw e; },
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
  // Credentials persisted TV-only and encrypted at rest (AES-256-GCM
  // envelope, no plaintext on disk), catalogue restore + search work.
  const credsRaw = fs.readFileSync(path.join(dir, 'credentials.json'), 'utf8');
  assert.ok(!credsRaw.includes('demo-user') && !credsRaw.includes('demo-pass'));
  assert.ok(!credsRaw.includes('provider.example'));
  const creds = JSON.parse(credsRaw);
  assert.equal(creds.v, 1);
  assert.equal(creds.alg, 'aes-256-gcm');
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
  assert.equal(appinfo.version, '0.6.55');
  const names = services.services[0].commands.map((c) => c.name);
  for (const n of ['ping', 'loadPlaylist', 'getStatus', 'search', 'getChannels', 'clear'])
    assert.ok(names.includes(n), n);
  assert.ok(services.services[0].commands.every((c) => c.public === false));
  const entry = fs.readFileSync(path.join(svcRoot, 'service.js'), 'utf8');
  assert.match(entry, /require\('webos-service'\)/);
  for (const n of names) assert.ok(entry.includes("'" + n + "'"), n);
});

test('xtream: auth + live/vod/series -> templates, caps, stages, no credentials synced', async () => {
  const actions = [];
  const { server, port } = await serve((req, res) => {
    const u = new URL(req.url, 'http://x');
    const action = u.searchParams.get('action') || 'auth';
    actions.push(action);
    assert.equal(u.pathname, '/player_api.php');
    assert.equal(u.searchParams.get('username'), 'demo-user');
    const json = (v) => { res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(v)); };
    if (action === 'auth') return json({ user_info: { auth: 1, status: 'Active' } });
    if (action === 'get_live_categories') return json([{ category_id: '1', category_name: 'Finland' }]);
    if (action === 'get_live_streams') return json([
      { name: 'Finland One HD', stream_id: 101, category_id: '1',
        epg_channel_id: 'fin1', stream_icon: 'http://provider.example/logos/fin1.png' },
      { name: 'Sports One', stream_id: 202, category_id: '9' }]);
    if (action === 'get_vod_categories') return json([{ category_id: '2', category_name: 'Movies' }]);
    if (action === 'get_vod_streams') return json([
      { name: 'Movie One', stream_id: 303, category_id: '2', container_extension: 'mkv' }]);
    if (action === 'get_series_categories') return json([{ category_id: '3', category_name: 'Series' }]);
    if (action === 'get_series') return json([
      { name: 'Series One', series_id: 404, category_id: '3', cover: 'http://provider.example/c.jpg' }]);
    res.writeHead(404); res.end('{}');
  });
  try {
    const stages = [];
    const out = await xtream.loadCatalogue(
      { providerBase: `http://127.0.0.1:${port}`, username: 'demo-user', password: 'demo-pass' },
      { onStage: (st) => stages.push(st) });
    assert.deepEqual(stages, ['xtream_auth', 'xtream_live', 'xtream_vod', 'xtream_series']);
    assert.deepEqual(out.counts, { live: 2, vod: 1, series: 1 });
    assert.equal(out.channels[0].streamUrlTemplate, '/live/{username}/{password}/101.m3u8'); // HLS: webOS <video> cannot play raw .ts
    assert.equal(out.channels[0].group, 'Finland');
    assert.equal(out.channels[0].tvgId, 'fin1');
    assert.equal(out.channels[2].streamUrlTemplate, '/movie/{username}/{password}/303.mkv');
    assert.equal(out.channels[3].streamUrlTemplate, '/series/{username}/{password}/404.mp4');
    const stored = JSON.stringify(out.channels);
    assert.ok(!stored.includes('demo-user') && !stored.includes('demo-pass'));
    assert.ok(!stored.includes('127.0.0.1') && !stored.includes('provider.example'));
    assert.ok(actions.includes('get_live_streams') && actions.includes('get_series'));
  } finally { server.close(); }
});

test('xtream auth rejection + http error carry exact safe codes', async () => {
  await assert.rejects(xtream.loadCatalogue(
    { providerBase: 'http://provider.example', username: 'demo-user', password: 'demo-pass' },
    { fetchJson: async () => ({ user_info: { auth: 0 } }) }),
    (err) => err.code === 'http_status_401' && !err.message.includes('demo-pass'));
  const { server, port } = await serve((req, res) => { res.writeHead(403); res.end('no'); });
  try {
    await assert.rejects(xtream.loadCatalogue(
      { providerBase: `http://127.0.0.1:${port}`, username: 'demo-user', password: 'demo-pass' }),
      (err) => err.code === 'http_status_403' && !err.message.includes('demo-pass'));
  } finally { server.close(); }
});

test('job: xtream success skips M3U; both failing surfaces both codes', async () => {
  let synced = null;
  const job = new PlaylistJob({
    fetchXtream: async (creds, opts) => {
      opts.onStage('xtream_live', 1);
      return { channels: [{ name: 'Finland One', group: 'Finland', tvgId: '',
        streamUrlTemplate: '/live/{username}/{password}/101.ts', logoPathTemplate: '' }],
        localLogos: {}, counts: { live: 1, vod: 0, series: 0 } };
    },
    fetchText: async () => { throw new Error('M3U must not be fetched'); },
    syncCatalogue: async (a, d, t, n, hash, channels) => { synced = channels; }
  });
  const done = await job.load({
    playlistUrl: 'http://provider.example/get.php?username=demo-user&password=demo-pass',
    apiBase: 'https://kanalisto.example', deviceId: 'dev1', deviceToken: 'tok' });
  assert.equal(done.channels, 1);
  assert.ok(!JSON.stringify(synced).includes('demo-pass'));

  const failing = new PlaylistJob({
    fetchXtream: async () => { const e = new Error('x'); e.code = 'timeout'; throw e; },
    fetchText: async () => { const e = new Error('y'); e.code = 'dns'; throw e; }
  });
  await assert.rejects(failing.load({
    playlistUrl: 'http://provider.example/get.php?username=demo-user&password=demo-pass' }),
    (err) => err.code === 'timeout' &&
      err.message.includes('(timeout)') && err.message.includes('(dns)') &&
      !err.message.includes('demo-pass'));
  assert.equal(failing.snapshot().code, 'timeout');
});

test('stream proxy: HLS rewrite, segment pipe, headers, diagnostics, signature', async () => {
  const { StreamProxy } = require(path.join(svcRoot, 'lib', 'stream-proxy'));
  const seen = [];
  const { server, port } = await serve((req, res) => {
    seen.push({ url: req.url, ua: req.headers['user-agent'], referer: req.headers.referer });
    if (req.url.startsWith('/live/demo-user/demo-pass/101.m3u8')) {
      res.writeHead(302, { Location: '/hls/master.m3u8?token=abc' });
      return res.end();
    }
    if (req.url.startsWith('/hls/master.m3u8')) {
      res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
      return res.end([
        '#EXTM3U',
        '#EXT-X-KEY:METHOD=AES-128,URI="key.bin"',
        '#EXT-X-STREAM-INF:BANDWIDTH=800000',
        'variant/index.m3u8',
        ''
      ].join('\n'));
    }
    if (req.url.startsWith('/hls/variant/index.m3u8')) {
      res.writeHead(200, { 'Content-Type': 'application/x-mpegurl' });
      return res.end('#EXTM3U\n#EXTINF:6,\nseg1.ts\n#EXTINF:6,\n/abs/seg2.ts\n');
    }
    if (req.url.endsWith('seg1.ts') || req.url.endsWith('seg2.ts')) {
      res.writeHead(200, { 'Content-Type': 'video/mp2t' });
      return res.end(Buffer.from([0x47, 0x40, 0x11, 0x10]));
    }
    if (req.url.startsWith('/live/demo-user/demo-pass/202.ts')) {
      // Mislabelled HLS playlist served as TS (Xtream quirk).
      res.writeHead(200, { 'Content-Type': 'video/mp2t' });
      return res.end('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,CODECS="avc1.640028,mp4a.40.2"\nseg.ts\n');
    }
    if (req.url.startsWith('/forbidden')) { res.writeHead(403); return res.end('no'); }
    res.writeHead(404); res.end('no');
  });
  const proxy = new StreamProxy();
  try {
    const prep = await proxy.prepare(
      `http://127.0.0.1:${port}/live/demo-user/demo-pass/101.m3u8`);
    assert.match(prep.proxyUrl, /^http:\/\/127\.0\.0\.1:\d+\/p\/[a-f0-9]+\.m3u8\?u=/);
    const master = await (await fetch(prep.proxyUrl)).text();
    assert.ok(master.includes('#EXTM3U'));
    const urls = master.match(/http:\/\/127\.0\.0\.1:\d+\/p\/[^\s"]+/g);
    assert.equal(urls.length, 2); // key URI + variant, both rewritten
    assert.ok(!master.includes('demo-pass') && !master.includes('/hls/'));
    const variant = await (await fetch(urls[1])).text();
    const segUrls = variant.match(/http:\/\/127\.0\.0\.1:\d+\/p\/[^\s"]+/g);
    assert.equal(segUrls.length, 2);
    const seg = Buffer.from(await (await fetch(segUrls[0])).arrayBuffer());
    assert.deepEqual([...seg], [0x47, 0x40, 0x11, 0x10]);
    // Player-like headers reached the provider.
    assert.ok(seen.every((r) => /SmartOne/.test(r.ua)));
    assert.ok(seen.every((r) => r.referer === `http://127.0.0.1:${port}/`));
    const diag = proxy.getDiagnostics();
    assert.equal(diag.status, 200);
    assert.equal(diag.code, 'ok');
    assert.ok(!JSON.stringify(diag).includes('demo-pass'));
    // Upstream 403 -> safe diagnostic code, 502 to the player.
    const bad = await proxy.prepare(`http://127.0.0.1:${port}/forbidden.m3u8`);
    const badRes = await fetch(bad.proxyUrl);
    assert.equal(badRes.status, 502);
    assert.equal(badRes.headers.get('x-kanalisto-error'), 'http_status_403');
    assert.equal(proxy.getDiagnostics().code, 'http_status_403');
    assert.equal(proxy.getDiagnostics().status, 403);
    // Proxy TS mode + mislabelled playlist sniff/rewrite + codec diag.
    const tsPrep = await proxy.prepare(
      `http://127.0.0.1:${port}/live/demo-user/demo-pass/202.ts`, 'ts');
    const tsBody = await (await fetch(tsPrep.proxyUrl)).text();
    assert.ok(tsBody.includes('#EXTM3U'));
    assert.ok(tsBody.includes('/p/')); // segment rewritten through proxy
    assert.equal(proxy.getDiagnostics().kind, 'proxy-ts');
    assert.match(proxy.getDiagnostics().codec, /avc1/);
    assert.ok(proxy.getDiagnostics().playlists >= 1);
    // Diagnostics reset per prepare (no stale status), HEAD/OPTIONS ok.
    const fresh = await proxy.prepare(
      `http://127.0.0.1:${port}/live/demo-user/demo-pass/101.m3u8`);
    assert.equal(proxy.getDiagnostics().status, null);
    assert.equal(proxy.getDiagnostics().requests, 0);
    assert.equal(proxy.getDiagnostics().code, 'prepared');
    const head = await fetch(fresh.proxyUrl, { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.match(head.headers.get('content-type'), /mpegurl/);
    assert.ok(Number(head.headers.get('content-length')) > 0);
    const opt = await fetch(fresh.proxyUrl, { method: 'OPTIONS' });
    assert.equal(opt.status, 204);
    // Tampered signature is refused.
    const tampered = prep.proxyUrl.replace(/\/p\/[a-f0-9]+/, '/p/00000000000000000000000000000000');
    assert.equal((await fetch(tampered)).status, 403);
  } finally { proxy.stop(); server.close(); }
});

test('stream probe: user_info, variant/UA/header search, segment verify, cache', async () => {
  const { StreamProbe, transformUrl, parseStreamUrl } =
    require(path.join(svcRoot, 'lib', 'stream-probe'));
  const seen = [];
  const { server, port } = await serve((req, res) => {
    seen.push({ url: req.url, ua: req.headers['user-agent'],
      referer: req.headers.referer || null });
    const ua = req.headers['user-agent'] || '';
    if (req.url.startsWith('/player_api.php')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ user_info: {
        auth: 1, status: 'Active', allowed_output_formats: ['ts'],
        max_connections: '1', active_cons: '0', username: 'demo-user' } }));
    }
    // Playlist answers but its segment 403s: must NOT count as working.
    if (req.url === '/live/demo-user/demo-pass/101.m3u8') {
      res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
      return res.end('#EXTM3U\n#EXTINF:6,\nseg.ts\n');
    }
    if (req.url.endsWith('/seg.ts')) { res.writeHead(403); return res.end('no'); }
    // TS only for VLC UA with minimal headers (no Referer gate pass).
    if (req.url === '/live/demo-user/demo-pass/101.ts' &&
        /^VLC\//.test(ua) && !req.headers.referer) {
      res.writeHead(200, { 'Content-Type': 'video/mp2t' });
      const ts = Buffer.alloc(376); ts[0] = 0x47; ts[188] = 0x47;
      return res.end(ts);
    }
    res.writeHead(403, { 'Content-Type': 'text/html' });
    res.end('<html>blocked</html>');
  });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kanalisto-probe-'));
  process.env.KANALISTO_SERVICE_DATA = dir;
  try {
    const probe = new StreamProbe({ store: new Store(), timeoutMs: 2000 });
    const url = `http://127.0.0.1:${port}/live/demo-user/demo-pass/101.m3u8`;
    const out = await probe.probe(url);
    assert.deepEqual(out.userInfo, { auth: true, status: 'Active',
      allowedOutputFormats: ['ts'], maxConnections: 1, activeCons: 0 });
    assert.ok(out.profile, 'working combo found');
    assert.equal(out.profile.ext, '.ts');
    assert.equal(out.profile.uaId, 'vlc');
    assert.equal(out.profile.headerProfile, 'minimal');
    assert.equal(out.profile.pathStyle, 'live');
    assert.equal(out.profile.kind, 'ts');
    // Playlist-with-dead-segment was tried and rejected with segment diag.
    const pl = out.attempts.find((a) => a.kind === 'playlist');
    assert.ok(pl && pl.segmentStatus === 403, JSON.stringify(out.attempts));
    // Safe diagnostics: no credentials/host anywhere.
    const diagJson = JSON.stringify(out.attempts) + JSON.stringify(out.profile);
    assert.ok(!diagJson.includes('demo-user') && !diagJson.includes('demo-pass'));
    assert.ok(!diagJson.includes('127.0.0.1'));
    // Cached: second probe makes no provider requests, transforms IDs.
    const before = seen.length;
    const again = await probe.probe(url);
    assert.equal(again.cached, true);
    assert.equal(seen.length, before);
    assert.equal(transformUrl(
      `http://127.0.0.1:${port}/live/demo-user/demo-pass/202.m3u8`, again.profile),
      `http://127.0.0.1:${port}/live/demo-user/demo-pass/202.ts`);
    assert.equal(parseStreamUrl(url).streamId, '101');
    // Cache file holds no credentials/host.
    const cacheFile = fs.readFileSync(path.join(dir, 'stream-profile.json'), 'utf8');
    assert.ok(!cacheFile.includes('demo-pass') && !cacheFile.includes('127.0.0.1'));
  } finally { server.close(); delete process.env.KANALISTO_SERVICE_DATA; }
});

test('stream proxy: profile UA/headers applied, attempt history retained', async () => {
  const { StreamProxy } = require(path.join(svcRoot, 'lib', 'stream-proxy'));
  const seen = [];
  const { server, port } = await serve((req, res) => {
    seen.push({ ua: req.headers['user-agent'], referer: req.headers.referer || null });
    if (req.url.includes('/101.')) {
      res.writeHead(200, { 'Content-Type': 'video/mp2t' });
      const ts = Buffer.alloc(376); ts[0] = 0x47; ts[188] = 0x47;
      return res.end(ts);
    }
    res.writeHead(403); res.end('no');
  });
  const proxy = new StreamProxy();
  try {
    const profile = { uaId: 'vlc', headerProfile: 'minimal' };
    const bad = await proxy.prepare(
      `http://127.0.0.1:${port}/live/demo-user/demo-pass/999.ts`, 'ts', profile);
    assert.equal((await fetch(bad.proxyUrl)).status, 502);
    const good = await proxy.prepare(
      `http://127.0.0.1:${port}/live/demo-user/demo-pass/101.ts`, 'ts', profile);
    assert.equal((await fetch(good.proxyUrl)).status, 200);
    assert.ok(seen.every((r) => /^VLC\//.test(r.ua) && r.referer === null));
    const diag = proxy.getDiagnostics();
    assert.equal(diag.ua, 'vlc');
    assert.equal(diag.headers, 'minimal');
    // Both attempt results retained across prepares, safe fields only.
    assert.equal(diag.attempts.length, 2);
    assert.equal(diag.attempts[0].code, 'http_status_403');
    assert.equal(diag.attempts[0].status, 403);
    assert.equal(diag.attempts[1].code, 'ok');
    assert.ok(!JSON.stringify(diag).includes('demo-pass'));
  } finally { proxy.stop(); server.close(); }
});

test('0.6.5 xtream: object-shaped vod/series, kind/posters, vod error surfaced', async () => {
  const out = await xtream.loadCatalogue(
    { providerBase: 'http://provider.example', username: 'demo-user', password: 'demo-pass' },
    { fetchJson: async (url) => {
      const action = new URL(url).searchParams.get('action') || 'auth';
      if (action === 'auth') return { user_info: { auth: 1 } };
      if (action === 'get_live_categories') return [{ category_id: '1', category_name: 'Finland' }];
      if (action === 'get_live_streams') return [{ name: 'Finland One', stream_id: 1, category_id: '1' }];
      if (action === 'get_vod_categories') return { 2: { category_id: '2', category_name: 'Action' } };
      if (action === 'get_vod_streams') return { 9: { name: 'Movie One (2024)', stream_id: 9, category_id: '2', container_extension: 'mkv', stream_icon: 'http://cdn.example/p.jpg' } };
      if (action === 'get_series_categories') return [{ category_id: '3', category_name: 'Drama' }];
      if (action === 'get_series') return { 7: { name: 'Series One', series_id: 7, category_id: '3', cover_big: 'http://cdn.example/s.jpg' } };
      return [];
    } });
  assert.deepEqual(out.counts, { live: 1, vod: 1, series: 1 });
  assert.equal(out.channels[1].kind, 'movie');
  assert.equal(out.channels[2].kind, 'series');
  assert.equal(out.channels[2].refId, '7');
  assert.ok(Object.values(out.localLogos).some((u) => u.includes('cdn.example/s.jpg')));
  assert.ok(!JSON.stringify(out.channels).includes('demo-pass'));
});

test('0.6.5 get_series_info episodes -> templates, no credentials', async () => {
  const result = await xtream.getSeriesInfo(
    { providerBase: 'http://provider.example', username: 'demo-user', password: 'demo-pass' }, 7,
    { fetchJson: async (url) => {
      assert.ok(url.includes('action=get_series_info'));
      assert.ok(url.includes('series_id=7'));
      return { episodes: { 1: [
        { id: 71, episode_num: 1, title: 'Pilot', container_extension: 'mkv' },
        { id: 72, episode_num: 2, title: 'Next', container_extension: 'mp4' }] } };
    } });
  assert.equal(result.episodes.length, 2);
  assert.equal(result.episodes[0].streamUrlTemplate, '/series/{username}/{password}/71.mkv');
  assert.ok(!JSON.stringify(result).includes('demo-pass'));
});

test('0.6.7 VOD whole-list too_large -> per-category fallback, errors surfaced', async () => {
  const seen = [];
  const out = await xtream.loadCatalogue(
    { providerBase: 'http://provider.example', username: 'demo-user', password: 'demo-pass' },
    { fetchJson: async (url) => {
      const u = new URL(url); const action = u.searchParams.get('action') || 'auth';
      const cat = u.searchParams.get('category_id');
      seen.push(action + (cat ? ':' + cat : ''));
      if (action === 'auth') return { user_info: { auth: 1 } };
      if (action === 'get_live_categories') return [{ category_id: '1', category_name: 'Finland' }];
      if (action === 'get_live_streams') return [{ name: 'Finland One', stream_id: 1, category_id: '1' }];
      if (action === 'get_vod_categories') return [
        { category_id: '2', category_name: 'Action' },
        { category_id: '3', category_name: 'Drama' }];
      if (action === 'get_vod_streams' && !cat) {
        const e = new Error('too big'); e.code = 'too_large'; throw e;
      }
      if (action === 'get_vod_streams') return [
        { name: 'Movie ' + cat, stream_id: 10 + Number(cat), category_id: cat, container_extension: 'mp4' }];
      if (action === 'get_series_categories') return [];
      if (action === 'get_series') return [];
      return [];
    } });
  assert.equal(out.counts.vod, 2);
  assert.equal(out.errors.vod, undefined);
  assert.equal(out.errors.series, 'empty');
  assert.ok(seen.includes('get_vod_streams:2'));
  assert.ok(seen.includes('get_vod_streams:3'));
  assert.ok(!JSON.stringify(out.channels).includes('demo-pass'));
});

test('0.6.7 job snapshot carries counts + provider errors', () => {
  const { PlaylistJob } = require('../com.kanalisto.app.service/lib/job');
  const job = new PlaylistJob({});
  job.emit({ status: 'done', stage: 'done', channels: 3,
    counts: { live: 1, vod: 0, series: 2 }, errors: { vod: 'too_large' } });
  assert.deepEqual(job.snapshot().counts, { live: 1, vod: 0, series: 2 });
  assert.equal(job.snapshot().errors.vod, 'too_large');
});

test('0.6.7 series probe: scheme/UA/ext search, Range sample, vod cache separate', async () => {
  const { StreamProbe, transformUrl } =
    require(path.join(svcRoot, 'lib', 'stream-probe'));
  const seen = [];
  const { server, port } = await serve((req, res) => {
    seen.push({ url: req.url, ua: req.headers['user-agent'], range: req.headers.range || null });
    if (req.url.startsWith('/player_api.php')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ user_info: { auth: 1, status: 'Active',
        allowed_output_formats: ['ts'], max_connections: '1', active_cons: '0' } }));
    }
    // Episode only as .mkv for VLC (declared .mp4 403s).
    if (req.url === '/series/demo-user/demo-pass/71.mkv' &&
        /^VLC\//.test(req.headers['user-agent'] || '')) {
      const mkv = Buffer.alloc(64); mkv[0] = 0x1a; mkv[1] = 0x45; mkv[2] = 0xdf; mkv[3] = 0xa3;
      res.writeHead(206, { 'Content-Type': 'video/x-matroska',
        'Content-Range': 'bytes 0-63/1000' });
      return res.end(mkv);
    }
    res.writeHead(403, { 'Content-Type': 'text/html' }); res.end('<html>no</html>');
  });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kanalisto-vodprobe-'));
  process.env.KANALISTO_SERVICE_DATA = dir;
  try {
    const probe = new StreamProbe({ store: new Store(), timeoutMs: 2000 });
    const url = `http://127.0.0.1:${port}/series/demo-user/demo-pass/71.mp4`;
    const out = await probe.probe(url);
    assert.ok(out.profile, JSON.stringify(out.attempts));
    assert.equal(out.profile.ext, '.mkv');
    assert.equal(out.profile.uaId, 'vlc');
    assert.equal(out.profile.streamKind, 'series');
    assert.equal(out.profile.origExt, '.mp4');
    assert.ok(seen.some((r) => r.range && r.range.startsWith('bytes=0-')));
    assert.ok(!JSON.stringify(out).includes('demo-pass'));
    // Transform applies ext only to same declared container.
    assert.equal(transformUrl(url, out.profile),
      `http://127.0.0.1:${port}/series/demo-user/demo-pass/71.mkv`);
    assert.equal(transformUrl(
      `http://127.0.0.1:${port}/series/demo-user/demo-pass/72.avi`, out.profile),
      `http://127.0.0.1:${port}/series/demo-user/demo-pass/72.avi`);
    // Live profile must not poison VOD cache (separate key). The cache
    // file is an encrypted envelope; read it back through the store.
    const cacheRaw = fs.readFileSync(path.join(dir, 'stream-profile.json'), 'utf8');
    assert.equal(JSON.parse(cacheRaw).alg, 'aes-256-gcm');
    assert.ok(!cacheRaw.includes('demo-pass'));
    const cache = new Store().readJson('stream-profile.json');
    assert.ok(Object.keys(cache).some((k) => k.endsWith(':vod')));
    assert.ok(!Object.keys(cache).some((k) => k.endsWith(':live')));
  } finally { server.close(); delete process.env.KANALISTO_SERVICE_DATA; }
});

test('0.6.7 proxy file: Range passthrough, proxy-file kind, HEAD', async () => {
  const { StreamProxy } = require(path.join(svcRoot, 'lib', 'stream-proxy'));
  const body = Buffer.alloc(1000); body[4] = 0x66; // ftyp-ish
  body.write('ftyp', 4, 'ascii');
  const { server, port } = await serve((req, res) => {
    const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
    if (m) {
      const start = +m[1], end = m[2] ? +m[2] : body.length - 1;
      res.writeHead(206, { 'Content-Type': 'application/octet-stream',
        'Content-Range': `bytes ${start}-${end}/${body.length}`,
        'Content-Length': end - start + 1, 'Accept-Ranges': 'bytes' });
      return res.end(body.subarray(start, end + 1));
    }
    res.writeHead(200, { 'Content-Type': 'application/octet-stream',
      'Content-Length': body.length });
    res.end(body);
  });
  const proxy = new StreamProxy();
  try {
    const prep = await proxy.prepare(
      `http://127.0.0.1:${port}/series/demo-user/demo-pass/71.mp4`, 'file');
    assert.equal(proxy.getDiagnostics().kind, 'proxy-file');
    const ranged = await fetch(prep.proxyUrl, { headers: { Range: 'bytes=100-199' } });
    assert.equal(ranged.status, 206);
    assert.equal(ranged.headers.get('content-range'), 'bytes 100-199/1000');
    assert.equal(ranged.headers.get('content-type'), 'video/mp4');
    assert.equal((await ranged.arrayBuffer()).byteLength, 100);
    assert.equal(proxy.getDiagnostics().kind, 'proxy-file');
    assert.ok(proxy.getDiagnostics().requests >= 1);
    const head = await fetch(prep.proxyUrl, { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.ok(!JSON.stringify(proxy.getDiagnostics()).includes('demo-pass'));
  } finally { proxy.stop(); server.close(); }
});

test('0.6.24 proxy movie file: Range 206 passthrough, identity, HEAD', async () => {
  const { StreamProxy } = require(path.join(svcRoot, 'lib', 'stream-proxy'));
  const body = Buffer.alloc(100000, 7);
  const seen = [];
  const { server, port } = await serve((req, res) => {
    seen.push({ method: req.method, range: req.headers.range || null,
      encoding: req.headers['accept-encoding'] || null });
    const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
    if (m) {
      const start = Number(m[1]);
      const end = m[2] ? Math.min(Number(m[2]), body.length - 1)
        : body.length - 1;
      res.writeHead(206, { 'Content-Type': 'video/mp4',
        'Content-Range': `bytes ${start}-${end}/${body.length}`,
        'Content-Length': end - start + 1, 'Accept-Ranges': 'bytes' });
      return res.end(req.method === 'HEAD' ? undefined
        : body.subarray(start, end + 1));
    }
    res.writeHead(200, { 'Content-Type': 'video/mp4',
      'Content-Length': body.length, 'Accept-Ranges': 'bytes' });
    return res.end(req.method === 'HEAD' ? undefined : body);
  });
  const proxy = new StreamProxy();
  try {
    const prep = await proxy.prepare(
      `http://127.0.0.1:${port}/movie/demo-user/demo-pass/9.mp4`, 'file');
    const ranged = await fetch(prep.proxyUrl,
      { headers: { Range: 'bytes=50000-59999' } });
    assert.equal(ranged.status, 206);
    assert.equal(ranged.headers.get('content-range'),
      'bytes 50000-59999/100000');
    assert.equal(ranged.headers.get('accept-ranges'), 'bytes');
    assert.equal((await ranged.arrayBuffer()).byteLength, 10000);
    const head = await fetch(prep.proxyUrl, { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(head.headers.get('content-length'), '100000');
    assert.ok(seen.every((r) => r.encoding === 'identity'));
    assert.ok(seen.some((r) => r.method === 'HEAD'));
    assert.ok(!JSON.stringify(proxy.getDiagnostics()).includes('demo-pass'));
  } finally { proxy.stop(); server.close(); }
});
