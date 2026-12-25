'use strict';
// Browser-only playlist add: backend transient fetch (SSRF-hardened),
// metadata-only storage, credentials encrypted to the TV, plaintext
// discarded and never logged. Fake provider/credentials only.
const test = require('node:test');
const assert = require('node:assert/strict');
const { webcrypto } = require('node:crypto');
const { buildServer } = require('../server');
const { SafePlaylistFetcher, isPublicIp } = require('../src/services/safe-playlist-fetcher');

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
      transport: async (url, addresses) => {
        calls.push({ url: url.toString(), addresses });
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
