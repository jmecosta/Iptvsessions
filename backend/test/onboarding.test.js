'use strict';
// Phone-first onboarding: TV pairing code + public key, phone adds playlist
// as ciphertext only (tv-fetch / encrypted-import), TV decrypts locally.
// Zero backend catalogue metadata. Fake credentials only.
const test = require('node:test');
const assert = require('node:assert/strict');
const { webcrypto } = require('node:crypto');
const { buildServer } = require('../server');
const { mintSession, sessionFor } = require('./passwordless-helper');
const { enableTotp } = require('./totp-helper');

const subtle = webcrypto.subtle;
const enc = new TextEncoder();
const dec = new TextDecoder();
const b64url = (buf) => Buffer.from(buf).toString('base64url');
const fromB64url = (s) => Buffer.from(s, 'base64url');
const FAKE = { providerBase: 'https://provider.invalid:8080', username: 'fake-user-1', password: 'fake-pass-1' };
const CHANNELS = [
  { name: 'Finland One', group: 'Finland', tvgId: 'fi1', streamUrlTemplate: '/live/{username}/{password}/1.m3u8' },
  { name: 'Sports One', group: 'Sports', tvgId: 'sp1', streamUrlTemplate: '/live/{username}/{password}/2.m3u8' },
];
const IMPORT = { channels: CHANNELS, credentials: FAKE };

async function rsaKeypair() {
  const pair = await subtle.generateKey(
    { name: 'RSA-OAEP', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true, ['wrapKey', 'unwrapKey']);
  return { pair, publicJwk: await subtle.exportKey('jwk', pair.publicKey) };
}

// Phone-side hybrid encryption, mirroring apps/*/js/crypto-relay.js.
async function encryptForTv(publicJwk, payload) {
  const aesKey = await subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt']);
  const iv = webcrypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await subtle.encrypt({ name: 'AES-GCM', iv }, aesKey, enc.encode(JSON.stringify(payload)));
  if (publicJwk.kty === 'RSA') {
    const pub = await subtle.importKey('jwk', publicJwk, { name: 'RSA-OAEP', hash: 'SHA-256' }, false, ['wrapKey']);
    const wrappedKey = await subtle.wrapKey('raw', aesKey, pub, { name: 'RSA-OAEP' });
    return { algorithm: 'RSA-OAEP-256+A256GCM', wrappedKey: b64url(wrappedKey), iv: b64url(iv), ciphertext: b64url(ciphertext) };
  }
  const eph = await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveKey']);
  const tvPub = await subtle.importKey('jwk', publicJwk, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = await subtle.deriveKey({ name: 'ECDH', public: tvPub }, eph.privateKey,
    { name: 'AES-GCM', length: 256 }, false, ['encrypt']);
  const ct = await subtle.encrypt({ name: 'AES-GCM', iv }, shared, enc.encode(JSON.stringify(payload)));
  return {
    algorithm: 'ECDH-ES+A256GCM',
    ephemeralPublicKeyJwk: await subtle.exportKey('jwk', eph.publicKey),
    iv: b64url(iv), ciphertext: b64url(ct),
  };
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

function makeApp(now) {
  return buildServer({ now, });
}

async function pairedTv(app, publicJwk, email = 'owner@example.fi') {
  const tv = app.pairingService.createPairing({ deviceName: 'LG TV', platform: 'webos', publicKeyJwk: publicJwk });
  const { user, token } = sessionFor(app.authService, email);
  const claim = app.pairingService.claimPairing(tv.pairingCode, { userId: user.id, sourceKey: 'test' });
  return { tv, user, token, claim };
}

test('onboarding: pair -> encrypted-import -> TV decrypts, ready', async () => {
  const app = makeApp();
  const { pair, publicJwk } = await rsaKeypair();
  const { tv, user, claim } = await pairedTv(app, publicJwk);
  assert.equal(claim.onboardingStatus, 'paired_waiting_playlist');
  assert.equal(claim.publicKeyJwk.kty, 'RSA');
  assert.equal(claim.catalogueId, undefined);
  assert.equal(app.onboardingService.status(tv.deviceId).onboardingStatus, 'paired_waiting_playlist');

  const encryptedCredentials = await encryptForTv(claim.publicKeyJwk, IMPORT);
  const added = app.onboardingService.addPlaylist(tv.deviceId, user.id, {
    mode: 'encrypted-import', encryptedCredentials,
  });
  assert.equal(added.mode, 'encrypted-import');
  assert.equal(app.onboardingService.status(tv.deviceId).onboardingStatus, 'loading_playlist');
  assert.equal(app.onboardingService.status(tv.deviceId).credentialRelayPending, true);
  assert.equal(app.onboardingService.status(tv.deviceId).credentialRelayPurpose, 'encrypted-import');

  // Backend storage (relay + device) contains no plaintext metadata.
  const stored = JSON.stringify({
    relays: app.relayRepository.snapshot(),
    device: app.deviceRepository.getDevice(tv.deviceId),
  });
  for (const secret of [FAKE.username, FAKE.password, 'provider.invalid',
    'Finland One', 'Sports One', 'providerHash', 'catalogueId', 'channels']) {
    assert.ok(!stored.includes(secret), `backend storage leaked ${secret}`);
  }

  const relay = app.credentialRelayService.fetch(tv.deviceId);
  assert.equal(relay.purpose, 'encrypted-import');
  assert.equal(relay.catalogueId, undefined);
  assert.deepEqual(await decryptOnTv(pair.privateKey, relay), IMPORT);
  // Single delivery: second fetch is gone, ack deletes the record.
  assert.throws(() => app.credentialRelayService.fetch(tv.deviceId), /already delivered/);
  assert.equal(app.credentialRelayService.ack(tv.deviceId, relay.relayId), true);
  assert.equal(app.credentialRelayService.fetch(tv.deviceId), null);
  assert.equal(app.relayRepository.snapshot().length, 0);
  assert.equal(app.onboardingService.markReady(tv.deviceId).onboardingStatus, 'ready');
});

test('ciphertext caps: tv-fetch fits a source batch, still bounded', async () => {
  const app = makeApp();
  const { publicJwk } = await rsaKeypair();
  const { tv, user } = await pairedTv(app, publicJwk);
  const big = 'A'.repeat(100000); // batch-sized, valid base64url shape
  const ok = app.credentialRelayService.upload(tv.deviceId, user.id, {
    purpose: 'encrypted-import', algorithm: 'RSA-OAEP-256+A256GCM',
    wrappedKey: 'AAAA', iv: 'AAAA', ciphertext: big,
  });
  assert.ok(ok.relayId);
  const batch = app.credentialRelayService.upload(tv.deviceId, user.id, {
    purpose: 'tv-fetch', algorithm: 'RSA-OAEP-256+A256GCM',
    wrappedKey: 'AAAA', iv: 'AAAA', ciphertext: big,
  });
  assert.ok(batch.relayId, '200-subscription batch fits tv-fetch');
  assert.throws(() => app.credentialRelayService.upload(tv.deviceId, user.id, {
    purpose: 'tv-fetch', algorithm: 'RSA-OAEP-256+A256GCM',
    wrappedKey: 'AAAA', iv: 'AAAA', ciphertext: 'A'.repeat(200000),
  }), /max 131072/);
  assert.throws(() => app.credentialRelayService.upload(tv.deviceId, user.id, {
    purpose: 'credentials', algorithm: 'RSA-OAEP-256+A256GCM',
    wrappedKey: 'AAAA', iv: 'AAAA', ciphertext: 'AAAA',
  }), /purpose must be one of/);
});

test('ECDH relay roundtrip for TVs without RSA-OAEP', async () => {
  const app = makeApp();
  const pair = await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveKey']);
  const publicJwk = await subtle.exportKey('jwk', pair.publicKey);
  const { tv, user, claim } = await pairedTv(app, publicJwk);
  const encryptedCredentials = await encryptForTv(claim.publicKeyJwk, IMPORT);
  app.onboardingService.addPlaylist(tv.deviceId, user.id, {
    mode: 'encrypted-import', encryptedCredentials,
  });
  const relay = app.credentialRelayService.fetch(tv.deviceId);
  assert.deepEqual(await decryptOnTv(pair.privateKey, relay), IMPORT);
});

test('relay TTL expiry, plaintext rejection, private-key rejection', async () => {
  let now = 1_000_000;
  const app = makeApp(() => now);
  const { publicJwk } = await rsaKeypair();
  const { tv, user, claim } = await pairedTv(app, publicJwk);
  const encryptedCredentials = await encryptForTv(claim.publicKeyJwk, FAKE);
  app.onboardingService.addPlaylist(tv.deviceId, user.id, {
    mode: 'encrypted-import', encryptedCredentials,
  });
  now += 11 * 60 * 1000; // past 10-minute TTL
  assert.equal(app.credentialRelayService.fetch(tv.deviceId), null);
  assert.equal(app.onboardingService.status(tv.deviceId).credentialRelayPending, false);

  assert.throws(() => app.credentialRelayService.upload(tv.deviceId, user.id, {
    algorithm: 'RSA-OAEP-256+A256GCM', wrappedKey: 'AAAA', iv: 'AAAA', ciphertext: 'AAAA',
    password: FAKE.password,
  }), /Credential field/);
  assert.throws(() => app.credentialRelayService.upload(tv.deviceId, user.id, {
    algorithm: 'RSA-OAEP-256+A256GCM', wrappedKey: 'AAAA', iv: 'AAAA', ciphertext: 'AAAA',
    providerBase: FAKE.providerBase,
  }), /Credential field/);
  assert.throws(() => app.pairingService.createPairing({
    publicKeyJwk: { kty: 'RSA', n: 'AAAA', e: 'AQAB', d: 'secret' },
  }), /private key/);
});

test('cross-user isolation: other account cannot add playlist, read device, or upload relay', async () => {
  const app = makeApp();
  const { publicJwk } = await rsaKeypair();
  const { tv, claim } = await pairedTv(app, publicJwk);
  const other = sessionFor(app.authService, 'other@example.fi');
  const encryptedCredentials = await encryptForTv(claim.publicKeyJwk, FAKE);
  assert.throws(() => app.onboardingService.addPlaylist(tv.deviceId, other.user.id, {
    mode: 'encrypted-import', encryptedCredentials,
  }), /Device not found/);
  assert.equal(app.pairingService.getDeviceForOwner(tv.deviceId, other.user.id), null);
  assert.throws(() => app.credentialRelayService.upload(tv.deviceId, other.user.id, encryptedCredentials),
    /Device not found/);
});

test('TV without public key: playlist add fails cleanly, no relay stored', async () => {
  const app = makeApp();
  const { tv, user } = await pairedTv(app, null);
  assert.throws(() => app.onboardingService.addPlaylist(tv.deviceId, user.id, {
    mode: 'encrypted-import',
    encryptedCredentials: { algorithm: 'RSA-OAEP-256+A256GCM', wrappedKey: 'AAAA', iv: 'AAAA', ciphertext: 'AAAA' },
  }), /no encryption key/);
  assert.equal(app.relayRepository.snapshot().length, 0);
  // Plaintext catalogue fields are rejected before anything is stored.
  const { publicJwk } = await rsaKeypair();
  const app2 = makeApp();
  const p2 = await pairedTv(app2, publicJwk);
  for (const bad of [
    { channels: CHANNELS, encryptedCredentials: { algorithm: 'RSA-OAEP-256+A256GCM', wrappedKey: 'AAAA', iv: 'AAAA', ciphertext: 'AAAA' } },
    { providerHash: 'a'.repeat(64), encryptedCredentials: { algorithm: 'RSA-OAEP-256+A256GCM', wrappedKey: 'AAAA', iv: 'AAAA', ciphertext: 'AAAA' } },
    { catalogueId: 'cat-1', encryptedCredentials: { algorithm: 'RSA-OAEP-256+A256GCM', wrappedKey: 'AAAA', iv: 'AAAA', ciphertext: 'AAAA' } },
    { name: 'My playlist', encryptedCredentials: { algorithm: 'RSA-OAEP-256+A256GCM', wrappedKey: 'AAAA', iv: 'AAAA', ciphertext: 'AAAA' } },
    { mode: 'backend-fetch', encryptedCredentials: { algorithm: 'RSA-OAEP-256+A256GCM', wrappedKey: 'AAAA', iv: 'AAAA', ciphertext: 'AAAA' } },
  ]) {
    assert.throws(() => app2.onboardingService.addPlaylist(p2.tv.deviceId, p2.user.id, bad),
      /not accepted|mode must be/);
  }
  assert.equal(app2.relayRepository.snapshot().length, 0);
});

test('HTTP flow: pairing, claim, playlist, relay fetch/ack, ready', async () => {
  const app = makeApp();
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const call = async (path, { method = 'GET', token, body } = {}) => {
    const res = await fetch(base + path, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, json: await res.json().catch(() => ({})) };
  };
  try {
    const { pair, publicJwk } = await rsaKeypair();
    const pairing = await call('/pairing', {
      method: 'POST', body: { deviceName: 'LG TV', platform: 'webos', publicKeyJwk: publicJwk },
    });
    assert.equal(pairing.status, 201);
    const { deviceId, deviceToken, pairingCode } = pairing.json;

    const reg = mintSession(app, 'http@example.fi');
    await enableTotp(base, reg.json.token);
    const claim = await call('/pairing/claim', {
      method: 'POST', token: reg.json.token, body: { code: pairingCode },
    });
    assert.equal(claim.json.onboardingStatus, 'paired_waiting_playlist');

    const encryptedCredentials = await encryptForTv(claim.json.publicKeyJwk, IMPORT);
    const added = await call(`/devices/${deviceId}/playlist`, {
      method: 'POST', token: reg.json.token,
      body: { mode: 'encrypted-import', encryptedCredentials },
    });
    assert.equal(added.status, 201);
    assert.equal(added.json.catalogue, undefined);

    // Phone session cannot fetch the relay; only the TV device token can.
    assert.equal((await call(`/devices/${deviceId}/credential-relay`, { token: reg.json.token })).status, 401);
    const relay = await call(`/devices/${deviceId}/credential-relay`, { token: deviceToken });
    assert.equal(relay.status, 200);
    assert.deepEqual(await decryptOnTv(pair.privateKey, relay.json), IMPORT);
    assert.equal((await call(`/devices/${deviceId}/credential-relay`, { token: deviceToken })).status, 410);
    assert.equal((await call(`/devices/${deviceId}/credential-relay/ack`, {
      method: 'POST', token: deviceToken, body: { relayId: relay.json.relayId },
    })).status, 200);

    const catalogue = await call(`/devices/${deviceId}/catalogue`, { token: deviceToken });
    assert.equal(catalogue.status, 410);
    const ready = await call(`/devices/${deviceId}/onboarding/ready`, { method: 'POST', token: deviceToken, body: {} });
    assert.equal(ready.json.onboardingStatus, 'ready');
  } finally {
    await new Promise((r) => app.server.close(r));
  }
});

// TV-fetch: the phone encrypts {playlistUrl, providerBase, username,
// password} to the TV; the TV fetches + parses the M3U itself and keeps
// the catalogue locally (snapshot relay back to the phone is ciphertext).
const FAKE_FETCH = {
  ...FAKE,
  playlistUrl: 'https://provider.invalid:8080/get.php?username=fake-user-1&password=fake-pass-1&type=m3u_plus',
};

test('tv-fetch: phone sends ciphertext only, TV decrypts, ready', async () => {
  const app = makeApp();
  const { pair, publicJwk } = await rsaKeypair();
  const { tv, user, claim } = await pairedTv(app, publicJwk);

  const encryptedCredentials = await encryptForTv(claim.publicKeyJwk, FAKE_FETCH);
  const added = app.onboardingService.addPlaylist(tv.deviceId, user.id, {
    mode: 'tv-fetch', encryptedCredentials,
  });
  assert.equal(added.mode, 'tv-fetch');
  const st = app.onboardingService.status(tv.deviceId);
  assert.equal(st.onboardingStatus, 'loading_playlist');
  assert.equal(st.credentialRelayPurpose, 'tv-fetch');
  assert.equal(st.catalogueId, undefined);
  assert.equal(st.channelCount, undefined);

  // Backend storage contains no playlist URL, hostname, or credentials.
  const stored = JSON.stringify({
    relays: app.relayRepository.snapshot(),
    device: app.deviceRepository.getDevice(tv.deviceId),
  });
  for (const secret of [FAKE_FETCH.playlistUrl, FAKE.username, FAKE.password, 'provider.invalid', 'get.php']) {
    assert.ok(!stored.includes(secret), `backend storage leaked ${secret}`);
  }

  // TV decrypts locally: playlistUrl is inside the ciphertext only.
  const relay = app.credentialRelayService.fetch(tv.deviceId);
  assert.equal(relay.purpose, 'tv-fetch');
  assert.deepEqual(await decryptOnTv(pair.privateKey, relay), FAKE_FETCH);
  assert.equal(app.credentialRelayService.ack(tv.deviceId, relay.relayId), true);
  assert.equal(app.onboardingService.markReady(tv.deviceId).onboardingStatus, 'ready');
});

test('tv-fetch: plaintext playlistUrl rejected; channels in tv-fetch mode rejected', async () => {
  const app = makeApp();
  const { publicJwk } = await rsaKeypair();
  const { tv, user, claim } = await pairedTv(app, publicJwk);
  assert.throws(() => app.credentialRelayService.upload(tv.deviceId, user.id, {
    algorithm: 'RSA-OAEP-256+A256GCM', wrappedKey: 'AAAA', iv: 'AAAA', ciphertext: 'AAAA',
    purpose: 'tv-fetch', playlistUrl: FAKE_FETCH.playlistUrl,
  }), /Credential field/);
  const encryptedCredentials = await encryptForTv(claim.publicKeyJwk, FAKE_FETCH);
  assert.throws(() => app.onboardingService.addPlaylist(tv.deviceId, user.id, {
    mode: 'tv-fetch', channels: CHANNELS, encryptedCredentials,
  }), /not accepted/);
  assert.throws(() => app.credentialRelayService.upload(tv.deviceId, user.id, {
    ...encryptedCredentials, purpose: 'bogus',
  }), /purpose must be one of/);
});

test('tv-fetch failure: TV error report returns to waiting, message sanitized', async () => {
  const app = makeApp();
  const { publicJwk } = await rsaKeypair();
  const { tv, user, claim } = await pairedTv(app, publicJwk);
  const encryptedCredentials = await encryptForTv(claim.publicKeyJwk, FAKE_FETCH);
  app.onboardingService.addPlaylist(tv.deviceId, user.id, { mode: 'tv-fetch', encryptedCredentials });
  const st = app.onboardingService.reportError(tv.deviceId,
    'Fetch failed for https://provider.invalid/get.php?password=fake-pass-1 (CORS)', 'timeout');
  assert.equal(st.onboardingStatus, 'paired_waiting_playlist');
  assert.ok(!st.onboardingError.includes('provider.invalid'));
  assert.ok(!st.onboardingError.includes('fake-pass-1'));
  assert.equal(st.onboardingErrorCode, 'timeout');
  assert.equal(app.onboardingService.reportError(tv.deviceId, 'x', 'bogus;code')
    .onboardingErrorCode, null);
  // Raw native receiver error from an older TV is never relayed
  // verbatim (0.6.88: Pair screen stuck on "Playlist failed:
  // Illegal invocation" with channels loaded).
  const illegal = app.onboardingService.reportError(tv.deviceId,
    'Illegal invocation', null);
  assert.ok(!/illegal invocation/i.test(illegal.onboardingError));
  assert.equal(illegal.onboardingErrorCode, 'source_unreachable');
  // Source diagnostic codes the TV sends survive the whitelist.
  assert.equal(app.onboardingService.reportError(tv.deviceId,
    'Source synced but no content loaded (Fake: source_http_401)',
    'source_http_401').onboardingErrorCode, 'source_http_401');
  // A fresh attempt clears the error.
  app.onboardingService.addPlaylist(tv.deviceId, user.id, { mode: 'tv-fetch', encryptedCredentials });
  assert.equal(app.onboardingService.status(tv.deviceId).onboardingError, null);
  // Success beats stale error: late error after ready is ignored.
  app.onboardingService.markReady(tv.deviceId);
  const late = app.onboardingService.reportError(tv.deviceId, 'stale failure', 'timeout');
  assert.equal(late.onboardingStatus, 'ready');
  assert.equal(late.onboardingError, null);
});

test('HTTP tv-fetch flow: playlist mode, relay, catalogue 410, error, ready', async () => {
  const app = makeApp();
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const call = async (path, { method = 'GET', token, body } = {}) => {
    const res = await fetch(base + path, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, json: await res.json().catch(() => ({})) };
  };
  try {
    const { pair, publicJwk } = await rsaKeypair();
    const pairing = await call('/pairing', {
      method: 'POST', body: { deviceName: 'LG TV', platform: 'webos', publicKeyJwk: publicJwk },
    });
    const { deviceId, deviceToken, pairingCode } = pairing.json;
    const reg = mintSession(app, 'tvfetch@example.fi');
    await enableTotp(base, reg.json.token);
    const claim = await call('/pairing/claim', {
      method: 'POST', token: reg.json.token, body: { code: pairingCode },
    });

    const encryptedCredentials = await encryptForTv(claim.json.publicKeyJwk, FAKE_FETCH);
    const added = await call(`/devices/${deviceId}/playlist`, {
      method: 'POST', token: reg.json.token, body: { mode: 'tv-fetch', encryptedCredentials },
    });
    assert.equal(added.status, 201);
    assert.equal(added.json.mode, 'tv-fetch');

    const relay = await call(`/devices/${deviceId}/credential-relay`, { token: deviceToken });
    assert.equal(relay.json.purpose, 'tv-fetch');
    assert.deepEqual(await decryptOnTv(pair.privateKey, relay.json), FAKE_FETCH);
    await call(`/devices/${deviceId}/credential-relay/ack`, {
      method: 'POST', token: deviceToken, body: { relayId: relay.json.relayId },
    });

    // Catalogue upload/read and backend fetch are gone for everyone.
    assert.equal((await call(`/devices/${deviceId}/catalogue`, {
      method: 'POST', token: deviceToken,
      body: { name: 'P', providerHash: 'a'.repeat(64), channels: CHANNELS },
    })).status, 410);
    assert.equal((await call(`/devices/${deviceId}/catalogue/summary`,
      { token: reg.json.token })).status, 410);
    assert.equal((await call(`/devices/${deviceId}/playlist/fetch`, {
      method: 'POST', token: reg.json.token, body: { playlistUrl: FAKE_FETCH.playlistUrl },
    })).status, 410);

    const ready = await call(`/devices/${deviceId}/onboarding/ready`, { method: 'POST', token: deviceToken, body: {} });
    assert.equal(ready.json.onboardingStatus, 'ready');
  } finally {
    await new Promise((r) => app.server.close(r));
  }
});
