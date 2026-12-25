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

class FacebookOAuthProvider {
  constructor({ clientId, clientSecret, graphVersion = 'v21.0' } = {}) {
    this.name = 'facebook';
    this.clientId = clientId || '';
    this.clientSecret = clientSecret || '';
    this.graphVersion = graphVersion;
    // Facebook Login web flow: state CSRF protection; PKCE/nonce are not
    // part of the standard web dialog flow, so they are not sent.
    this.supportsPkce = false;
  }
  isConfigured() { return !!(this.clientId && this.clientSecret); }
  authorizationUrl({ state, redirectUri }) {
    const params = new URLSearchParams({
      client_id: this.clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: 'email', // minimized (provider disabled/hidden for now)
      state,
    });
    return `https://www.facebook.com/${this.graphVersion}/dialog/oauth?${params}`;
  }
  async exchangeCode({ code, redirectUri }, http) {
    const params = new URLSearchParams({
      client_id: this.clientId,
      client_secret: this.clientSecret,
      redirect_uri: redirectUri,
      code,
    });
    const { status, json } = await http({
      method: 'GET',
      url: `https://graph.facebook.com/${this.graphVersion}/oauth/access_token?${params}`,
    });
    if (status !== 200 || !json.access_token) {
      throw httpError(401, 'Facebook sign-in failed');
    }
    return json.access_token; // used once for profile, then discarded
  }
  async fetchProfile(accessToken, http) {
    const { status, json } = await http({
      method: 'GET',
      url: `https://graph.facebook.com/${this.graphVersion}/me?fields=id,email`,
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (status !== 200 || !json.id) throw httpError(401, 'Facebook sign-in failed');
    return {
      subject: String(json.id),
      email: json.email ? String(json.email).toLowerCase() : null,
      // Graph API does not assert email verification, so a Facebook email
      // alone never auto-links to an existing password account (sign in
      // first, then link from the account page).
      emailVerified: false,
      name: json.name || null,
    };
  }
}

module.exports = { GoogleOAuthProvider, FacebookOAuthProvider, defaultHttpClient };
