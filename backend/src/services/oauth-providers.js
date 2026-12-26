'use strict';
// OAuth provider implementations behind one interface (Open/Closed: add a
// provider = new class, OAuthService unchanged):
//   name, isConfigured(), authorizationUrl({state, nonce, codeChallenge,
//   redirectUri}), exchangeCode({code, codeVerifier, redirectUri}, http),
//   fetchProfile(accessToken, http) -> {subject, email, emailVerified, name}
// http is an injected client: async ({method, url, headers, body}) ->
// {status, json}. Default implementation uses global fetch (Node >=18).
// Client secrets come from env via constructor config only; never logged.

function httpError(status, message) { return Object.assign(new Error(message), { status }); }
const crypto = require('node:crypto');
const b64urlJson = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
function decodeJwtPart(part) {
  return JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
}
/* Verify an OIDC id_token (RS256 via provider JWKS, iss/aud/exp/nonce).
   Returns claims. Used by Apple (no userinfo endpoint) and Microsoft. */
async function verifyIdToken(idToken, { jwksUrl, issuers, audience, nonce }, http) {
  if (!idToken || typeof idToken !== 'string') throw httpError(401, 'Sign-in failed');
  const parts = idToken.split('.');
  if (parts.length !== 3) throw httpError(401, 'Sign-in failed');
  let header; let claims;
  try { header = decodeJwtPart(parts[0]); claims = decodeJwtPart(parts[1]); }
  catch { throw httpError(401, 'Sign-in failed'); }
  if (header.alg !== 'RS256' || !header.kid) throw httpError(401, 'Sign-in failed');
  const { status, json } = await http({ method: 'GET', url: jwksUrl, headers: {} });
  const jwk = status === 200 && Array.isArray(json.keys)
    ? json.keys.find((k) => k.kid === header.kid) : null;
  if (!jwk) throw httpError(401, 'Sign-in failed');
  let ok = false;
  try {
    ok = crypto.verify('RSA-SHA256', Buffer.from(`${parts[0]}.${parts[1]}`),
      crypto.createPublicKey({ key: jwk, format: 'jwk' }),
      Buffer.from(parts[2], 'base64url'));
  } catch { ok = false; }
  const issOk = issuers.some((i) => (i instanceof RegExp ? i.test(claims.iss || '') : i === claims.iss));
  if (!ok || !issOk || claims.aud !== audience
      || !claims.sub || !claims.exp || claims.exp * 1000 < Date.now()
      || (nonce && claims.nonce !== nonce)) {
    throw httpError(401, 'Sign-in failed');
  }
  return claims;
}

async function defaultHttpClient({ method = 'GET', url, headers = {}, body } = {}) {
  const res = await fetch(url, { method, headers, body });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json };
}

class GoogleOAuthProvider {
  constructor({ clientId, clientSecret } = {}) {
    this.name = 'google';
    this.clientId = clientId || '';
    this.clientSecret = clientSecret || '';
    this.supportsPkce = true;
  }
  isConfigured() { return !!(this.clientId && this.clientSecret); }
  authorizationUrl({ state, nonce, codeChallenge, redirectUri, reauth = false }) {
    const params = new URLSearchParams({
      client_id: this.clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: 'openid email', // minimized: no profile/name
      state,
      nonce,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
      access_type: 'online',
      // Reauth (2FA reset) forces a fresh Google sign-in, not a silent
      // account pick: prompt=login + max_age=0.
      prompt: reauth ? 'login' : 'select_account',
      ...(reauth ? { max_age: '0' } : {}),
    });
    return `https://accounts.google.com/o/oauth2/v2/auth?${params}`;
  }
  async exchangeCode({ code, codeVerifier, redirectUri }, http) {
    const { status, json } = await http({
      method: 'POST',
      url: 'https://oauth2.googleapis.com/token',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: this.clientId,
        client_secret: this.clientSecret,
        redirect_uri: redirectUri,
        grant_type: 'authorization_code',
        code_verifier: codeVerifier,
      }).toString(),
    });
    if (status !== 200 || !json.access_token) {
      throw httpError(401, 'Google sign-in failed');
    }
    return json.access_token; // used once for userinfo, then discarded
  }
  async fetchProfile(accessToken, http) {
    const { status, json } = await http({
      method: 'GET',
      url: 'https://openidconnect.googleapis.com/v1/userinfo',
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (status !== 200 || !json.sub) throw httpError(401, 'Google sign-in failed');
    return {
      subject: String(json.sub),
      email: json.email ? String(json.email).toLowerCase() : null,
      emailVerified: json.email_verified === true || json.email_verified === 'true',
      name: json.name || null,
    };
  }
}

class MicrosoftOAuthProvider {
  constructor({ clientId, clientSecret, tenant = 'common' } = {}) {
    this.name = 'microsoft';
    this.clientId = clientId || '';
    this.clientSecret = clientSecret || '';
    this.tenant = tenant || 'common';
    this.supportsPkce = true;
  }
  isConfigured() { return !!(this.clientId && this.clientSecret); }
  authorizationUrl({ state, nonce, codeChallenge, redirectUri, reauth = false }) {
    const params = new URLSearchParams({
      client_id: this.clientId, response_type: 'code', redirect_uri: redirectUri,
      response_mode: 'query', scope: 'openid email profile', state, nonce,
      code_challenge: codeChallenge, code_challenge_method: 'S256',
      prompt: reauth ? 'login' : 'select_account',
    });
    return `https://login.microsoftonline.com/${this.tenant}/oauth2/v2.0/authorize?${params}`;
  }
  async exchangeCode({ code, codeVerifier, redirectUri, nonce }, http) {
    const { status, json } = await http({
      method: 'POST',
      url: `https://login.microsoftonline.com/${this.tenant}/oauth2/v2.0/token`,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code, client_id: this.clientId, client_secret: this.clientSecret,
        redirect_uri: redirectUri, grant_type: 'authorization_code',
        code_verifier: codeVerifier, scope: 'openid email profile',
      }).toString(),
    });
    if (status !== 200 || !json.access_token) throw httpError(401, 'Microsoft sign-in failed');
    const claims = await verifyIdToken(json.id_token, {
      jwksUrl: `https://login.microsoftonline.com/${this.tenant}/discovery/v2.0/keys`,
      issuers: [/^https:\/\/login\.microsoftonline\.com\/[0-9a-f-]+\/v2\.0$/i],
      audience: this.clientId, nonce,
    }, http);
    return { accessToken: json.access_token, claims };
  }
  async fetchProfile(accessToken, http, { claims } = {}) {
    if (!claims || !claims.sub) throw httpError(401, 'Microsoft sign-in failed');
    const email = claims.email || claims.preferred_username || null;
    return {
      subject: String(claims.sub),
      email: email && String(email).includes('@') ? String(email).toLowerCase() : null,
      // Entra only asserts verification when xms_edov/email_verified say so.
      emailVerified: claims.email_verified === true || claims.xms_edov === true,
      name: claims.name || null,
    };
  }
}

class AppleOAuthProvider {
  // Sign in with Apple (web): clientId = Services ID, teamId + keyId +
  // privateKey (.p8 PEM contents) mint the ES256 client-secret JWT.
  constructor({ clientId, teamId, keyId, privateKey } = {}) {
    this.name = 'apple';
    this.clientId = clientId || '';
    this.teamId = teamId || '';
    this.keyId = keyId || '';
    this.privateKey = privateKey || '';
    this.supportsPkce = false; // Apple web flow: state + nonce + form_post
    this.responseMode = 'form_post';
  }
  isConfigured() { return !!(this.clientId && this.teamId && this.keyId && this.privateKey); }
  authorizationUrl({ state, nonce, redirectUri }) {
    const params = new URLSearchParams({
      client_id: this.clientId, redirect_uri: redirectUri, response_type: 'code',
      scope: 'name email', response_mode: 'form_post', state, nonce,
    });
    return `https://appleid.apple.com/auth/authorize?${params}`;
  }
  _clientSecret() {
    const now = Math.floor(Date.now() / 1000);
    const header = b64urlJson({ alg: 'ES256', kid: this.keyId, typ: 'JWT' });
    const payload = b64urlJson({
      iss: this.teamId, iat: now, exp: now + 10 * 60,
      aud: 'https://appleid.apple.com', sub: this.clientId,
    });
    const signingInput = `${header}.${payload}`;
    const signature = crypto.sign('SHA256', Buffer.from(signingInput),
      { key: this.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url');
    return `${signingInput}.${signature}`;
  }
  async exchangeCode({ code, redirectUri, nonce }, http) {
    let clientSecret;
    try { clientSecret = this._clientSecret(); }
    catch { throw httpError(503, 'Apple sign-in is not configured correctly'); }
    const { status, json } = await http({
      method: 'POST', url: 'https://appleid.apple.com/auth/token',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code, client_id: this.clientId, client_secret: clientSecret,
        redirect_uri: redirectUri, grant_type: 'authorization_code',
      }).toString(),
    });
    if (status !== 200 || !json.id_token) throw httpError(401, 'Apple sign-in failed');
    const claims = await verifyIdToken(json.id_token, {
      jwksUrl: 'https://appleid.apple.com/auth/keys',
      issuers: ['https://appleid.apple.com'], audience: this.clientId, nonce,
    }, http);
    return { accessToken: json.access_token || null, claims };
  }
  async fetchProfile(accessToken, http, { claims, formUser } = {}) {
    if (!claims || !claims.sub) throw httpError(401, 'Apple sign-in failed');
    // Email is in the id_token (may be a private-relay address); the
    // form_post `user` JSON carries name/email only on first consent.
    let formEmail = null;
    try { formEmail = formUser ? (JSON.parse(formUser).email || null) : null; } catch {}
    const email = claims.email || formEmail;
    return {
      subject: String(claims.sub),
      email: email ? String(email).toLowerCase() : null,
      emailVerified: claims.email_verified === true || claims.email_verified === 'true',
      name: null,
    };
  }
}

class GitHubOAuthProvider {
  // GitHub OAuth App: no OIDC id_token, profile via REST API.
  // Scope minimized to identity + emails (private-email fallback).
  constructor({ clientId, clientSecret } = {}) {
    this.name = 'github';
    this.clientId = clientId || '';
    this.clientSecret = clientSecret || '';
    this.supportsPkce = true;
  }
  isConfigured() { return !!(this.clientId && this.clientSecret); }
  authorizationUrl({ state, codeChallenge, redirectUri }) {
    const params = new URLSearchParams({
      client_id: this.clientId, redirect_uri: redirectUri,
      scope: 'read:user user:email', state,
      code_challenge: codeChallenge, code_challenge_method: 'S256',
      allow_signup: 'true',
    });
    return `https://github.com/login/oauth/authorize?${params}`;
  }
  async exchangeCode({ code, codeVerifier, redirectUri }, http) {
    const { status, json } = await http({
      method: 'POST', url: 'https://github.com/login/oauth/access_token',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: new URLSearchParams({
        code, client_id: this.clientId, client_secret: this.clientSecret,
        redirect_uri: redirectUri, code_verifier: codeVerifier,
      }).toString(),
    });
    if (status !== 200 || !json.access_token) throw httpError(401, 'GitHub sign-in failed');
    return json.access_token; // used once for profile, then discarded
  }
  async fetchProfile(accessToken, http) {
    const headers = {
      Authorization: `Bearer ${accessToken}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'Kanalisto',
    };
    const { status, json } = await http({ method: 'GET', url: 'https://api.github.com/user', headers });
    if (status !== 200 || !json.id) throw httpError(401, 'GitHub sign-in failed');
    let email = json.email ? String(json.email).toLowerCase() : null;
    let emailVerified = false;
    // Public profile email may be private/null: ask the emails endpoint
    // and trust only a primary+verified address for account linking.
    const emails = await http({ method: 'GET', url: 'https://api.github.com/user/emails', headers });
    if (emails.status === 200 && Array.isArray(emails.json)) {
      const primary = emails.json.find((e) => e.primary && e.verified)
        || emails.json.find((e) => e.verified);
      if (primary && primary.email) {
        email = String(primary.email).toLowerCase();
        emailVerified = true;
      }
    }
    return { subject: String(json.id), email, emailVerified, name: json.name || json.login || null };
  }
}

module.exports = { GoogleOAuthProvider, MicrosoftOAuthProvider, AppleOAuthProvider, GitHubOAuthProvider, defaultHttpClient, verifyIdToken };
