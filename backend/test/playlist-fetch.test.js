'use strict';
// Browser-only playlist add: backend transient fetch (SSRF-hardened),
// metadata-only storage, credentials encrypted to the TV, plaintext
// discarded and never logged. Fake provider/credentials only.
const test = require('node:test');
const assert = require('node:assert/strict');
const { webcrypto } = require('node:crypto');
const http = require('node:http');
const zlib = require('node:zlib');
const { buildServer } = require('../server');
const {
  SafePlaylistFetcher, isPublicIp, playlistUrlVariants, pinnedTransport,
  MAX_BYTES, TIMEOUT_MS,
} = require('../src/services/safe-playlist-fetcher');

const subtle = webcrypto.subtle;
const dec = new TextDecoder();
const fromB64url = (s) => Buffer.from(s, 'base64url');
const SECRET_URL = 'https://provider.invalid/get.php?username=fake-user-9&password=fake-pass-9&type=m3u_plus';
const M3U = [
  '#EXTM3U',
  '#EXTINF:-1 tvg-id="fi1" tvg-logo="https://provider.invalid/logo1.png" group-title="Finland",Finland One',
  'https://provider.invalid/live/fake-user-9/fake-pass-9/1.m3u8',
  '#EXTINF:-1 tvg-id="sp1" group-title="Sports",Sports One',
  'https://provider.invalid/live/fake-user-9/fake-pass-9/2.m3u8',
].join('\n');

function fakeFetcher({ body = M3U, status = 200, headers = { 'content-type': 'audio/x-mpegurl' } } = {}) {
  const calls = [];
  return {
    calls,
    fetcher: new SafePlaylistFetcher({
      lookup: async () => [{ address: '93.184.216.34', family: 4 }],
      transport: async (url, addresses, opts) => {
        calls.push({ url: url.toString(), addresses, headers: opts && opts.headers });
        return { status, headers, body: Buffer.from(body) };
      },
    }),
  };
}

async function keypair(kind) {
  if (kind === 'EC') {
    const pair = await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveKey']);
    return { pair, publicJwk: await subtle.exportKey('jwk', pair.publicKey) };
  }
  const pair = await subtle.generateKey(
    { name: 'RSA-OAEP', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true, ['wrapKey', 'unwrapKey']);
  return { pair, publicJwk: await subtle.exportKey('jwk', pair.publicKey) };
}

async function decryptOnTv(privateKey, relay) {
  let aesKey;
  if (relay.algorithm.startsWith('RSA')) {
    aesKey = await subtle.unwrapKey('raw', fromB64url(relay.wrappedKey), privateKey,
      { name: 'RSA-OAEP' }, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
  } else {
    const ephPub = await subtle.importKey('jwk', relay.ephemeralPublicKeyJwk,
      { name: 'ECDH', namedCurve: 'P-256' }, false, []);
    aesKey = await subtle.deriveKey({ name: 'ECDH', public: ephPub }, privateKey,
      { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
  }
  const plain = await subtle.decrypt(
    { name: 'AES-GCM', iv: fromB64url(relay.iv) }, aesKey, fromB64url(relay.ciphertext));
  return JSON.parse(dec.decode(plain));
}

async function pairedApp(kind, fetcherOpts) {
  const { fetcher, calls } = fakeFetcher(fetcherOpts);
  const app = buildServer({
    passwordParams: { N: 1024, r: 8, p: 1 },
    playlistFetcher: fetcher,
  });
  const { pair, publicJwk } = await keypair(kind);
  const tv = app.pairingService.createPairing(
    { deviceName: 'LG TV', platform: 'webos', publicKeyJwk: publicJwk });
  const { user, token } = await app.authService.register(
    { email: 'owner@example.fi', password: 'correct horse battery' }, { sourceKey: 'test' });
  app.pairingService.claimPairing(tv.pairingCode, { userId: user.id, sourceKey: 'test' });
  // Mandatory 2FA: complete setup so playlist/fetch routes unblock.
  const totpSetup = app.authService.setupTotp(user.id);
  app.authService.confirmTotp(user.id,
    require('../src/totp').codeAt(totpSetup.secret, Date.now()));
  return { app, pair, tv, user, token, calls };
}

test('SSRF: non-public IPs are blocked (v4, v6, mapped, metadata)', () => {
  for (const ip of [
    '127.0.0.1', '10.0.0.5', '172.16.1.1', '192.168.1.1', '169.254.169.254',
    '100.64.1.1', '0.0.0.0', '224.0.0.1', '192.0.2.1', '198.51.100.1',
    '::1', '::', 'fe80::1', 'fc00::1', 'fd12::1', 'ff02::1', '2001:db8::1',
    '::ffff:127.0.0.1', '::ffff:10.0.0.1', '64:ff9b::a9fe:a9fe', '2002:7f00:1::1',
  ]) assert.equal(isPublicIp(ip), false, ip);
  for (const ip of ['93.184.216.34', '8.8.8.8', '2606:4700:4700::1111', '::ffff:8.8.8.8']) {
    assert.equal(isPublicIp(ip), true, ip);
  }
});

test('SSRF: scheme, localhost names, private DNS answers, mixed answers blocked', async () => {
  const transport = async () => { throw new Error('transport must not run'); };
  const pub = async () => [{ address: '93.184.216.34', family: 4 }];
  for (const url of [
    'file:///etc/passwd', 'ftp://provider.invalid/x.m3u', 'gopher://provider.invalid/',
    'https://localhost/get.php', 'https://nas.local/get.php', 'https://db.internal/get.php',
    'https://127.0.0.1/get.php', 'https://[::1]/get.php', 'https://169.254.169.254/latest/meta-data/',
  ]) {
    const f = new SafePlaylistFetcher({ lookup: pub, transport });
    await assert.rejects(() => f.fetch(url), (e) => e.status === 400 && !e.message.includes('127'), url);
  }
  const privateDns = new SafePlaylistFetcher({
    lookup: async () => [{ address: '192.168.0.10', family: 4 }], transport,
  });
  await assert.rejects(() => privateDns.fetch(SECRET_URL), /non-public/);
  const mixedDns = new SafePlaylistFetcher({
    lookup: async () => [
      { address: '93.184.216.34', family: 4 },
      { address: '10.0.0.1', family: 4 },
    ],
    transport,
  });
  await assert.rejects(() => mixedDns.fetch(SECRET_URL), /non-public/);
});

test('SSRF: redirects revalidated per hop, hop limit, size and type caps', async () => {
  const lookup = async (host) => host === 'evil.invalid'
    ? [{ address: '127.0.0.1', family: 4 }]
    : [{ address: '93.184.216.34', family: 4 }];
  const toPrivate = new SafePlaylistFetcher({
    lookup,
    transport: async () => ({ status: 302, headers: { location: 'https://evil.invalid/x' }, body: Buffer.alloc(0) }),
  });
  await assert.rejects(() => toPrivate.fetch(SECRET_URL), /non-public/);

  let hops = 0;
  const loop = new SafePlaylistFetcher({
    lookup,
    transport: async () => { hops++; return { status: 302, headers: { location: '/again' }, body: Buffer.alloc(0) }; },
  });
  await assert.rejects(() => loop.fetch(SECRET_URL), /Could not download/);
  assert.equal(hops, 4); // initial + 3 redirects

  const big = new SafePlaylistFetcher({
    lookup, maxBytes: 10,
    transport: async () => ({ status: 200, headers: {}, body: Buffer.from(M3U) }),
  });
  await assert.rejects(() => big.fetch(SECRET_URL), (e) => e.status === 413);

  const html = new SafePlaylistFetcher({
    lookup,
    transport: async () => ({
      status: 200, headers: { 'content-type': 'text/html' }, body: Buffer.from('<html>nope</html>'),
    }),
  });
  await assert.rejects(() => html.fetch(SECRET_URL), (e) => e.status === 415);
});

for (const kind of ['RSA', 'EC']) {
  test(`backend fetch (${kind}): metadata stored, relay ciphertext decrypts on TV, no plaintext anywhere`, async () => {
    const { app, pair, tv, user, calls } = await pairedApp(kind);
    const logs = [];
    const origLog = console.log; const origError = console.error; const origWarn = console.warn;
    console.log = console.error = console.warn = (...a) => logs.push(a.join(' '));
    let added;
    try {
      added = await app.onboardingService.addPlaylistFromUrl(
        tv.deviceId, user.id, { playlistUrl: SECRET_URL }, { sourceKey: 'test' });
    } finally {
      console.log = origLog; console.error = origError; console.warn = origWarn;
    }
    assert.equal(added.mode, 'backend-fetch');
    assert.equal(added.catalogue.channelCount, 2);
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].addresses, [{ address: '93.184.216.34', family: 4 }]);

    const stored = JSON.stringify({
      relays: app.relayRepository.snapshot(),
      catalogue: app.catalogueService.get(added.catalogue.id),
      device: app.deviceRepository.getDevice(tv.deviceId),
      result: added,
      logs,
    });
    for (const secret of ['fake-user-9', 'fake-pass-9', 'provider.invalid', 'get.php']) {
      assert.ok(!stored.includes(secret), `leaked ${secret}`);
    }
    const page = app.onboardingService.deviceCatalogue(tv.deviceId, {});
    assert.equal(page.channels[0].streamUrlTemplate, '/live/{username}/{password}/1.m3u8');
    assert.equal(page.channels[0].logoPathTemplate, '/logo1.png');

    const relay = app.credentialRelayService.fetch(tv.deviceId);
    assert.deepEqual(await decryptOnTv(pair.privateKey, relay), {
      providerBase: 'https://provider.invalid',
      username: 'fake-user-9',
      password: 'fake-pass-9',
    });
  });
}

test('backend fetch: provider failure is generic, rate limit, ownership enforced', async () => {
  const { app, tv, user } = await pairedApp('RSA', { status: 500, body: 'boom provider.invalid fake-pass-9' });
  await assert.rejects(
    () => app.onboardingService.addPlaylistFromUrl(tv.deviceId, user.id, { playlistUrl: SECRET_URL }),
    (e) => !e.message.includes('provider.invalid') && !e.message.includes('fake-pass-9'));
  await assert.rejects(
    () => app.onboardingService.addPlaylistFromUrl(tv.deviceId, 'someone-else', { playlistUrl: SECRET_URL }),
    (e) => e.status === 404);

  const ok = await pairedApp('RSA');
  for (let i = 0; i < 10; i++) {
    await ok.app.onboardingService.addPlaylistFromUrl(
      ok.tv.deviceId, ok.user.id, { playlistUrl: SECRET_URL }, { sourceKey: 'rl' });
  }
  await assert.rejects(
    () => ok.app.onboardingService.addPlaylistFromUrl(
      ok.tv.deviceId, ok.user.id, { playlistUrl: SECRET_URL }, { sourceKey: 'rl' }),
    (e) => e.status === 429);
});

test('HTTP: playlist/fetch requires session owner, returns catalogue summary only', async () => {
  const { app, tv, token } = await pairedApp('RSA');
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  try {
    const anon = await fetch(`${base}/devices/${tv.deviceId}/playlist/fetch`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ playlistUrl: SECRET_URL }),
    });
    assert.equal(anon.status, 401);
    const res = await fetch(`${base}/devices/${tv.deviceId}/playlist/fetch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ playlistUrl: SECRET_URL }),
    });
    assert.equal(res.status, 201);
    const body = await res.text();
    assert.ok(!body.includes('fake-pass-9') && !body.includes('provider.invalid'));
    assert.equal(JSON.parse(body).catalogue.channelCount, 2);
  } finally {
    await new Promise((resolve) => app.server.close(resolve));
  }
});

test('diagnostic codes: dns, tls, http_status_403, timeout, too_large, bad_content, redirect_blocked', async () => {
  assert.equal(MAX_BYTES, 64 * 1024 * 1024);
  assert.equal(TIMEOUT_MS, 60 * 1000);
  const pub = async () => [{ address: '93.184.216.34', family: 4 }];
  const okTransport = async () => ({ status: 200, headers: {}, body: Buffer.from(M3U) });
  const codeOf = async (fetcher, url = SECRET_URL) => {
    try { await fetcher.fetch(url); } catch (e) {
      assert.ok(!e.message.includes('provider.invalid') && !e.message.includes('fake-pass-9'));
      return e.code;
    }
    throw new Error('expected failure');
  };
  assert.equal(await codeOf(new SafePlaylistFetcher({
    lookup: async () => { throw Object.assign(new Error('getaddrinfo ENOTFOUND x'), { code: 'ENOTFOUND' }); },
    transport: okTransport,
  })), 'dns');
  assert.equal(await codeOf(new SafePlaylistFetcher({
    lookup: pub,
    transport: async () => { throw Object.assign(new Error('cert'), { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' }); },
  })), 'tls');
  assert.equal(await codeOf(new SafePlaylistFetcher({
    lookup: pub,
    transport: async () => ({ status: 403, headers: {}, body: Buffer.from('denied') }),
  })), 'http_status_403');
  let timeoutCalls = 0;
  assert.equal(await codeOf(new SafePlaylistFetcher({
    lookup: pub,
    transport: async () => { timeoutCalls++; throw Object.assign(new Error('t'), { code: 'ETIMEDOUT' }); },
  })), 'timeout');
  assert.equal(timeoutCalls, 1, 'timeout is not retried');
  assert.equal(await codeOf(new SafePlaylistFetcher({
    lookup: pub, maxBytes: 10, transport: okTransport,
  })), 'too_large');
  assert.equal(await codeOf(new SafePlaylistFetcher({
    lookup: pub,
    transport: async () => ({ status: 200, headers: { 'content-type': 'text/html' }, body: Buffer.from('<html>challenge</html>') }),
  })), 'bad_content');
  assert.equal(await codeOf(new SafePlaylistFetcher({
    lookup: async (host) => host === 'evil.invalid'
      ? [{ address: '127.0.0.1', family: 4 }] : pub(),
    transport: async () => ({ status: 302, headers: { location: 'https://evil.invalid/x' }, body: Buffer.alloc(0) }),
  })), 'redirect_blocked');
});

test('retry variants: Xtream m3u_plus/output=ts preserves credentials, scheme flip, browser headers', async () => {
  const variants = playlistUrlVariants(new URL(SECRET_URL)).map((u) => u.toString());
  assert.equal(variants.length, 3);
  const xtream = new URL(variants[1]);
  assert.equal(xtream.searchParams.get('type'), 'm3u_plus');
  assert.equal(xtream.searchParams.get('output'), 'ts');
  assert.equal(xtream.searchParams.get('username'), 'fake-user-9');
  assert.equal(xtream.searchParams.get('password'), 'fake-pass-9');
  assert.equal(new URL(variants[2]).protocol, 'http:');

  const pub = async () => [{ address: '93.184.216.34', family: 4 }];
  const seen = [];
  const fetcher = new SafePlaylistFetcher({
    lookup: pub,
    transport: async (url, addresses, opts) => {
      seen.push({ url: url.toString(), headers: opts.headers });
      return seen.length === 1
        ? { status: 403, headers: {}, body: Buffer.from('denied') }
        : { status: 200, headers: { 'content-type': 'application/octet-stream' }, body: Buffer.from(M3U) };
    },
  });
  const { text } = await fetcher.fetch(SECRET_URL);
  assert.ok(text.includes('#EXTINF'));
  assert.equal(seen.length, 2, 'succeeded on Xtream variant');
  assert.match(seen[0].headers['User-Agent'], /Mozilla\/5\.0.*Chrome/);
  assert.match(seen[0].headers.Accept, /application\/x-mpegurl/);
  assert.match(seen[0].headers['Accept-Encoding'], /gzip.*br/);

  // TLS failure on https variants falls through to the http variant.
  const schemes = [];
  const tlsFetcher = new SafePlaylistFetcher({
    lookup: pub,
    transport: async (url) => {
      schemes.push(url.protocol);
      if (url.protocol === 'https:') {
        throw Object.assign(new Error('tls'), { code: 'ERR_TLS_CERT_ALTNAME_INVALID' });
      }
      return { status: 200, headers: { 'content-type': 'text/plain' }, body: Buffer.from(M3U) };
    },
  });
  await tlsFetcher.fetch(SECRET_URL);
  assert.deepEqual(schemes, ['https:', 'https:', 'http:']);
});

test('accepted content types and mislabelled playlist bodies', async () => {
  const pub = async () => [{ address: '93.184.216.34', family: 4 }];
  for (const type of ['application/octet-stream', 'text/plain', 'application/x-mpegurl', 'text/html']) {
    const fetcher = new SafePlaylistFetcher({
      lookup: pub,
      transport: async () => ({ status: 200, headers: { 'content-type': type }, body: Buffer.from(M3U) }),
    });
    assert.ok((await fetcher.fetch(SECRET_URL)).text.includes('#EXTINF'), type);
  }
});

test('transport decodes gzip, deflate and brotli bodies', async () => {
  const encoders = {
    gzip: () => zlib.gzipSync(M3U),
    deflate: () => zlib.deflateSync(M3U),
    br: () => zlib.brotliCompressSync(M3U),
  };
  for (const [encoding, encode] of Object.entries(encoders)) {
    const server = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/x-mpegurl', 'Content-Encoding': encoding });
      res.end(encode());
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const url = new URL(`http://127.0.0.1:${server.address().port}/get.php`);
      const res = await pinnedTransport(url, [{ address: '127.0.0.1', family: 4 }],
        { timeoutMs: 5000, maxBytes: MAX_BYTES });
      assert.equal(res.body.toString('utf8'), M3U, encoding);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  }
});

test('HTTP: fetch failure returns safe errorCode only, no host/credentials', async () => {
  const { app, tv, token } = await pairedApp('RSA', { status: 403, body: 'denied provider.invalid fake-pass-9' });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  try {
    const res = await fetch(`${base}/devices/${tv.deviceId}/playlist/fetch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ playlistUrl: SECRET_URL }),
    });
    const body = await res.text();
    assert.equal(JSON.parse(body).errorCode, 'http_status_403');
    assert.ok(!body.includes('provider.invalid') && !body.includes('fake-pass-9'));
  } finally {
    await new Promise((resolve) => app.server.close(resolve));
  }
});
