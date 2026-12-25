'use strict';
// Phone-first onboarding: TV pairing code + public key, phone adds playlist
// (metadata + ciphertext only), TV decrypts locally. Fake credentials only.
const test = require('node:test');
const assert = require('node:assert/strict');
const { webcrypto } = require('node:crypto');
const { buildServer } = require('../server');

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
  return buildServer({ now, passwordParams: { N: 1024, r: 8, p: 1 } });
}

async function pairedTv(app, publicJwk, email = 'owner@example.fi') {
  const tv = app.pairingService.createPairing({ deviceName: 'LG TV', platform: 'webos', publicKeyJwk: publicJwk });
  const { user, token } = await app.authService.register(
    { email, password: 'correct horse battery' }, { sourceKey: 'test' });
  const claim = app.pairingService.claimPairing(tv.pairingCode, { userId: user.id, sourceKey: 'test' });
  return { tv, user, token, claim };
}

test('onboarding: pair -> phone adds playlist -> TV decrypts, catalogue assigned, ready', async () => {
  const app = makeApp();
  const { pair, publicJwk } = await rsaKeypair();
  const { tv, user, claim } = await pairedTv(app, publicJwk);
  assert.equal(claim.onboardingStatus, 'paired_waiting_playlist');
  assert.equal(claim.publicKeyJwk.kty, 'RSA');
  assert.equal(app.onboardingService.status(tv.deviceId).onboardingStatus, 'paired_waiting_playlist');

  const encryptedCredentials = await encryptForTv(claim.publicKeyJwk, FAKE);
  const added = app.onboardingService.addPlaylist(tv.deviceId, user.id, {
    name: 'My playlist', providerHash: 'a'.repeat(64), channels: CHANNELS, encryptedCredentials,
  });
  assert.equal(added.catalogue.channelCount, 2);
  assert.equal(app.onboardingService.status(tv.deviceId).onboardingStatus, 'loading_catalogue');
  assert.equal(app.onboardingService.status(tv.deviceId).credentialRelayPending, true);

  // Backend storage (relay + catalogue + device) contains no plaintext.
  const stored = JSON.stringify({
    relays: app.relayRepository.snapshot(),
    catalogue: app.catalogueService.get(added.catalogue.id).channels,
    device: app.deviceRepository.getDevice(tv.deviceId),
  });
  for (const secret of [FAKE.username, FAKE.password, 'provider.invalid']) {
    assert.ok(!stored.includes(secret), `backend storage leaked ${secret}`);
  }

  const relay = app.credentialRelayService.fetch(tv.deviceId);
  assert.deepEqual(await decryptOnTv(pair.privateKey, relay), FAKE);
  // Single delivery: second fetch is gone, ack deletes the record.
  assert.throws(() => app.credentialRelayService.fetch(tv.deviceId), /already delivered/);
  assert.equal(app.credentialRelayService.ack(tv.deviceId, relay.relayId), true);
  assert.equal(app.credentialRelayService.fetch(tv.deviceId), null);
  assert.equal(app.relayRepository.snapshot().length, 0);

  const page = app.onboardingService.deviceCatalogue(tv.deviceId, { limit: 1 });
  assert.equal(page.total, 2);
  assert.equal(page.channels[0].streamUrlTemplate, '/live/{username}/{password}/1.m3u8');
  assert.equal(app.onboardingService.markReady(tv.deviceId).onboardingStatus, 'ready');
});

test('ECDH relay roundtrip for TVs without RSA-OAEP', async () => {
  const app = makeApp();
  const pair = await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveKey']);
  const publicJwk = await subtle.exportKey('jwk', pair.publicKey);
  const { tv, user, claim } = await pairedTv(app, publicJwk);
  const encryptedCredentials = await encryptForTv(claim.publicKeyJwk, FAKE);
  app.onboardingService.addPlaylist(tv.deviceId, user.id, {
    name: 'P', providerHash: 'b'.repeat(64), channels: CHANNELS, encryptedCredentials,
  });
  const relay = app.credentialRelayService.fetch(tv.deviceId);
  assert.deepEqual(await decryptOnTv(pair.privateKey, relay), FAKE);
});

test('relay TTL expiry, plaintext rejection, private-key rejection', async () => {
  let now = 1_000_000;
  const app = makeApp(() => now);
  const { publicJwk } = await rsaKeypair();
  const { tv, user, claim } = await pairedTv(app, publicJwk);
  const encryptedCredentials = await encryptForTv(claim.publicKeyJwk, FAKE);
  app.onboardingService.addPlaylist(tv.deviceId, user.id, {
    name: 'P', providerHash: 'c'.repeat(64), channels: CHANNELS, encryptedCredentials,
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
  }), /encrypted payload/);
  assert.throws(() => app.pairingService.createPairing({
    publicKeyJwk: { kty: 'RSA', n: 'AAAA', e: 'AQAB', d: 'secret' },
  }), /private key/);
});

test('cross-user isolation: other account cannot add playlist, read device, or upload relay', async () => {
  const app = makeApp();
  const { publicJwk } = await rsaKeypair();
  const { tv, claim } = await pairedTv(app, publicJwk);
  const other = await app.authService.register(
    { email: 'other@example.fi', password: 'correct horse battery' }, { sourceKey: 'test' });
  const encryptedCredentials = await encryptForTv(claim.publicKeyJwk, FAKE);
  assert.throws(() => app.onboardingService.addPlaylist(tv.deviceId, other.user.id, {
    name: 'P', providerHash: 'd'.repeat(64), channels: CHANNELS, encryptedCredentials,
  }), /Device not found/);
  assert.equal(app.pairingService.getDeviceForOwner(tv.deviceId, other.user.id), null);
  assert.throws(() => app.credentialRelayService.upload(tv.deviceId, other.user.id, encryptedCredentials),
    /Device not found/);
});

test('TV without public key: playlist add fails cleanly, no orphan catalogue', async () => {
  const app = makeApp();
  const { tv, user } = await pairedTv(app, null);
  const before = app.catalogueService.count();
  assert.throws(() => app.onboardingService.addPlaylist(tv.deviceId, user.id, {
    name: 'P', providerHash: 'e'.repeat(64), channels: CHANNELS,
    encryptedCredentials: { algorithm: 'RSA-OAEP-256+A256GCM', wrappedKey: 'AAAA', iv: 'AAAA', ciphertext: 'AAAA' },
  }), /no encryption key/);
  assert.equal(app.catalogueService.count(), before);
});

test('HTTP flow: pairing, claim, playlist, relay fetch/ack, catalogue, ready', async () => {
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

    const reg = await call('/auth/register', {
      method: 'POST', body: { email: 'http@example.fi', password: 'correct horse battery' },
    });
    const claim = await call('/pairing/claim', {
      method: 'POST', token: reg.json.token, body: { code: pairingCode },
    });
    assert.equal(claim.json.onboardingStatus, 'paired_waiting_playlist');

    const encryptedCredentials = await encryptForTv(claim.json.publicKeyJwk, FAKE);
    const added = await call(`/devices/${deviceId}/playlist`, {
      method: 'POST', token: reg.json.token,
      body: { name: 'P', providerHash: 'f'.repeat(64), channels: CHANNELS, encryptedCredentials },
    });
    assert.equal(added.status, 201);

    // Phone session cannot fetch the relay; only the TV device token can.
    assert.equal((await call(`/devices/${deviceId}/credential-relay`, { token: reg.json.token })).status, 401);
    const relay = await call(`/devices/${deviceId}/credential-relay`, { token: deviceToken });
    assert.equal(relay.status, 200);
    assert.deepEqual(await decryptOnTv(pair.privateKey, relay.json), FAKE);
    assert.equal((await call(`/devices/${deviceId}/credential-relay`, { token: deviceToken })).status, 410);
    assert.equal((await call(`/devices/${deviceId}/credential-relay/ack`, {
      method: 'POST', token: deviceToken, body: { relayId: relay.json.relayId },
    })).status, 200);

    const catalogue = await call(`/devices/${deviceId}/catalogue`, { token: deviceToken });
    assert.equal(catalogue.json.total, 2);
    const ready = await call(`/devices/${deviceId}/onboarding/ready`, { method: 'POST', token: deviceToken, body: {} });
    assert.equal(ready.json.onboardingStatus, 'ready');
  } finally {
    await new Promise((r) => app.server.close(r));
  }
});
