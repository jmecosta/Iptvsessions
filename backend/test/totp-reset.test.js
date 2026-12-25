'use strict';
/* 2FA reset flow: lost/deleted authenticator entry. Reset requires
   password OR recovery code OR Google reauthentication; old secret +
   recovery codes die, sessions rotate, setup gate returns, audited.
   Fake accounts/secrets only. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { buildServer } = require('../server');
const totp = require('../src/totp');
const { enableTotp } = require('./totp-helper');

const FAST = { N: 1024, r: 8, p: 1, keylen: 32 };

async function start(opts = {}) {
  const auditLines = [];
  const built = buildServer({
    passwordParams: FAST,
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
  const reg = await call(app.base, '/auth/register', {
    method: 'POST', body: { email, password: 'long-password-1' },
  });
  const { secret, recoveryCodes } = await enableTotp(app.base, reg.json.token);
  return { token: reg.json.token, userId: reg.json.user.id, secret, recoveryCodes };
}

test('reset with password: old secret/recovery dead, session rotates, gate returns', async () => {
  const app = await start();
  try {
    const { token, secret, recoveryCodes } = await registerWithTotp(app, 'reset-pw@example.fi');
    // Session alone / wrong password is not enough.
    assert.equal((await call(app.base, '/auth/totp/reset', {
      method: 'POST', token, body: {},
    })).status, 401);
    assert.equal((await call(app.base, '/auth/totp/reset', {
      method: 'POST', token, body: { password: 'wrong-password-1' },
    })).status, 401);

    const reset = await call(app.base, '/auth/totp/reset', {
      method: 'POST', token, body: { password: 'long-password-1' },
    });
    assert.equal(reset.status, 200);
    assert.equal(reset.json.reset, true);
    assert.equal(reset.json.method, 'password');
    assert.equal(reset.json.user.totpEnabled, false);
    assert.equal(reset.json.user.totpSetupRequired, true);
    assert.notEqual(reset.json.token, token);
    // Old session revoked; new session is gated into setup.
    assert.equal((await call(app.base, '/auth/me', { token })).status, 401);
    const me = await call(app.base, '/auth/me', { token: reset.json.token });
    assert.equal(me.json.user.totpSetupRequired, true);
    // Old TOTP code + old recovery code no longer sign in: password
    // login succeeds without a second factor only because setup is
    // pending again (and pair/playlist stay blocked until re-setup).
    const pair = await call(app.base, '/pairing', { method: 'POST', body: { deviceName: 'TV' } });
    const claim = await call(app.base, '/pairing/claim', {
      method: 'POST', token: reset.json.token, body: { code: pair.json.pairingCode },
    });
    assert.equal(claim.json.errorCode, 'totp_setup_required');
    // Fresh setup issues a different secret; old code cannot confirm it.
    const setup = await call(app.base, '/auth/totp/setup', {
      method: 'POST', token: reset.json.token, body: {},
    });
    assert.notEqual(setup.json.secret, secret);
    const oldCode = await call(app.base, '/auth/totp/confirm', {
      method: 'POST', token: reset.json.token,
      body: { code: totp.codeAt(secret, Date.now()) },
    });
    // (Only meaningful if the old code differs from the new secret's.)
    if (totp.codeAt(secret, Date.now()) !== totp.codeAt(setup.json.secret, Date.now())) {
      assert.equal(oldCode.status, 400);
    }
    const confirm = await call(app.base, '/auth/totp/confirm', {
      method: 'POST', token: reset.json.token,
      body: { code: totp.codeAt(setup.json.secret, Date.now()) },
    });
    assert.equal(confirm.status, 200);
    // Old recovery codes are dead at login.
    const loginOldRecovery = await call(app.base, '/auth/login', {
      method: 'POST',
      body: { email: 'reset-pw@example.fi', password: 'long-password-1', recoveryCode: recoveryCodes[0] },
    });
    assert.equal(loginOldRecovery.status, 401);
    assert.ok(app.auditLines.some((l) => l.event === 'account.totp_reset' && l.outcome === 'ok:password'));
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
    assert.equal(reset.json.user.totpSetupRequired, true);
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
    assert.equal(reset.json.user.totpSetupRequired, true);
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
    assert.match(reauth.json.error, /Link Google first/);
  } finally { app.server.close(); }
});
