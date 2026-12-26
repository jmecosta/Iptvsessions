'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { AuthService } = require('../src/services/auth-service');
const { OAuthService } = require('../src/services/oauth-service');
const crypto = require('node:crypto');
const { GoogleOAuthProvider, AppleOAuthProvider, MicrosoftOAuthProvider, GitHubOAuthProvider } = require('../src/services/oauth-providers');
const { sessionFor } = require('./passwordless-helper');
// RSA keypair standing in for Apple/Microsoft JWKS signing keys.
const rsa = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const rsaJwk = { ...rsa.publicKey.export({ format: 'jwk' }), kid: 'test-key-1', alg: 'RS256', use: 'sig' };
const ec = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
const APPLE_P8 = ec.privateKey.export({ format: 'pem', type: 'pkcs8' });
function idToken(claims) {
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const input = `${b64({ alg: 'RS256', kid: 'test-key-1', typ: 'JWT' })}.${b64({
    exp: Math.floor(Date.now() / 1000) + 600, iat: Math.floor(Date.now() / 1000), ...claims })}`;
  const sig = crypto.sign('RSA-SHA256', Buffer.from(input), rsa.privateKey).toString('base64url');
  return `${input}.${sig}`;
}
const { InMemoryUserRepository } = require('../src/repositories/in-memory-user-repository');
const { InMemorySessionRepository } = require('../src/repositories/in-memory-session-repository');
const { InMemoryIdentityRepository } = require('../src/repositories/in-memory-identity-repository');
const { buildServer } = require('../server');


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
    if (url.includes('login.microsoftonline.com') && url.includes('/oauth2/v2.0/token')) {
      const params = new URLSearchParams(body);
      assert.ok(params.get('code_verifier'), 'PKCE verifier sent to Microsoft');
      return { status: 200, json: { access_token: 'fake-ms-access-token',
        id_token: idToken({ iss: 'https://login.microsoftonline.com/11111111-2222-3333-4444-555555555555/v2.0',
          aud: 'fake-ms-id', nonce: profiles._nonce, ...profiles.microsoft }) } };
    }
    if (url.includes('appleid.apple.com/auth/token')) {
      const params = new URLSearchParams(body);
      // client_secret is an ES256 JWT minted from the .p8 key.
      const parts = String(params.get('client_secret')).split('.');
      assert.equal(parts.length, 3);
      const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString());
      assert.equal(payload.iss, 'TEAMID1234');
      assert.equal(payload.sub, 'com.kanalisto.web');
      return { status: 200, json: { access_token: 'fake-apple-access-token',
        id_token: idToken({ iss: 'https://appleid.apple.com', aud: 'com.kanalisto.web',
          nonce: profiles._nonce, ...profiles.apple }) } };
    }
    if (url.includes('github.com/login/oauth/access_token')) {
      const params = new URLSearchParams(body);
      assert.ok(params.get('code_verifier'), 'PKCE verifier sent to GitHub');
      assert.equal(headers.Accept, 'application/json');
      return { status: 200, json: { access_token: 'fake-github-access-token', token_type: 'bearer' } };
    }
    if (url === 'https://api.github.com/user') {
      assert.equal(headers.Authorization, 'Bearer fake-github-access-token');
      return { status: 200, json: profiles.github };
    }
    if (url === 'https://api.github.com/user/emails') {
      return { status: 200, json: profiles.githubEmails || [] };
    }
    if (url.includes('/discovery/v2.0/keys') || url.includes('appleid.apple.com/auth/keys')) {
      return { status: 200, json: { keys: [rsaJwk] } };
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
  const auth = new AuthService({ userRepository, sessionRepository, now });
  const oauth = new OAuthService({
    providers: [
      new GoogleOAuthProvider(configured ? { clientId: 'fake-google-id', clientSecret: 'fake-google-secret' } : {}),
      new AppleOAuthProvider(configured ? { clientId: 'com.kanalisto.web', teamId: 'TEAMID1234', keyId: 'KEYID12345', privateKey: APPLE_P8 } : {}),
      new MicrosoftOAuthProvider(configured ? { clientId: 'fake-ms-id', clientSecret: 'fake-ms-secret' } : {}),
      new GitHubOAuthProvider(configured ? { clientId: 'fake-gh-id', clientSecret: 'fake-gh-secret' } : {}),
    ],
    identityRepository,
    authService: auth,
    redirectBase: configured ? 'https://kanalisto.example' : '',
    frontendUrl: 'https://app.example',
    httpClient: fakeHttp(profiles),
    now,
    enabledProviders: ['google', 'apple', 'microsoft', 'github'],
  });
  return { auth, oauth, userRepository, sessionRepository, identityRepository };
}

function stateFrom(authorizationUrl) {
  return new URL(authorizationUrl).searchParams.get('state');
}
function begin(oauth, profiles, provider, opts) {
  const { authorizationUrl } = oauth.begin(provider, opts);
  profiles._nonce = new URL(authorizationUrl).searchParams.get('nonce');
  return authorizationUrl;
}

test('disabled providers: listed disabled, begin throws 503, no crash', () => {
  const { oauth } = buildOAuth({ configured: false });
  assert.deepEqual(oauth.listProviders(), [
    { name: 'google', enabled: false },
    { name: 'apple', enabled: false },
    { name: 'microsoft', enabled: false },
    { name: 'github', enabled: false },
  ]);
  assert.throws(() => oauth.begin('google'), /not configured/);
  assert.throws(() => oauth.begin('myspace'), /Unknown sign-in provider/);
});

test('listProviders exposes public google clientId only, never secret', () => {
  const { oauth } = buildOAuth({});
  const google = oauth.listProviders().find((p) => p.name === 'google');
  assert.equal(google.clientId, 'fake-google-id');
  assert.ok(!JSON.stringify(oauth.listProviders()).includes('secret'));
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

test('verified email links to existing account (Jorge Google migration)', async () => {
  const { auth, oauth } = buildOAuth({
    profiles: { google: { sub: 'g-9', email: 'jorge@example.fi', email_verified: true } },
  });
  const reg = sessionFor(auth, 'jorge@example.fi');
  const { authorizationUrl } = oauth.begin('google');
  const { exchangeCode } = await oauth.complete('google', { code: 'c', state: stateFrom(authorizationUrl) });
  const session = oauth.exchange(exchangeCode);
  assert.equal(session.user.id, reg.user.id, 'same account, not a duplicate');
  assert.deepEqual(oauth.listLinked(reg.user.id).map((i) => i.provider), ['google']);
  assert.ok(!('passwordHash' in auth.getAccountById(reg.user.id)));
});

test('microsoft unverified email cannot hijack account; link mode works', async () => {
  const profiles = { microsoft: { sub: 'ms-1', email: 'jorge@example.fi', name: 'Jorge' } };
  const { auth, oauth } = buildOAuth({ profiles });
  const reg = sessionFor(auth, 'jorge@example.fi');
  const attempt = begin(oauth, profiles, 'microsoft');
  await assert.rejects(
    oauth.complete('microsoft', { code: 'c', state: stateFrom(attempt) }),
    /already exists\. Sign in/);
  const link = begin(oauth, profiles, 'microsoft', { linkUserId: reg.user.id });
  const { exchangeCode } = await oauth.complete('microsoft', { code: 'c', state: stateFrom(link) });
  assert.equal(oauth.exchange(exchangeCode).user.id, reg.user.id);
  assert.deepEqual(oauth.listLinked(reg.user.id).map((i) => i.provider), ['microsoft']);
});

test('microsoft + apple new users; duplicate identity same account; no email rejected', async () => {
  const profiles = {
    microsoft: { sub: 'ms-2', email: 'new@example.fi', xms_edov: true },
    apple: { sub: 'ap-1', email: 'relay@privaterelay.appleid.com', email_verified: 'true' },
  };
  const { oauth, userRepository } = buildOAuth({ profiles });
  const first = begin(oauth, profiles, 'microsoft');
  const s1 = oauth.exchange((await oauth.complete('microsoft', { code: 'c', state: stateFrom(first) })).exchangeCode);
  assert.equal(s1.user.emailVerified, true);
  const second = begin(oauth, profiles, 'microsoft');
  const s2 = oauth.exchange((await oauth.complete('microsoft', { code: 'c', state: stateFrom(second) })).exchangeCode);
  assert.equal(s1.user.id, s2.user.id);
  const appleUrl = begin(oauth, profiles, 'apple');
  assert.equal(new URL(appleUrl).searchParams.get('response_mode'), 'form_post');
  const s3 = oauth.exchange((await oauth.complete('apple',
    { code: 'c', state: stateFrom(appleUrl), formUser: JSON.stringify({ name: { firstName: 'A' } }) })).exchangeCode);
  assert.equal(s3.user.email, 'relay@privaterelay.appleid.com');
  assert.equal(userRepository.countUsers(), 2);
  profiles.apple = { sub: 'ap-2' };
  const third = begin(oauth, profiles, 'apple');
  await assert.rejects(
    oauth.complete('apple', { code: 'c', state: stateFrom(third) }),
    /did not share an email/);
  // Forged id_token signature / wrong nonce rejected.
  profiles.microsoft = { sub: 'ms-9', email: 'x@example.fi', xms_edov: true };
  const bad = begin(oauth, profiles, 'microsoft');
  profiles._nonce = 'forged-nonce';
  await assert.rejects(
    oauth.complete('microsoft', { code: 'c', state: stateFrom(bad) }), /sign-in failed/i);
});

test('identity linked to another account cannot be re-linked (409)', async () => {
  const { auth, oauth } = buildOAuth({
    profiles: { google: { sub: 'g-1', email: 'one@example.fi', email_verified: true } },
  });
  const first = oauth.begin('google');
  await oauth.complete('google', { code: 'c', state: stateFrom(first.authorizationUrl) });
  const other = sessionFor(auth, 'two@example.fi');
  const link = oauth.begin('google', { linkUserId: other.user.id });
  await assert.rejects(
    oauth.complete('google', { code: 'c', state: stateFrom(link.authorizationUrl) }),
    /already linked to another/);
});

test('unlink last provider ok (magic link remains); delete needs DELETE', async () => {
  const { auth, oauth } = buildOAuth({
    profiles: { google: { sub: 'g-1', email: 'jorge@example.fi', email_verified: true } },
  });
  const start = oauth.begin('google');
  const session = oauth.exchange((await oauth.complete('google', { code: 'c', state: stateFrom(start.authorizationUrl) })).exchangeCode);
  assert.deepEqual(oauth.unlink(session.user.id, 'google'), { unlinked: 'google' });
  assert.throws(() => oauth.unlink(session.user.id, 'google'), /not linked/);
  assert.throws(() => auth.deleteAccount(session.user.id, 'wrong'), /Type DELETE/);
  assert.ok(auth.deleteAccount(session.user.id, 'DELETE').deleted);
});

test('HTTP routes: providers list, start, callback redirect, exchange, identities', async () => {
  const { server } = buildServer({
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
    assert.deepEqual(providers.providers, [
      { name: 'google', enabled: true, clientId: 'fake-google-id' },
      { name: 'apple', enabled: false },
      { name: 'microsoft', enabled: false },
      { name: 'github', enabled: false },
    ]);
    assert.equal(providers.magicLinkEnabled, false);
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

test('github flow: private email via emails endpoint, verified primary links account', async () => {
  const profiles = {
    github: { id: 424242, login: 'jorge', email: null, name: 'Jorge' },
    githubEmails: [
      { email: 'other@example.fi', primary: false, verified: true },
      { email: 'Jorge@Example.fi', primary: true, verified: true },
    ],
  };
  const { auth, oauth, identityRepository } = buildOAuth({ profiles });
  const reg = sessionFor(auth, 'jorge@example.fi');
  const { authorizationUrl } = oauth.begin('github');
  const url = new URL(authorizationUrl);
  assert.equal(url.origin + url.pathname, 'https://github.com/login/oauth/authorize');
  assert.equal(url.searchParams.get('scope'), 'read:user user:email');
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(url.searchParams.get('redirect_uri'), 'https://kanalisto.example/auth/oauth/github/callback');
  const { exchangeCode } = await oauth.complete('github', {
    code: 'fake-code', state: stateFrom(authorizationUrl),
  });
  const session = oauth.exchange(exchangeCode);
  assert.equal(session.user.id, reg.user.id, 'verified primary email links, no duplicate');
  assert.deepEqual(oauth.listLinked(reg.user.id).map((i) => i.provider), ['github']);
  const stored = JSON.stringify([...identityRepository.identities.values()]);
  assert.ok(!stored.includes('fake-github-access-token'));
  assert.ok(!stored.includes('fake-gh-secret'));
  assert.ok(!stored.includes('424242'), 'subject stored hashed only');
});
