'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { AuthService } = require('../src/services/auth-service');
const { PairingService } = require('../src/services/pairing-service');
const { CatalogueService } = require('../src/services/catalogue-service');
const { InMemoryUserRepository } = require('../src/repositories/in-memory-user-repository');
const { InMemorySessionRepository } = require('../src/repositories/in-memory-session-repository');
const { InMemoryDeviceRepository } = require('../src/repositories/in-memory-device-repository');
const { InMemoryCatalogueRepository } = require('../src/repositories/in-memory-catalogue-repository');
const { hashPassword, verifyPassword } = require('../src/passwords');
const { providerHash } = require('../src/parser');
const { buildServer } = require('../server');
const { enableTotp } = require('./totp-helper');

// Cheap scrypt params for tests; production default stays strong.
const FAST = { N: 1024, r: 8, p: 1, keylen: 32 };

function buildAuth(opts = {}) {
  const userRepository = new InMemoryUserRepository();
  const sessionRepository = new InMemorySessionRepository();
  const deviceRepository = new InMemoryDeviceRepository();
  const pairing = new PairingService({ deviceRepository, now: opts.now });
  const catalogues = new CatalogueService({ catalogueRepository: new InMemoryCatalogueRepository() });
  const auth = new AuthService({
    userRepository, sessionRepository,
    now: opts.now, sessionTtlMs: opts.sessionTtlMs, passwordParams: FAST,
    onDeleteAccount: (userId) => {
      pairing.deleteDevicesForUser(userId);
      catalogues.deleteForUser(userId);
    },
  });
  return { auth, pairing, catalogues, userRepository, sessionRepository, deviceRepository };
}

test('password hashing: scrypt, salted, timing-safe verify, no plaintext', () => {
  const hash = hashPassword('correct horse battery', FAST);
  assert.match(hash, /^scrypt\$1024\$8\$1\$32\$/);
  assert.ok(!hash.includes('correct horse'));
  assert.notEqual(hash, hashPassword('correct horse battery', FAST)); // random salt
  assert.ok(verifyPassword('correct horse battery', hash));
  assert.ok(!verifyPassword('wrong password', hash));
  assert.ok(!verifyPassword('correct horse battery', 'garbage'));
});

test('register/login/logout/me; only hashes stored', async () => {
  const { auth, userRepository, sessionRepository } = buildAuth();
  const reg = await auth.register({ email: '  Jorge@Example.FI ', password: 'long-enough-1' });
  assert.equal(reg.user.email, 'jorge@example.fi');
  assert.ok(reg.token);
  assert.equal(auth.authenticate(reg.token).email, 'jorge@example.fi');

  const stored = JSON.stringify([...userRepository.users.values()])
    + JSON.stringify([...sessionRepository.sessions.values()]);
  assert.ok(!stored.includes('long-enough-1'), 'plaintext password must not be stored');
  assert.ok(!stored.includes(reg.token), 'raw session token must not be stored');

  assert.throws(() => auth.login({ email: 'jorge@example.fi', password: 'wrong-password' }),
    /Invalid email or password/);
  // Unknown email: identical generic error (no enumeration).
  assert.throws(() => auth.login({ email: 'nobody@example.fi', password: 'wrong-password' }),
    /Invalid email or password/);
  // Duplicate register: generic error, does not confirm the account exists.
  await assert.rejects(
    auth.register({ email: 'jorge@example.fi', password: 'long-enough-2' }),
    /Registration failed/);

  const login = auth.login({ email: 'jorge@example.fi', password: 'long-enough-1' });
  assert.ok(login.token);
  assert.notEqual(login.token, reg.token);
  // Rotation: previous session revoked by the new login.
  assert.equal(auth.authenticate(reg.token), null);
  assert.equal(auth.authenticate(login.token).id, reg.user.id);

  assert.ok(auth.logout(login.token));
  assert.equal(auth.authenticate(login.token), null);
});

test('validation: email shape and password minimum length', async () => {
  const { auth } = buildAuth();
  await assert.rejects(auth.register({ email: 'not-an-email', password: 'long-enough-1' }), /valid email/);
  await assert.rejects(auth.register({ email: 'a@b.fi', password: 'short' }), /at least 10/);
  await assert.rejects(auth.register({ email: 'a@b.fi', password: 'x'.repeat(200) }), /too long/);
});

test('expired session is rejected and purged', async () => {
  let now = 1_000_000;
  const { auth, sessionRepository } = buildAuth({ now: () => now, sessionTtlMs: 60_000 });
  const reg = await auth.register({ email: 'a@b.fi', password: 'long-enough-1' });
  assert.ok(auth.authenticate(reg.token));
  now += 60_001;
  assert.equal(auth.authenticate(reg.token), null);
  assert.equal(sessionRepository.countSessions(), 0);
});

test('login rate limiting', async () => {
  const { auth } = buildAuth();
  await auth.register({ email: 'a@b.fi', password: 'long-enough-1' });
  for (let i = 0; i < 10; i++) {
    assert.throws(() => auth.login(
      { email: 'a@b.fi', password: 'wrong-password' }, { sourceKey: '1.2.3.4' }),
    /Invalid email or password/);
  }
  assert.throws(() => auth.login(
    { email: 'a@b.fi', password: 'long-enough-1' }, { sourceKey: '1.2.3.4' }),
  /Too many attempts/);
  // A different source is unaffected.
  assert.ok(auth.login({ email: 'a@b.fi', password: 'long-enough-1' }, { sourceKey: '5.6.7.8' }).token);
});

test('register rate limiting', async () => {
  const { auth } = buildAuth();
  for (let i = 0; i < 10; i++) {
    await auth.register({ email: `user${i}@example.fi`, password: 'long-enough-1' }, { sourceKey: '1.2.3.4' });
  }
  await assert.rejects(
    auth.register({ email: 'user99@example.fi', password: 'long-enough-1' }, { sourceKey: '1.2.3.4' }),
    /Too many attempts/);
});

test('cross-user device access denied; owner can list/revoke', async () => {
  const { auth, pairing } = buildAuth();
  const alice = await auth.register({ email: 'alice@example.fi', password: 'long-enough-1' });
  const bob = await auth.register({ email: 'bob@example.fi', password: 'long-enough-1' });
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
  const alice = await auth.register({ email: 'alice@example.fi', password: 'long-enough-1' });
  const bob = await auth.register({ email: 'bob@example.fi', password: 'long-enough-1' });
  const tv = pairing.createPairing({});
  pairing.claimPairing(tv.pairingCode, { userId: alice.user.id });
  // Even with a fresh code for the same device, Bob cannot take it over.
  const code2 = pairing._issueCode(tv.deviceId);
  assert.throws(() => pairing.claimPairing(code2, { userId: bob.user.id }), /Pairing code invalid/);
  assert.ok(pairing.isOwner(tv.deviceId, alice.user.id));
});

test('private catalogues: owner-only, demo public, no enumeration', async () => {
  const { auth, catalogues } = buildAuth();
  const alice = await auth.register({ email: 'alice@example.fi', password: 'long-enough-1' });
  const bob = await auth.register({ email: 'bob@example.fi', password: 'long-enough-1' });
  const priv = catalogues.addFromMetadata('Alice list', [
    { name: 'Sports One', group: 'Sports', streamUrlTemplate: '/live/{username}/{password}/1.m3u8' },
  ], providerHash('provider.example'), alice.user.id);
  catalogues.addFromM3U('Sample (fake data)',
    '#EXTM3U\n#EXTINF:-1 group-title="Sports",Sports One\nhttps://example.com/live/{username}/{password}/s.m3u8\n',
    'sample');

  assert.equal(priv.summary().visibility, 'private');
  assert.ok(catalogues.getForUser(priv.id, alice.user.id));
  assert.equal(catalogues.getForUser(priv.id, bob.user.id), null);
  assert.equal(catalogues.getForUser(priv.id, null), null);
  assert.ok(catalogues.getForUser('sample', null));
  assert.deepEqual(catalogues.listSummaries(null).map((c) => c.id), ['sample']);
  assert.equal(catalogues.listSummaries(alice.user.id).length, 2);
  assert.equal(catalogues.listSummaries(bob.user.id).length, 1);
});

test('delete account cascades devices + private catalogues, kills sessions', async () => {
  const { auth, pairing, catalogues } = buildAuth();
  const alice = await auth.register({ email: 'alice@example.fi', password: 'long-enough-1' });
  const tv = pairing.createPairing({});
  pairing.claimPairing(tv.pairingCode, { userId: alice.user.id });
  const priv = catalogues.addFromMetadata('Alice list', [
    { name: 'Sports One', group: 'Sports', streamUrlTemplate: '/live/{username}/{password}/1.m3u8' },
  ], providerHash('provider.example'), alice.user.id);

  assert.throws(() => auth.deleteAccount(alice.user.id, 'wrong-password'), /Invalid/);
  assert.deepEqual(auth.deleteAccount(alice.user.id, 'long-enough-1'), { deleted: true });
  assert.equal(auth.authenticate(alice.token), null);
  assert.ok(!pairing.deviceExists(tv.deviceId));
  assert.equal(catalogues.getForUser(priv.id, alice.user.id), null);
  assert.throws(() => auth.login({ email: 'alice@example.fi', password: 'long-enough-1' }), /Invalid/);
});

test('password reset request is generic (stub mailer sends nothing)', async () => {
  const { auth } = buildAuth();
  await auth.register({ email: 'alice@example.fi', password: 'long-enough-1' });
  assert.deepEqual(await auth.requestPasswordReset({ email: 'alice@example.fi' }), { accepted: true });
  assert.deepEqual(await auth.requestPasswordReset({ email: 'nobody@example.fi' }), { accepted: true });
});

// ---- HTTP integration: route protection + CORS + health ----
async function withServer(opts, fn) {
  const { server } = buildServer({ passwordParams: FAST, ...opts });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try { await fn(base); } finally { await new Promise((r) => server.close(r)); }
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

test('HTTP: health + demo search public; claim/commands/ingest require auth; cross-user denied', async () => {
  await withServer({}, async (base) => {
    assert.equal((await call(base, 'GET', '/health')).status, 200);
    const demo = await call(base, 'GET', '/catalogues/sample/search?q=sports');
    assert.equal(demo.status, 200);
    assert.ok(demo.json.count > 0);

    // Unauthenticated: claim, ingest, devices all 401.
    assert.equal((await call(base, 'POST', '/pairing/claim', { body: { code: 'ABC123' } })).status, 401);
    assert.equal((await call(base, 'POST', '/catalogues/metadata', { body: { name: 'x', channels: [] } })).status, 401);
    assert.equal((await call(base, 'GET', '/devices')).status, 401);
    assert.equal((await call(base, 'GET', '/auth/me')).status, 401);

    const alice = await call(base, 'POST', '/auth/register',
      { body: { email: 'alice@example.fi', password: 'long-enough-1' } });
    assert.equal(alice.status, 201);
    assert.equal(alice.json.user.totpSetupRequired, true); // mandatory 2FA
    await enableTotp(base, alice.json.token);
    const bob = await call(base, 'POST', '/auth/register',
      { body: { email: 'bob@example.fi', password: 'long-enough-1' } });

    // TV creates pairing (no account), Alice claims, Bob cannot control it.
    const tv = await call(base, 'POST', '/pairing', { body: { deviceName: 'TV', platform: 'webos' } });
    assert.equal(tv.status, 201);
    const claim = await call(base, 'POST', '/pairing/claim',
      { token: alice.json.token, body: { code: tv.json.pairingCode } });
    assert.equal(claim.status, 200);

    const play = { type: 'play', channel: { name: 'Sports One', streamUrlTemplate: '/live/{username}/{password}/1.m3u8' } };
    assert.equal((await call(base, 'POST', `/devices/${tv.json.deviceId}/commands`,
      { token: alice.json.token, body: play })).status, 201);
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

    // Private catalogue ingest + cross-user read denial.
    const cat = await call(base, 'POST', '/catalogues/metadata', {
      token: alice.json.token,
      body: {
        name: 'Alice list', providerHash: providerHash('provider.example'),
        channels: [{ name: 'Sports One', group: 'Sports', streamUrlTemplate: '/live/{username}/{password}/1.m3u8' }],
      },
    });
    assert.equal(cat.status, 201);
    assert.equal((await call(base, 'GET', `/catalogues/${cat.json.id}/search?q=sports`,
      { token: alice.json.token })).status, 200);
    assert.equal((await call(base, 'GET', `/catalogues/${cat.json.id}/search?q=sports`,
      { token: bob.json.token })).status, 404);
    assert.equal((await call(base, 'GET', `/catalogues/${cat.json.id}/search?q=sports`)).status, 404);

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
