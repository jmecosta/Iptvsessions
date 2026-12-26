'use strict';
/* 2FA reset flow: lost/deleted authenticator entry. Reset requires
   recovery code OR provider reauthentication OR email link; old
   secret + recovery codes die, sessions rotate, audited. Regular
   accounts end 2FA-off (optional); admins return to the setup gate. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { buildServer } = require('../server');
const { mintSession, capturingMailer } = require('./passwordless-helper');
const totp = require('../src/totp');
const { enableTotp } = require('./totp-helper');


async function start(opts = {}) {
  const auditLines = [];
  const built = buildServer({
    audit: { log: (event, fields) => auditLines.push({ event, ...fields }) },
    ...opts,
  });
  await new Promise((r) => built.server.listen(0, '127.0.0.1', r));
  return { ...built, auditLines, base: `http://127.0.0.1:${built.server.address().port}` };
}
async function call(base, path, { method = 'GET', token, body } = {}) {
  const res = await fetch(base + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, headers: res.headers, json: await res.json().catch(() => ({})) };
}
async function registerWithTotp(app, email) {
  const reg = mintSession(app, email);
  const { secret, recoveryCodes } = await enableTotp(app.base, reg.json.token);
  return { token: reg.json.token, userId: reg.json.user.id, secret, recoveryCodes };
}

test('reset with recovery code: old secret/recovery dead, session rotates, 2FA off', async () => {
  const app = await start();
  try {
    const { token, secret, recoveryCodes } = await registerWithTotp(app, 'reset-pw@example.fi');
    // Session alone / wrong recovery code is not enough. Passwords do not exist.
    assert.equal((await call(app.base, '/auth/totp/reset', {
      method: 'POST', token, body: {},
    })).status, 401);
    assert.equal((await call(app.base, '/auth/totp/reset', {
      method: 'POST', token, body: { password: 'whatever-123' },
    })).status, 401);
    const reset = await call(app.base, '/auth/totp/reset', {
      method: 'POST', token, body: { recoveryCode: recoveryCodes[0] },
    });
    assert.equal(reset.status, 200);
    assert.equal(reset.json.method, 'recovery_code');
    assert.equal(reset.json.user.totpEnabled, false);
    assert.equal(reset.json.user.totpSetupRequired, false); // optional, non-admin
    assert.notEqual(reset.json.token, token);
    assert.equal((await call(app.base, '/auth/me', { token })).status, 401);
    // Pairing works immediately (no mandatory setup for regular accounts).
    const pair = await call(app.base, '/pairing', { method: 'POST', body: { deviceName: 'TV' } });
    const claim = await call(app.base, '/pairing/claim', {
      method: 'POST', token: reset.json.token, body: { code: pair.json.pairingCode },
    });
    assert.equal(claim.status, 200);
    // Fresh setup issues a different secret.
    const setup = await call(app.base, '/auth/totp/setup', {
      method: 'POST', token: reset.json.token, body: {},
    });
    assert.notEqual(setup.json.secret, secret);
    await call(app.base, '/auth/totp/confirm', {
      method: 'POST', token: reset.json.token,
      body: { code: totp.codeAt(setup.json.secret, Date.now()) },
    });
    // Old recovery codes are dead.
    assert.equal((await call(app.base, '/auth/totp/reset', {
      method: 'POST', token: reset.json.token, body: { recoveryCode: recoveryCodes[1] },
    })).status, 401);
    assert.ok(app.auditLines.some((l) => l.event === 'account.totp_reset' && l.outcome === 'ok:recovery_code'));
    assert.ok(app.auditLines.some((l) => l.event === 'account.totp_reset' && l.outcome === 'denied'));
  } finally { app.server.close(); }
});

test('reset with recovery code (social-only style, no password needed)', async () => {
  const app = await start();
  try {
    const { token, recoveryCodes } = await registerWithTotp(app, 'reset-rc@example.fi');
    const bad = await call(app.base, '/auth/totp/reset', {
      method: 'POST', token, body: { recoveryCode: 'XXXX-XXXX-XXXX' },
    });
    assert.equal(bad.status, 401);
    const reset = await call(app.base, '/auth/totp/reset', {
      method: 'POST', token, body: { recoveryCode: recoveryCodes[1].toLowerCase() },
    });
    assert.equal(reset.status, 200);
    assert.equal(reset.json.method, 'recovery_code');
    assert.equal(reset.json.user.totpSetupRequired, false);
    assert.ok(app.auditLines.some((l) => l.outcome === 'ok:recovery_code'));
  } finally { app.server.close(); }
});

test('reset with Google reauthentication: linked identity only, grant single-use', async () => {
  const profiles = { google: { sub: 'g-reset-1', email: 'reset-g@example.fi', email_verified: true } };
  const fakeHttp = async ({ url }) => {
    if (url.includes('oauth2.googleapis.com/token')) return { status: 200, json: { access_token: 'fake' } };
    if (url.includes('openidconnect.googleapis.com')) return { status: 200, json: profiles.google };
    return { status: 404, json: {} };
  };
  const app = await start({
    oauth: {
      googleClientId: 'fake-google-id', googleClientSecret: 'fake-google-secret',
      redirectBase: 'https://kanalisto.example', frontendUrl: 'https://app.example',
    },
    oauthHttpClient: fakeHttp,
  });
  try {
    // Sign up with Google, enable 2FA, then "delete the authenticator".
    const startFlow = await call(app.base, '/auth/oauth/google/start');
    const state = new URL(startFlow.json.authorizationUrl).searchParams.get('state');
    const callback = await fetch(
      `${app.base}/auth/oauth/google/callback?code=fake&state=${state}`, { redirect: 'manual' });
    const exchangeCode = new URL(callback.headers.get('location')).searchParams.get('oauth_code');
    const session = await call(app.base, '/auth/oauth/exchange', {
      method: 'POST', body: { code: exchangeCode },
    });
    await enableTotp(app.base, session.json.token);

    // Reauth start forces fresh Google sign-in.
    const reauth = await call(app.base, '/auth/totp/reset/google/start', {
      method: 'POST', token: session.json.token, body: {},
    });
    assert.equal(reauth.status, 200);
    const authUrl = new URL(reauth.json.authorizationUrl);
    assert.equal(authUrl.searchParams.get('prompt'), 'login');
    assert.equal(authUrl.searchParams.get('max_age'), '0');
    const cb2 = await fetch(
      `${app.base}/auth/oauth/google/callback?code=fake&state=${authUrl.searchParams.get('state')}`,
      { redirect: 'manual' });
    const resetCode = new URL(cb2.headers.get('location')).searchParams.get('totp_reset_code');
    assert.ok(resetCode, 'callback mints a reset grant, not a session');
    const reset = await call(app.base, '/auth/totp/reset/google', {
      method: 'POST', token: session.json.token, body: { code: resetCode },
    });
    assert.equal(reset.status, 200);
    assert.equal(reset.json.method, 'google_reauth');
    assert.equal(reset.json.user.totpSetupRequired, false);
    // Grant is single-use; old session rotated away.
    assert.equal((await call(app.base, '/auth/totp/reset/google', {
      method: 'POST', token: reset.json.token, body: { code: resetCode },
    })).status, 400);
    assert.equal((await call(app.base, '/auth/me', { token: session.json.token })).status, 401);
    assert.ok(app.auditLines.some((l) => l.outcome === 'ok:google_reauth'));

    // A different Google account cannot reset this account.
    await enableTotp(app.base, reset.json.token);
    profiles.google = { sub: 'g-someone-else', email: 'other@example.fi', email_verified: true };
    const reauth2 = await call(app.base, '/auth/totp/reset/google/start', {
      method: 'POST', token: reset.json.token, body: {},
    });
    const cb3 = await fetch(
      `${app.base}/auth/oauth/google/callback?code=fake&state=${new URL(reauth2.json.authorizationUrl).searchParams.get('state')}`,
      { redirect: 'manual' });
    const loc3 = new URL(cb3.headers.get('location'));
    assert.ok(loc3.searchParams.get('oauth_error'), 'unlinked Google account denied');
    assert.ok(!loc3.searchParams.get('totp_reset_code'));
    const me = await call(app.base, '/auth/me', { token: reset.json.token });
    assert.equal(me.json.user.totpEnabled, true, '2FA untouched by denied reset');
  } finally { app.server.close(); }
});

test('Google reset start requires a linked Google identity', async () => {
  const app = await start({
    oauth: {
      googleClientId: 'fake-google-id', googleClientSecret: 'fake-google-secret',
      redirectBase: 'https://kanalisto.example', frontendUrl: 'https://app.example',
    },
    oauthHttpClient: async () => ({ status: 404, json: {} }),
  });
  try {
    const { token } = await registerWithTotp(app, 'reset-nolink@example.fi');
    const reauth = await call(app.base, '/auth/totp/reset/google/start', {
      method: 'POST', token, body: {},
    });
    assert.equal(reauth.status, 400);
    assert.match(reauth.json.error, /Link this provider first/);
  } finally { app.server.close(); }
});

test('reset by email link: hashed single-use 30-min token, confirm resets 2FA off', async () => {
  const sent = [];
  let now = Date.now();
  const mailer = {
    async sendEmailVerification() { return { queued: true }; },
    async sendTotpReset(msg) { sent.push(msg); return { queued: true }; },
    async sendMagicLink(msg) { sent.push({ kind: 'magic', ...msg }); return { queued: true }; },
  };
  const app = await start({ mailer, now: () => now, publicBaseUrl: 'https://kanalisto.example' });
  try {
    const { token, userId, recoveryCodes } = await registerWithTotp(app, 'reset-mail@example.fi');
    // Session required to request; link goes to the account email only.
    assert.equal((await call(app.base, '/auth/totp/reset/email', { method: 'POST', body: {} })).status, 401);
    const req = await call(app.base, '/auth/totp/reset/email', { method: 'POST', token, body: {} });
    assert.equal(req.status, 200);
    assert.equal(req.json.sent, true);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].email, 'reset-mail@example.fi');
    assert.ok(sent[0].resetUrl.startsWith('https://kanalisto.example/app?totp_reset='));
    const linkToken = new URL(sent[0].resetUrl).searchParams.get('totp_reset');
    // Stored hashed only, never the plaintext token.
    const stored = app.userRepository.getUserById(userId);
    assert.ok(stored.totpResetTokenHash && stored.totpResetTokenHash !== linkToken);
    assert.ok(!JSON.stringify(stored).includes(linkToken));
    // Wrong token denied; 2FA untouched.
    assert.equal((await call(app.base, '/auth/totp/reset/email/confirm', {
      method: 'POST', body: { token: 'bogus-token' },
    })).status, 400);
    assert.equal((await call(app.base, '/auth/me', { token })).json.user.totpEnabled, true);
    // Confirm (no session needed: mailbox control is the proof).
    const reset = await call(app.base, '/auth/totp/reset/email/confirm', {
      method: 'POST', body: { token: linkToken },
    });
    assert.equal(reset.status, 200);
    assert.equal(reset.json.method, 'email_link');
    assert.equal(reset.json.user.totpEnabled, false);
    assert.equal(reset.json.user.totpSetupRequired, false);
    assert.equal((await call(app.base, '/auth/me', { token })).status, 401, 'old session revoked');
    // Single-use: same link again fails.
    assert.equal((await call(app.base, '/auth/totp/reset/email/confirm', {
      method: 'POST', body: { token: linkToken },
    })).status, 400);
    // Old recovery codes dead after re-setup (magic-link sign-in).
    await enableTotp(app.base, reset.json.token);
    const magic = async (extra = {}) => {
      await call(app.base, '/auth/magic-link/request', { method: 'POST', body: { email: 'reset-mail@example.fi' } });
      const t = sent.filter((m) => m.kind === 'magic').at(-1).token;
      return call(app.base, '/auth/magic-link/confirm', { method: 'POST', body: { token: t, ...extra } });
    };
    assert.equal((await magic({ recoveryCode: recoveryCodes[0] })).status, 401);
    assert.equal((await magic()).json.errorCode, 'totp_required');
    const session2 = reset.json.token;
    await call(app.base, '/auth/totp/reset/email', { method: 'POST', token: session2, body: {} });
    const link2 = new URL(sent[sent.length - 1].resetUrl).searchParams.get('totp_reset');
    now += 31 * 60 * 1000;
    assert.equal((await call(app.base, '/auth/totp/reset/email/confirm', {
      method: 'POST', body: { token: link2 },
    })).status, 400);
    assert.ok(app.auditLines.some((l) => l.outcome === 'ok:email_requested'));
    assert.ok(app.auditLines.some((l) => l.outcome === 'ok:email_link'));
    assert.ok(app.auditLines.some((l) => l.outcome === 'denied:email_link'));
  } finally { app.server.close(); }
});

test('reset email: clear 503 when mailer not configured; rate limited when configured', async () => {
  // Default NoopMailer: explicit configuration error, no silent failure.
  const app = await start();
  try {
    const { token } = await registerWithTotp(app, 'reset-nomail@example.fi');
    const res = await call(app.base, '/auth/totp/reset/email', { method: 'POST', token, body: {} });
    assert.equal(res.status, 503);
    assert.equal(res.json.errorCode, 'mailer_not_configured');
    assert.match(res.json.error, /RESEND_API_KEY/);
    assert.ok(app.auditLines.some((l) => l.outcome === 'denied:mailer_not_configured'));
  } finally { app.server.close(); }

  const sent = [];
  const mailer = {
    async sendEmailVerification() { return { queued: true }; },
    async sendTotpReset(msg) { sent.push(msg); return { queued: true }; },
    async sendMagicLink(msg) { sent.push({ kind: 'magic', ...msg }); return { queued: true }; },
  };
  const app2 = await start({ mailer, publicBaseUrl: 'https://kanalisto.example' });
  try {
    const { token } = await registerWithTotp(app2, 'reset-limit@example.fi');
    for (let i = 0; i < 3; i++) {
      assert.equal((await call(app2.base, '/auth/totp/reset/email', {
        method: 'POST', token, body: {},
      })).status, 200);
    }
    assert.equal((await call(app2.base, '/auth/totp/reset/email', {
      method: 'POST', token, body: {},
    })).status, 429);
    assert.equal(sent.length, 3);
    // Each new request invalidates the previous link.
    const first = new URL(sent[0].resetUrl).searchParams.get('totp_reset');
    assert.equal((await call(app2.base, '/auth/totp/reset/email/confirm', {
      method: 'POST', body: { token: first },
    })).status, 400);
  } finally { app2.server.close(); }
});

test('signed-out lockout: reset email by address, generic response', async () => {
  const sent = [];
  const mailer = {
    async sendEmailVerification() { return { queued: true }; },
    async sendTotpReset(msg) { sent.push(msg); return { queued: true }; },
    async sendMagicLink(msg) { sent.push({ kind: 'magic', ...msg }); return { queued: true }; },
  };
  const app = await start({ mailer, publicBaseUrl: 'https://kanalisto.example' });
  try {
    await registerWithTotp(app, 'locked-out@example.fi');
    const known = await call(app.base, '/auth/totp/reset/email/request', {
      method: 'POST', body: { email: 'locked-out@example.fi' },
    });
    assert.equal(known.status, 200);
    assert.deepEqual(known.json, { ok: true });
    assert.equal(sent.length, 1);
    // Unknown address: identical generic response, nothing sent.
    const unknown = await call(app.base, '/auth/totp/reset/email/request', {
      method: 'POST', body: { email: 'nobody@example.fi' },
    });
    assert.equal(unknown.status, 200);
    assert.deepEqual(unknown.json, { ok: true });
    assert.equal(sent.length, 1);
    // The emailed link completes the reset (2FA off for regular accounts).
    const linkToken = new URL(sent[0].resetUrl).searchParams.get('totp_reset');
    const confirm = await call(app.base, '/auth/totp/reset/email/confirm', {
      method: 'POST', body: { token: linkToken },
    });
    assert.equal(confirm.status, 200);
    assert.equal(confirm.json.user.totpSetupRequired, false);
  } finally { app.server.close(); }
});
