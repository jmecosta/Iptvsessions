'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { AuthService } = require('../src/services/auth-service');
const { OAuthService } = require('../src/services/oauth-service');
const { GoogleOAuthProvider, FacebookOAuthProvider } = require('../src/services/oauth-providers');
const { InMemoryUserRepository } = require('../src/repositories/in-memory-user-repository');
const { InMemorySessionRepository } = require('../src/repositories/in-memory-session-repository');
const { InMemoryIdentityRepository } = require('../src/repositories/in-memory-identity-repository');
const { buildServer } = require('../server');

const FAST = { N: 1024, r: 8, p: 1, keylen: 32 };

// Fake provider HTTP: token + userinfo, no network, fake secrets only.
function fakeHttp(profiles = {}) {
  const calls = [];
  const http = async ({ method, url, headers, body }) => {
    calls.push({ method, url, headers, body });
    if (url.includes('oauth2.googleapis.com/token')) {
      const params = new URLSearchParams(body);
      assert.equal(params.get('grant_type'), 'authorization_code');
      assert.ok(params.get('code_verifier'), 'PKCE verifier sent to Google');
      return { status: 200, json: { access_token: 'fake-google-access-token' } };
    }
    if (url.includes('openidconnect.googleapis.com/v1/userinfo')) {
      assert.equal(headers.Authorization, 'Bearer fake-google-access-token');
      return { status: 200, json: profiles.google };
    }
    if (url.includes('graph.facebook.com') && url.includes('/oauth/access_token')) {
      return { status: 200, json: { access_token: 'fake-facebook-access-token' } };
    }
    if (url.includes('graph.facebook.com') && url.includes('/me')) {
      return { status: 200, json: profiles.facebook };
    }
    return { status: 404, json: {} };
  };
  http.calls = calls;
  return http;
}

function buildOAuth({ profiles, configured = true, now } = {}) {
  const userRepository = new InMemoryUserRepository();
  const sessionRepository = new InMemorySessionRepository();
  const identityRepository = new InMemoryIdentityRepository();
  const auth = new AuthService({ userRepository, sessionRepository, passwordParams: FAST, now });
  const oauth = new OAuthService({
    providers: [
      new GoogleOAuthProvider(configured ? { clientId: 'fake-google-id', clientSecret: 'fake-google-secret' } : {}),
      new FacebookOAuthProvider(configured ? { clientId: 'fake-fb-id', clientSecret: 'fake-fb-secret' } : {}),
    ],
    identityRepository,
    authService: auth,
    redirectBase: configured ? 'https://kanalisto.example' : '',
    frontendUrl: 'https://app.example',
    httpClient: fakeHttp(profiles),
    now,
    enabledProviders: ['google', 'facebook'],
  });
  return { auth, oauth, userRepository, sessionRepository, identityRepository };
}

function stateFrom(authorizationUrl) {
  return new URL(authorizationUrl).searchParams.get('state');
}

test('disabled providers: listed disabled, begin throws 503, no crash', () => {
  const { oauth } = buildOAuth({ configured: false });
  assert.deepEqual(oauth.listProviders(), [
    { name: 'google', enabled: false },
    { name: 'facebook', enabled: false },
  ]);
  assert.throws(() => oauth.begin('google'), /not configured/);
  assert.throws(() => oauth.begin('myspace'), /Unknown sign-in provider/);
});

test('google flow: PKCE+state+nonce in URL, new user, session via exchange', async () => {
  const { auth, oauth, identityRepository } = buildOAuth({
    profiles: { google: { sub: 'g-1', email: 'Jorge@Example.fi', email_verified: true, name: 'Jorge' } },
  });
  const { authorizationUrl } = oauth.begin('google');
  const url = new URL(authorizationUrl);
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.ok(url.searchParams.get('code_challenge'));
  assert.ok(url.searchParams.get('nonce'));
  assert.equal(url.searchParams.get('redirect_uri'), 'https://kanalisto.example/auth/oauth/google/callback');

  const { exchangeCode } = await oauth.complete('google', {
    code: 'fake-code', state: stateFrom(authorizationUrl),
  });
  const session = oauth.exchange(exchangeCode);
  assert.equal(session.user.email, 'jorge@example.fi');
  assert.equal(session.user.emailVerified, true);
  assert.equal(auth.authenticate(session.token).id, session.user.id);
  // Exchange code is single-use.
  assert.throws(() => oauth.exchange(exchangeCode), /expired or invalid/);
  // No provider access token stored anywhere.
  const stored = JSON.stringify([...identityRepository.identities.values()]);
  assert.ok(!stored.includes('fake-google-access-token'));
  assert.ok(!stored.includes('fake-google-secret'));
});

test('state mismatch / reuse / expiry rejected', async () => {
  let now = 1000000;
  const { oauth } = buildOAuth({
    profiles: { google: { sub: 'g-1', email: 'a@example.fi', email_verified: true } },
    now: () => now,
  });
  const { authorizationUrl } = oauth.begin('google');
  await assert.rejects(
    oauth.complete('google', { code: 'x', state: 'forged-state' }), /state expired or invalid/);
  const state = stateFrom(authorizationUrl);
  await oauth.complete('google', { code: 'x', state });
  await assert.rejects(oauth.complete('google', { code: 'x', state }), /state expired or invalid/);
  const second = oauth.begin('google');
  now += 11 * 60 * 1000; // past 10-min state TTL
  await assert.rejects(
    oauth.complete('google', { code: 'x', state: stateFrom(second.authorizationUrl) }),
    /state expired or invalid/);
  await assert.rejects(
    oauth.complete('google', { error: 'access_denied', state: 'whatever' }), /cancelled or denied/);
});

test('verified email links to existing password account; password login still works', async () => {
  const { auth, oauth } = buildOAuth({
    profiles: { google: { sub: 'g-9', email: 'jorge@example.fi', email_verified: true } },
  });
  const reg = await auth.register({ email: 'jorge@example.fi', password: 'long-enough-1' });
  const { authorizationUrl } = oauth.begin('google');
  const { exchangeCode } = await oauth.complete('google', { code: 'c', state: stateFrom(authorizationUrl) });
  const session = oauth.exchange(exchangeCode);
  assert.equal(session.user.id, reg.user.id, 'same account, not a duplicate');
  assert.deepEqual(oauth.listLinked(reg.user.id).map((i) => i.provider), ['google']);
  const login = auth.login({ email: 'jorge@example.fi', password: 'long-enough-1' });
  assert.equal(login.user.id, reg.user.id);
});

test('facebook unverified email cannot hijack password account; link mode works', async () => {
  const { auth, oauth } = buildOAuth({
    profiles: { facebook: { id: 'fb-1', email: 'jorge@example.fi', name: 'Jorge' } },
  });
  const reg = await auth.register({ email: 'jorge@example.fi', password: 'long-enough-1' });
  const attempt = oauth.begin('facebook');
  await assert.rejects(
    oauth.complete('facebook', { code: 'c', state: stateFrom(attempt.authorizationUrl) }),
    /already exists\. Sign in/);
  // Signed-in link mode attaches it.
  const link = oauth.begin('facebook', { linkUserId: reg.user.id });
  const { exchangeCode } = await oauth.complete('facebook', { code: 'c', state: stateFrom(link.authorizationUrl) });
  assert.equal(oauth.exchange(exchangeCode).user.id, reg.user.id);
  assert.deepEqual(oauth.listLinked(reg.user.id).map((i) => i.provider), ['facebook']);
});

test('facebook new user; duplicate identity signs into same account; no email rejected', async () => {
  const profiles = { facebook: { id: 'fb-2', email: 'new@example.fi', name: 'New' } };
  const { oauth, userRepository } = buildOAuth({ profiles });
  const first = oauth.begin('facebook');
  const s1 = oauth.exchange((await oauth.complete('facebook', { code: 'c', state: stateFrom(first.authorizationUrl) })).exchangeCode);
  const second = oauth.begin('facebook');
  const s2 = oauth.exchange((await oauth.complete('facebook', { code: 'c', state: stateFrom(second.authorizationUrl) })).exchangeCode);
  assert.equal(s1.user.id, s2.user.id);
  assert.equal(userRepository.countUsers(), 1);

  profiles.facebook = { id: 'fb-3', name: 'No Email' };
  const third = oauth.begin('facebook');
  await assert.rejects(
    oauth.complete('facebook', { code: 'c', state: stateFrom(third.authorizationUrl) }),
    /did not share an email/);
});

test('identity linked to another account cannot be re-linked (409)', async () => {
  const { auth, oauth } = buildOAuth({
    profiles: { google: { sub: 'g-1', email: 'one@example.fi', email_verified: true } },
  });
  const first = oauth.begin('google');
  await oauth.complete('google', { code: 'c', state: stateFrom(first.authorizationUrl) });
  const other = await auth.register({ email: 'two@example.fi', password: 'long-enough-1' });
  const link = oauth.begin('google', { linkUserId: other.user.id });
  await assert.rejects(
    oauth.complete('google', { code: 'c', state: stateFrom(link.authorizationUrl) }),
    /already linked to another/);
});

test('unlink: works with password, blocked for only sign-in method', async () => {
  const { auth, oauth } = buildOAuth({
    profiles: { google: { sub: 'g-1', email: 'jorge@example.fi', email_verified: true } },
  });
  const start = oauth.begin('google');
  const session = oauth.exchange((await oauth.complete('google', { code: 'c', state: stateFrom(start.authorizationUrl) })).exchangeCode);
  assert.throws(() => oauth.unlink(session.user.id, 'google'), /only sign-in method/);
  assert.throws(() => oauth.unlink(session.user.id, 'facebook'), /not linked/);
  // Social-only account: password login fails, delete needs DELETE confirm.
  assert.throws(() => auth.login({ email: 'jorge@example.fi', password: 'whatever-long' }), /Invalid/);
  assert.throws(() => auth.deleteAccount(session.user.id, 'wrong'), /Invalid/);
  assert.ok(auth.deleteAccount(session.user.id, 'DELETE').deleted);
});

test('HTTP routes: providers list, start, callback redirect, exchange, identities', async () => {
  const { server } = buildServer({
    passwordParams: FAST,
    oauth: {
      googleClientId: 'fake-google-id', googleClientSecret: 'fake-google-secret',
      redirectBase: 'https://kanalisto.example', frontendUrl: 'https://app.example',
    },
    oauthHttpClient: fakeHttp({ google: { sub: 'g-1', email: 'jorge@example.fi', email_verified: true } }),
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const providers = await (await fetch(`${base}/auth/providers`)).json();
    // Facebook login UI/provider hidden for now: Google only.
    assert.deepEqual(providers.providers, [
      { name: 'google', enabled: true },
    ]);
    const start = await (await fetch(`${base}/auth/oauth/google/start`)).json();
    const state = stateFrom(start.authorizationUrl);
    const callback = await fetch(`${base}/auth/oauth/google/callback?code=fake&state=${state}`, { redirect: 'manual' });
    assert.equal(callback.status, 302);
    const location = new URL(callback.headers.get('location'));
    assert.equal(location.origin, 'https://app.example');
    assert.ok(!location.search.includes('token'), 'session token must not be in URL');
    const exchange = await (await fetch(`${base}/auth/oauth/exchange`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: location.searchParams.get('oauth_code') }),
    })).json();
    assert.equal(exchange.user.email, 'jorge@example.fi');
    const identities = await (await fetch(`${base}/auth/identities`, {
      headers: { Authorization: `Bearer ${exchange.token}` },
    })).json();
    assert.deepEqual(identities.identities.map((i) => i.provider), ['google']);
    const badCallback = await fetch(`${base}/auth/oauth/google/callback?error=access_denied`, { redirect: 'manual' });
    assert.ok(new URL(badCallback.headers.get('location')).searchParams.get('oauth_error'));
  } finally {
    server.close();
  }
});
