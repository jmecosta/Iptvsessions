'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { buildServer } = require('../server');
const { DataProtector } = require('../src/data-protection');
const totp = require('../src/totp');

const FAST = { N: 1024, r: 8, p: 1, keylen: 32 };
const PROTECTOR = new DataProtector({
  pepper: 'test-pepper-at-least-32-characters-long',
  encryptionKey: Buffer.alloc(32, 9).toString('base64'),
});

async function start(opts = {}) {
  const built = buildServer({ passwordParams: FAST, protector: PROTECTOR, ...opts });
  await new Promise((r) => built.server.listen(0, '127.0.0.1', r));
  return { ...built, base: `http://127.0.0.1:${built.server.address().port}` };
}
async function call(base, path, { method = 'GET', token, body } = {}) {
  const res = await fetch(base + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, headers: res.headers, json: await res.json().catch(() => ({})) };
}

test('email/subject stored hashed+encrypted only; export + delete cascade', async () => {
  const app = await start();
  try {
    const reg = await call(app.base, '/auth/register', {
      method: 'POST', body: { email: 'Person@Example.fi', password: 'long-password-1' },
    });
    assert.equal(reg.status, 201);
    assert.equal(reg.json.user.email, 'person@example.fi'); // transient display
    const stored = JSON.stringify([...app.userRepository.users.values()]);
    assert.ok(!stored.includes('person@example.fi'), 'no plaintext email at rest');
    assert.ok(stored.includes('emailHash') && stored.includes('aes-256-gcm'));
    // Security headers on API responses.
    assert.match(reg.headers.get('content-security-policy'), /frame-ancestors 'none'/);
    assert.equal(reg.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(reg.headers.get('cache-control'), 'no-store');
    const token = reg.json.token;
    const exp = await call(app.base, '/auth/me/export', { token });
    assert.equal(exp.status, 200);
    assert.equal(exp.json.account.email, 'person@example.fi');
    assert.ok(!JSON.stringify(exp.json).includes('passwordHash'));
    assert.ok(!JSON.stringify(exp.json).includes('emailHash'));
    assert.equal(exp.json.account.shareTrending, false); // consent in export
    assert.equal(exp.json.catalogues, undefined); // zero catalogue metadata
    const del = await call(app.base, '/auth/me', {
      method: 'DELETE', token, body: { password: 'long-password-1' },
    });
    assert.equal(del.status, 200);
    assert.equal(app.userRepository.countUsers(), 0);
    assert.equal(app.sessionRepository.countSessions(), 0);
  } finally { app.server.close(); }
});

test('legacy plaintext user/identity rows migrate to hashed', async () => {
  const { InMemoryUserRepository } = require('../src/repositories/in-memory-user-repository');
  const { InMemorySessionRepository } = require('../src/repositories/in-memory-session-repository');
  const { AuthService } = require('../src/services/auth-service');
  const users = new InMemoryUserRepository();
  users.saveUser({ id: 'old1', email: 'old@example.fi', passwordHash: null, emailVerified: false, createdAt: 't' });
  const auth = new AuthService({
    userRepository: users, sessionRepository: new InMemorySessionRepository(),
    passwordParams: FAST, protector: PROTECTOR,
  });
  const migrated = users.getUserById('old1');
  assert.equal(migrated.email, undefined);
  assert.equal(migrated.emailVerified, true); // grandfathered
  assert.equal(auth.getAccountByEmail('old@example.fi').id, 'old1');
  assert.equal(auth.publicUser(migrated).email, 'old@example.fi');
});

test('email confirmation: hashed token, unverified limits with mailer', async () => {
  const sent = [];
  const mailer = {
    async sendEmailVerification(msg) { sent.push(msg); return { queued: true }; },
    async sendPasswordReset() { return { queued: true }; },
  };
  const app = await start({ mailer });
  try {
    const reg = await call(app.base, '/auth/register', {
      method: 'POST', body: { email: 'new@example.fi', password: 'long-password-1' },
    });
    assert.equal(reg.json.user.emailVerified, false);
    assert.equal(sent.length, 1);
    const stored = JSON.stringify([...app.userRepository.users.values()]);
    assert.ok(!stored.includes(sent[0].token), 'verify token hashed at rest');
    await require('./totp-helper').enableTotp(app.base, reg.json.token);
    // Unverified cannot pair.
    const pair = await call(app.base, '/pairing', { method: 'POST', body: { deviceName: 'TV' } });
    const claim = await call(app.base, '/pairing/claim', {
      method: 'POST', token: reg.json.token, body: { code: pair.json.pairingCode },
    });
    assert.equal(claim.status, 403);
    assert.equal(claim.json.errorCode, 'email_unverified');
    const verify = await call(app.base, '/auth/verify-email', {
      method: 'POST', body: { token: sent[0].token },
    });
    assert.equal(verify.status, 200);
    const claim2 = await call(app.base, '/pairing/claim', {
      method: 'POST', token: reg.json.token, body: { code: pair.json.pairingCode },
    });
    assert.equal(claim2.status, 200);
    // Token single-use.
    const again = await call(app.base, '/auth/verify-email', {
      method: 'POST', body: { token: sent[0].token },
    });
    assert.equal(again.status, 400);
  } finally { app.server.close(); }
});

test('TOTP setup/confirm/login/recovery single-use', async () => {
  const app = await start();
  try {
    const reg = await call(app.base, '/auth/register', {
      method: 'POST', body: { email: 'totp@example.fi', password: 'long-password-1' },
    });
    const setup = await call(app.base, '/auth/totp/setup', { method: 'POST', token: reg.json.token, body: {} });
    assert.equal(setup.status, 200);
    const code = totp.codeAt(setup.json.secret, Date.now());
    const confirm = await call(app.base, '/auth/totp/confirm', {
      method: 'POST', token: reg.json.token, body: { code },
    });
    assert.equal(confirm.status, 200);
    assert.equal(confirm.json.recoveryCodes.length, 8);
    const stored = JSON.stringify([...app.userRepository.users.values()]);
    assert.ok(!stored.includes(setup.json.secret), 'totp secret encrypted');
    assert.ok(!stored.includes(confirm.json.recoveryCodes[0]), 'recovery hashed');
    const noCode = await call(app.base, '/auth/login', {
      method: 'POST', body: { email: 'totp@example.fi', password: 'long-password-1' },
    });
    assert.equal(noCode.status, 401);
    assert.equal(noCode.json.errorCode, 'totp_required');
    const withCode = await call(app.base, '/auth/login', {
      method: 'POST',
      body: { email: 'totp@example.fi', password: 'long-password-1', totpCode: totp.codeAt(setup.json.secret, Date.now()) },
    });
    assert.equal(withCode.status, 200);
    const recovery = confirm.json.recoveryCodes[0];
    const withRecovery = await call(app.base, '/auth/login', {
      method: 'POST',
      body: { email: 'totp@example.fi', password: 'long-password-1', recoveryCode: recovery },
    });
    assert.equal(withRecovery.status, 200);
    const reuse = await call(app.base, '/auth/login', {
      method: 'POST',
      body: { email: 'totp@example.fi', password: 'long-password-1', recoveryCode: recovery },
    });
    assert.equal(reuse.status, 401); // single-use
  } finally { app.server.close(); }
});

test('admin: allowlist + mandatory 2FA, pseudonymous list, disable/delete audited', async () => {
  const auditLines = [];
  const { AuditLogger } = require('../src/audit-log');
  const audit = new AuditLogger({ protector: PROTECTOR, sink: (l) => auditLines.push(l) });
  const app = await start({ adminEmails: ['admin@example.fi'], audit });
  try {
    const admin = await call(app.base, '/auth/register', {
      method: 'POST', body: { email: 'admin@example.fi', password: 'long-password-1' },
    });
    const user = await call(app.base, '/auth/register', {
      method: 'POST', body: { email: 'user@example.fi', password: 'long-password-1' },
    });
    // Non-admin forbidden; admin without 2FA blocked with setup code.
    assert.equal((await call(app.base, '/admin/users', { token: user.json.token })).status, 403);
    const blocked = await call(app.base, '/admin/users', { token: admin.json.token });
    assert.equal(blocked.status, 403);
    assert.equal(blocked.json.errorCode, 'totp_setup_required');
    // Enable admin 2FA, re-login with code.
    const setup = await call(app.base, '/auth/totp/setup', { method: 'POST', token: admin.json.token, body: {} });
    await call(app.base, '/auth/totp/confirm', {
      method: 'POST', token: admin.json.token,
      body: { code: totp.codeAt(setup.json.secret, Date.now()) },
    });
    const adminLogin = await call(app.base, '/auth/login', {
      method: 'POST',
      body: { email: 'admin@example.fi', password: 'long-password-1', totpCode: totp.codeAt(setup.json.secret, Date.now()) },
    });
    const list = await call(app.base, '/admin/users', { token: adminLogin.json.token });
    assert.equal(list.status, 200);
    assert.equal(list.json.users.length, 2);
    assert.ok(!JSON.stringify(list.json).includes('admin@example.fi') && !JSON.stringify(list.json).includes('user@example.fi'), 'masked only');
    assert.ok(list.json.users[0].idHash && list.json.users[0].plan === 'trial');
    const target = list.json.users.find((u) => !u.isAdmin);
    const disable = await call(app.base, `/admin/users/${target.id}/disable`,
      { method: 'POST', token: adminLogin.json.token, body: {} });
    assert.equal(disable.json.status, 'disabled');
    const userLogin = await call(app.base, '/auth/login', {
      method: 'POST', body: { email: 'user@example.fi', password: 'long-password-1' },
    });
    assert.equal(userLogin.status, 401); // disabled cannot sign in
    const del = await call(app.base, `/admin/users/${target.id}`,
      { method: 'DELETE', token: adminLogin.json.token });
    assert.equal(del.status, 200);
    assert.ok(auditLines.some((l) => l.includes('admin.delete_user')));
    assert.ok(!auditLines.join('').includes('@example.fi'), 'audit log has no PII');
  } finally { app.server.close(); }
});

test('facebook hidden, google only; retention prunes expired', async () => {
  const app = await start({
    oauth: { googleClientId: 'g', googleClientSecret: 's', facebookClientId: 'f', facebookClientSecret: 's', redirectBase: 'https://x.example' },
  });
  try {
    const providers = await call(app.base, '/auth/providers');
    assert.deepEqual(providers.json.providers, [{ name: 'google', enabled: true }]);
    assert.equal(providers.json.mailerEnabled, false); // no mailer in test env
    const fb = await call(app.base, '/auth/oauth/facebook/start');
    assert.equal(fb.status, 404);
    // Retention: expired session/relay/code pruned.
    app.sessionRepository.saveSession({ tokenHash: 'old', userId: 'x', createdAt: 0, expiresAt: Date.now() - 1 });
    app.relayRepository.save({ id: 'r', deviceId: 'd', ciphertext: 'c', expiresAt: Date.now() - 1 });
    const result = app.retentionService.prune();
    assert.equal(result.sessions, 1);
    assert.equal(result.relays, 1);
  } finally { app.server.close(); }
});

test('production refuses boot without pepper/encryption key; card fields rejected', () => {
  assert.throws(() => new DataProtector({ production: true }), /DATA_PEPPER/);
  assert.throws(() => new DataProtector({
    production: true, pepper: 'x'.repeat(40),
  }), /DATA_ENCRYPTION_KEY/);
  const { assertNoCardData } = require('../src/validation');
  assert.throws(() => assertNoCardData({ cardNumber: '4242' }), /hosted checkout/);
  assert.doesNotThrow(() => assertNoCardData({ plan: 'yearly' }));
  // Key rotation: old envelope decrypts with previous key.
  const oldKey = Buffer.alloc(32, 1).toString('base64');
  const newKey = Buffer.alloc(32, 2).toString('base64');
  const before = new DataProtector({ pepper: 'p'.repeat(40), encryptionKey: oldKey });
  const envelope = before.encryptJson({ hello: 'world' });
  const after = new DataProtector({
    pepper: 'p'.repeat(40), encryptionKey: newKey, previousKeys: [oldKey],
  });
  assert.deepEqual(after.decryptJson(envelope), { hello: 'world' });
  assert.ok(crypto.randomBytes(1));
});

test('2FA mandatory for all: pair/playlist/admin blocked until setup, no disable', async () => {
  const app = await start({ adminEmails: ['boss@example.fi'] });
  try {
    const reg = await call(app.base, '/auth/register', {
      method: 'POST', body: { email: 'boss@example.fi', password: 'long-password-1' },
    });
    assert.equal(reg.json.user.totpEnabled, false);
    assert.equal(reg.json.user.totpSetupRequired, true);
    const me = await call(app.base, '/auth/me', { token: reg.json.token });
    assert.equal(me.json.user.totpSetupRequired, true); // existing-session prompt
    const pair = await call(app.base, '/pairing', { method: 'POST', body: { deviceName: 'TV' } });
    const claim = await call(app.base, '/pairing/claim', {
      method: 'POST', token: reg.json.token, body: { code: pair.json.pairingCode },
    });
    assert.equal(claim.status, 403);
    assert.equal(claim.json.errorCode, 'totp_setup_required');
    const admin = await call(app.base, '/admin/users', { token: reg.json.token });
    assert.equal(admin.status, 403);
    assert.equal(admin.json.errorCode, 'totp_setup_required');
    const ingest = await call(app.base, '/catalogues/metadata', {
      method: 'POST', token: reg.json.token, body: { name: 'x', channels: [] },
    });
    assert.equal(ingest.status, 410); // catalogue storage removed entirely
    assert.equal(ingest.json.errorCode, 'catalogue_gone');
    // Setup: otpauth URL carries no email and fits the on-device QR.
    const setup = await call(app.base, '/auth/totp/setup', {
      method: 'POST', token: reg.json.token, body: {},
    });
    assert.ok(setup.json.otpauthUrl.startsWith('otpauth://totp/Kanalisto:account?secret='));
    assert.ok(!setup.json.otpauthUrl.includes('@'));
    assert.ok(setup.json.otpauthUrl.length <= 106);
    const confirm = await call(app.base, '/auth/totp/confirm', {
      method: 'POST', token: reg.json.token,
      body: { code: totp.codeAt(setup.json.secret, Date.now()) },
    });
    assert.equal(confirm.json.totpSetupRequired, false);
    assert.equal(confirm.json.recoveryCodes.length, 8);
    const claim2 = await call(app.base, '/pairing/claim', {
      method: 'POST', token: reg.json.token, body: { code: pair.json.pairingCode },
    });
    assert.equal(claim2.status, 200);
    assert.equal((await call(app.base, '/admin/users', { token: reg.json.token })).status, 200);
    // No opt-out, even with password + valid code.
    const disable = await call(app.base, '/auth/totp/disable', {
      method: 'POST', token: reg.json.token,
      body: { password: 'long-password-1', totpCode: totp.codeAt(setup.json.secret, Date.now()) },
    });
    assert.equal(disable.status, 400);
    assert.match(disable.json.error, /required for every/);
    // Google/social accounts get the same forced-setup flag.
    const social = app.authService.createSocialAccount(
      { email: 'google@example.fi', emailVerified: true });
    const issued = app.authService.issueSessionForUser(social, 'google@example.fi');
    assert.equal(issued.user.totpSetupRequired, true);
  } finally { app.server.close(); }
});

test('admin area: search/detail/reveal/reset-2fa/verify/resend/audit', async () => {
  const sent = [];
  const mailer = { async sendEmailVerification(m) { sent.push(m); return { queued: true }; },
    async sendTotpReset() { return { queued: true }; },
    async sendPasswordReset() { return { queued: true }; } };
  const auditLines = [];
  const { AuditLogger } = require('../src/audit-log');
  const audit = new AuditLogger({ protector: PROTECTOR, sink: (l) => auditLines.push(l) });
  const app = await start({ adminEmails: ['boss@example.fi'], audit, mailer });
  try {
    const admin = await call(app.base, '/auth/register', { method: 'POST',
      body: { email: 'boss@example.fi', password: 'long-password-1' } });
    const setup = await call(app.base, '/auth/totp/setup', { method: 'POST', token: admin.json.token, body: {} });
    await call(app.base, '/auth/totp/confirm', { method: 'POST', token: admin.json.token,
      body: { code: totp.codeAt(setup.json.secret, Date.now()) } });
    const login = await call(app.base, '/auth/login', { method: 'POST',
      body: { email: 'boss@example.fi', password: 'long-password-1',
        totpCode: totp.codeAt(setup.json.secret, Date.now()) } });
    const tok = login.json.token;
    const user = await call(app.base, '/auth/register', { method: 'POST',
      body: { email: 'person@example.fi', password: 'long-password-1' } });
    const usetup = await call(app.base, '/auth/totp/setup', { method: 'POST', token: user.json.token, body: {} });
    await call(app.base, '/auth/totp/confirm', { method: 'POST', token: user.json.token,
      body: { code: totp.codeAt(usetup.json.secret, Date.now()) } });
    const search = await call(app.base, '/admin/users?q=unverified', { token: tok });
    assert.equal(search.json.users.length, 2); // both unverified w/ mailer
    assert.ok(search.json.users.every((u) => u.emailMasked.includes('•••@')));
    assert.ok(!JSON.stringify(search.json).includes('person@example.fi'));
    const target = search.json.users.find((u) => !u.isAdmin);
    const detail = await call(app.base, `/admin/users/${target.id}`, { token: tok });
    assert.equal(detail.status, 200);
    assert.ok(Array.isArray(detail.json.devices));
    assert.equal(detail.json.catalogues, undefined); // admin: no catalogues
    assert.equal(detail.json.user.catalogues, undefined);
    const reveal = await call(app.base, `/admin/users/${target.id}/reveal-email`,
      { method: 'POST', token: tok, body: {} });
    assert.equal(reveal.json.email, 'person@example.fi');
    const before = sent.length;
    const resend = await call(app.base, `/admin/users/${target.id}/resend-confirmation`,
      { method: 'POST', token: tok, body: {} });
    assert.equal(resend.json.sent, true); assert.equal(sent.length, before + 1);
    const mark = await call(app.base, `/admin/users/${target.id}/mark-verified`,
      { method: 'POST', token: tok, body: {} });
    assert.equal(mark.json.emailVerified, true);
    const reset = await call(app.base, `/admin/users/${target.id}/reset-2fa`,
      { method: 'POST', token: tok, body: {} });
    assert.equal(reset.json.reset, true);
    const after = await call(app.base, `/admin/users/${target.id}`, { token: tok });
    assert.equal(after.json.user.totpEnabled, false);
    assert.equal(after.json.user.emailVerified, true);
    const auditRes = await call(app.base, '/admin/audit', { token: tok });
    const events = auditRes.json.entries.map((e) => e.audit);
    for (const e of ['admin.reveal_email_user'.replace('_user',''), 'admin.reset_2fa_user',
      'admin.mark_verified_user', 'admin.resend_confirmation_user']) {
      assert.ok(events.includes(e), e);
    }
    assert.ok(!JSON.stringify(auditRes.json).includes('@example.fi'), 'audit no PII');
    assert.ok(auditRes.json.entries.every((e) => !e.target || /^[a-f0-9]+$/.test(e.target)));
  } finally { app.server.close(); }
});
