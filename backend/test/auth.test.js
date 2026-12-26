'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { AuthService } = require('../src/services/auth-service');
const { PairingService } = require('../src/services/pairing-service');
const { InMemoryUserRepository } = require('../src/repositories/in-memory-user-repository');
const { InMemorySessionRepository } = require('../src/repositories/in-memory-session-repository');
const { InMemoryDeviceRepository } = require('../src/repositories/in-memory-device-repository');
const { sessionFor, mintSession, capturingMailer } = require('./passwordless-helper');
const { buildServer } = require('../server');
const { enableTotp } = require('./totp-helper');

function buildAuth(opts = {}) {
  const userRepository = new InMemoryUserRepository();
  const sessionRepository = new InMemorySessionRepository();
  const deviceRepository = new InMemoryDeviceRepository();
  const pairing = new PairingService({ deviceRepository, now: opts.now });
  const auth = new AuthService({
    userRepository, sessionRepository,
    now: opts.now, sessionTtlMs: opts.sessionTtlMs, mailer: opts.mailer,
    publicBaseUrl: 'https://kanalisto.example', onDeleteAccount: (userId) => { pairing.deleteDevicesForUser(userId); },
  });
  return { auth, pairing, userRepository, sessionRepository, deviceRepository };
}

test('magic link: request generic, confirm creates account, single-use, no password stored', async () => {
  const mailer = capturingMailer();
  const { auth, userRepository, sessionRepository } = buildAuth({ mailer });
  assert.deepEqual(await auth.requestMagicLink({ email: '  Jorge@Example.FI ' }),
    { ok: true, expiresInMinutes: 15 });
  assert.equal(mailer.sent.length, 1);
  const token = mailer.sent[0].token;
  const session = auth.confirmMagicLink(token);
  assert.equal(session.user.email, 'jorge@example.fi');
  assert.equal(session.user.emailVerified, true);
  assert.equal(session.user.totpSetupRequired, false); // optional, non-admin
  assert.equal(auth.authenticate(session.token).id, session.user.id);
  assert.throws(() => auth.confirmMagicLink(token), /expired or already used/);
  const stored = JSON.stringify([...userRepository.users.values()])
    + JSON.stringify([...sessionRepository.sessions.values()]);
  assert.ok(!stored.includes('passwordHash'), 'no password field stored');
  assert.ok(!stored.includes(token), 'raw magic token must not be stored');
  assert.ok(!stored.includes(session.token), 'raw session token must not be stored');
  // Second link signs into the same account and rotates the session.
  await auth.requestMagicLink({ email: 'jorge@example.fi' });
  const again = auth.confirmMagicLink(mailer.sent[1].token);
  assert.equal(again.user.id, session.user.id);
  assert.equal(auth.authenticate(session.token), null);
  assert.ok(auth.logout(again.token));
  assert.equal(auth.authenticate(again.token), null);
  await assert.rejects(auth.requestMagicLink({ email: 'not-an-email' }), /valid email/);
});

test('magic link: expiry, rate limit, mailer required, legacy hash deleted', async () => {
  let now = 1_000_000;
  const mailer = capturingMailer();
  const { auth, userRepository } = buildAuth({ mailer, now: () => now });
  await auth.requestMagicLink({ email: 'a@b.fi' });
  now += 16 * 60 * 1000;
  assert.throws(() => auth.confirmMagicLink(mailer.sent[0].token), /expired or already used/);
  for (let i = 0; i < 9; i++) await auth.requestMagicLink({ email: 'a@b.fi' });
  await assert.rejects(auth.requestMagicLink({ email: 'a@b.fi' }), /Too many/);
  const noMailer = buildAuth().auth;
  await assert.rejects(noMailer.requestMagicLink({ email: 'a@b.fi' }), /not configured/);
  // Legacy password account: hash deleted on boot, magic link still works.
  const legacy = buildAuth({ mailer: capturingMailer() });
  legacy.userRepository.saveUser({
    id: 'legacy1', emailHash: legacy.auth.protector.emailHash('old@example.fi'),
    emailEnc: legacy.auth.protector.encryptString('old@example.fi'),
    passwordHash: 'scrypt$legacy', emailVerified: true, createdAt: 't',
  });
  const { AuthService: AS } = require('../src/services/auth-service');
  const migrated = new AS({
    userRepository: legacy.userRepository,
    sessionRepository: legacy.sessionRepository,
    mailer: legacy.auth.mailer, publicBaseUrl: 'https://kanalisto.example',
  });
  assert.ok(!('passwordHash' in legacy.userRepository.getUserById('legacy1')));
  await migrated.requestMagicLink({ email: 'old@example.fi' });
  const s = migrated.confirmMagicLink(legacy.auth.mailer.sent[0].token);
  assert.equal(s.user.id, 'legacy1');
  void userRepository;
});

test('expired session is rejected and purged', async () => {
  let now = 1_000_000;
  const { auth, sessionRepository } = buildAuth({ now: () => now, sessionTtlMs: 60_000 });
  const reg = sessionFor(auth, 'a@b.fi');
  assert.ok(auth.authenticate(reg.token));
  now += 60_001;
  assert.equal(auth.authenticate(reg.token), null);
  assert.equal(sessionRepository.countSessions(), 0);
});

test('cross-user device access denied; owner can list/revoke', async () => {
  const { auth, pairing } = buildAuth();
  const alice = sessionFor(auth, 'alice@example.fi');
  const bob = sessionFor(auth, 'bob@example.fi');
  const tv = pairing.createPairing({ deviceName: 'Alice TV', platform: 'webos' });
  pairing.claimPairing(tv.pairingCode, { userId: alice.user.id });

  assert.equal(pairing.listDevicesForUser(alice.user.id).length, 1);
  assert.equal(pairing.listDevicesForUser(bob.user.id).length, 0);
  assert.ok(pairing.isOwner(tv.deviceId, alice.user.id));
  assert.ok(!pairing.isOwner(tv.deviceId, bob.user.id));
  assert.equal(pairing.revokeDevice(tv.deviceId, bob.user.id), false);
  assert.ok(pairing.deviceExists(tv.deviceId));
  assert.equal(pairing.revokeDevice(tv.deviceId, alice.user.id), true);
  assert.ok(!pairing.deviceExists(tv.deviceId));
  assert.equal(pairing.authenticate(tv.deviceId, tv.deviceToken), null);
});

test('device owned by another account cannot be re-claimed', async () => {
  const { auth, pairing } = buildAuth();
  const alice = sessionFor(auth, 'alice@example.fi');
  const bob = sessionFor(auth, 'bob@example.fi');
  const tv = pairing.createPairing({});
  pairing.claimPairing(tv.pairingCode, { userId: alice.user.id });
  // Even with a fresh code for the same device, Bob cannot take it over.
  const code2 = pairing._issueCode(tv.deviceId);
  assert.throws(() => pairing.claimPairing(code2, { userId: bob.user.id }), /Pairing code invalid/);
  assert.ok(pairing.isOwner(tv.deviceId, alice.user.id));
});

test('delete account cascades devices, kills sessions', async () => {
  const { auth, pairing } = buildAuth();
  const alice = sessionFor(auth, 'alice@example.fi');
  const tv = pairing.createPairing({});
  pairing.claimPairing(tv.pairingCode, { userId: alice.user.id });

  assert.throws(() => auth.deleteAccount(alice.user.id, 'wrong'), /Type DELETE/);
  assert.deepEqual(auth.deleteAccount(alice.user.id, 'DELETE'), { deleted: true });
  assert.equal(auth.authenticate(alice.token), null);
  assert.ok(!pairing.deviceExists(tv.deviceId));
});

test('trending consent + phone key default off/null, settable', async () => {
  const { auth } = buildAuth();
  const alice = sessionFor(auth, 'alice@example.fi');
  assert.equal(alice.user.shareTrending, false);
  assert.equal(alice.user.hasPhoneKey, false);
  assert.deepEqual(auth.setTrendingConsent(alice.user.id, true), { shareTrending: true });
  assert.equal(auth.authenticate(alice.token).shareTrending, true);
  assert.throws(() => auth.setTrendingConsent(alice.user.id, 'yes'), /boolean/);
  const jwk = { kty: 'EC', crv: 'P-256', x: 'AAAA', y: 'BBBB' };
  assert.equal(auth.setPhonePublicKey(alice.user.id, jwk).publicKeyJwk.x, 'AAAA');
  assert.equal(auth.getPhonePublicKey(alice.user.id).y, 'BBBB');
  assert.throws(() => auth.setPhonePublicKey(alice.user.id, { ...jwk, d: 'secret' }),
    /private key/);
});


// ---- HTTP integration: route protection + CORS + health ----
async function withServer(opts, fn) {
  const built = buildServer({ ...opts });
  await new Promise((resolve) => built.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${built.server.address().port}`;
  try { await fn(base, built); } finally { await new Promise((r) => built.server.close(r)); }
}
async function call(base, method, path, { token, body, headers = {} } = {}) {
  const res = await fetch(base + path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, headers: res.headers, json: await res.json().catch(() => ({})) };
}

test('HTTP: health public, catalogues 410; claim/commands require auth; cross-user denied', async () => {
  await withServer({}, async (base, built) => {
    const health = await call(base, 'GET', '/health');
    assert.equal(health.status, 200);
    assert.equal(health.json.catalogues, 0);
    // Zero backend catalogue metadata: retired surface is 410 for everyone.
    assert.equal((await call(base, 'GET', '/catalogues/sample/search?q=sports')).status, 410);
    assert.equal((await call(base, 'GET', '/catalogues')).status, 410);

    // Unauthenticated: claim, devices all 401.
    assert.equal((await call(base, 'POST', '/pairing/claim', { body: { code: 'ABC123' } })).status, 401);
    assert.equal((await call(base, 'POST', '/catalogues/metadata', { body: { name: 'x', channels: [] } })).status, 410);
    assert.equal((await call(base, 'GET', '/devices')).status, 401);
    assert.equal((await call(base, 'GET', '/auth/me')).status, 401);

    // Password endpoints are gone (410 passwordless).
    const pw = await call(base, 'POST', '/auth/login',
      { body: { email: 'alice@example.fi', password: 'long-enough-1' } });
    assert.equal(pw.status, 410);
    assert.equal(pw.json.errorCode, 'passwordless');
    const alice = mintSession(built, 'alice@example.fi');
    assert.equal(alice.json.user.totpSetupRequired, false); // optional 2FA
    const bob = mintSession(built, 'bob@example.fi');

    // TV creates pairing (no account), Alice claims, Bob cannot control it.
    const tv = await call(base, 'POST', '/pairing', { body: { deviceName: 'TV', platform: 'webos' } });
    assert.equal(tv.status, 201);
    const claim = await call(base, 'POST', '/pairing/claim',
      { token: alice.json.token, body: { code: tv.json.pairingCode } });
    assert.equal(claim.status, 200);

    const play = { encryptedCommand: { algorithm: 'RSA-OAEP-256+A256GCM',
      wrappedKey: 'AAAA', iv: 'AAAA', ciphertext: 'Q0lQSEVSVEVYVA' } };
    assert.equal((await call(base, 'POST', `/devices/${tv.json.deviceId}/commands`,
      { token: alice.json.token, body: play })).status, 201);
    // Plaintext play/channel metadata is rejected outright.
    assert.equal((await call(base, 'POST', `/devices/${tv.json.deviceId}/commands`,
      { token: alice.json.token, body: { type: 'play', channel: { name: 'Sports One' } } })).status, 400);
    assert.equal((await call(base, 'POST', `/devices/${tv.json.deviceId}/commands`,
      { token: bob.json.token, body: play })).status, 404);
    // Controller token alone no longer authorizes commands (session required).
    assert.equal((await call(base, 'POST', `/devices/${tv.json.deviceId}/commands`,
      { token: claim.json.controllerToken, body: play })).status, 401);

    // TV polls with its scoped device token.
    const poll = await call(base, 'GET', `/devices/${tv.json.deviceId}/commands`,
      { token: tv.json.deviceToken });
    assert.equal(poll.status, 200);
    assert.equal(poll.json.commands.length, 1);

    // Device catalogue + backend playlist fetch are gone (410).
    assert.equal((await call(base, 'GET', `/devices/${tv.json.deviceId}/catalogue`,
      { token: tv.json.deviceToken })).status, 410);
    assert.equal((await call(base, 'POST', `/devices/${tv.json.deviceId}/playlist/fetch`,
      { token: alice.json.token, body: { playlistUrl: 'https://provider.invalid/x' } })).status, 410);

    // Devices list/revoke + logout revokes session.
    const devices = await call(base, 'GET', '/devices', { token: alice.json.token });
    assert.equal(devices.json.devices.length, 1);
    assert.equal((await call(base, 'DELETE', `/devices/${tv.json.deviceId}`,
      { token: bob.json.token })).status, 404);
    await call(base, 'POST', '/auth/logout', { token: alice.json.token });
    assert.equal((await call(base, 'GET', '/auth/me', { token: alice.json.token })).status, 401);
  });
});

test('HTTP: ALLOWED_ORIGINS restricts CORS, unset allows all', async () => {
  await withServer({ allowedOrigins: 'https://kanalisto.pages.dev' }, async (base) => {
    const ok = await call(base, 'GET', '/health', { headers: { Origin: 'https://kanalisto.pages.dev' } });
    assert.equal(ok.headers.get('access-control-allow-origin'), 'https://kanalisto.pages.dev');
    const bad = await call(base, 'GET', '/health', { headers: { Origin: 'https://evil.example' } });
    assert.equal(bad.headers.get('access-control-allow-origin'), null);
    const noOrigin = await call(base, 'GET', '/health');
    assert.equal(noOrigin.status, 200);
  });
  await withServer({}, async (base) => {
    const any = await call(base, 'GET', '/health', { headers: { Origin: 'https://anything.example' } });
    assert.equal(any.headers.get('access-control-allow-origin'), '*');
  });
});
