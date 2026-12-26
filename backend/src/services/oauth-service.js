'use strict';
// Single responsibility: social-login use-cases (begin/complete OAuth,
// account creation/linking, unlink, one-time session exchange).
// Depends on injected provider implementations, IdentityRepository,
// AuthService (session issuance), HTTP client, and clock.
//
// Security: state (hashed at rest, single-use, 10-min expiry) + nonce +
// PKCE S256 where the provider supports it. Provider access tokens are
// used once for userinfo and discarded — never stored or logged. Session
// tokens never travel in URLs: the callback mints a one-time exchange
// code (hashed, 2-min expiry) that the PWA swaps for the session via POST.
const crypto = require('node:crypto');
const { sha256, newToken } = require('../tokens');
const { defaultHttpClient } = require('./oauth-providers');

const STATE_TTL_MS = 10 * 60 * 1000;
const EXCHANGE_TTL_MS = 2 * 60 * 1000;

function httpError(status, message) { return Object.assign(new Error(message), { status }); }

class OAuthService {
  constructor({
    providers = [], // provider interface implementations
    identityRepository,
    authService,
    redirectBase = '', // public backend base, e.g. https://kanalisto.onrender.com
    frontendUrl = '', // where the browser lands after callback
    httpClient = defaultHttpClient,
    now = () => Date.now(),
    protector = null,
    audit = null,
    // Passwordless: Google primary, Apple + Microsoft + GitHub, magic link
    // (AuthService). No Kanalisto passwords anywhere.
    enabledProviders = ['google', 'apple', 'microsoft', 'github'],
  } = {}) {
    if (!identityRepository) throw new Error('OAuthService requires an identityRepository');
    if (!authService) throw new Error('OAuthService requires an authService');
    this.providers = new Map(providers.map((p) => [p.name, p]));
    this.identities = identityRepository;
    this.auth = authService;
    this.redirectBase = String(redirectBase || '').replace(/\/+$/, '');
    this.frontendUrl = String(frontendUrl || redirectBase || '').replace(/\/+$/, '');
    this.http = httpClient;
    this.now = now;
    const { DataProtector } = require('../data-protection');
    this.protector = protector || new DataProtector({});
    this.audit = audit;
    this.enabledProviders = new Set(enabledProviders);
    this._migrateLegacyIdentities();
    this.pendingStates = new Map(); // sha256(state) -> pending flow
    this.pendingExchanges = new Map(); // sha256(code) -> {session, expiresAt}
    this.pendingTotpResets = new Map(); // sha256(code) -> {userId, provider, expiresAt}
  }

  listProviders() {
    return [...this.providers.values()]
      .filter((p) => this.enabledProviders.has(p.name))
      .map((p) => ({
        name: p.name,
        enabled: p.isConfigured() && !!this.redirectBase,
        // Google client ID is public (it is in every auth URL); the PWA
        // needs it for the in-browser YouTube readonly token flow, where
        // the access token never reaches this backend. Secret never sent.
        ...(p.name === 'google' && p.clientId
          ? { clientId: p.clientId } : {}),
      }));
  }
  /* Migrate pre-hardening identities {subject,email} -> hashed/encrypted. */
  _migrateLegacyIdentities() {
    if (!this.identities.listIdentities) return 0;
    let migrated = 0;
    for (const identity of [...this.identities.listIdentities()]) {
      if (identity.subject && !identity.subjectHash) {
        this.identities.deleteIdentity(identity.userId, identity.provider);
        identity.subjectHash = this.protector.subjectHash(identity.provider, identity.subject);
        identity.emailEnc = this.protector.encryptString(identity.email || null);
        delete identity.subject;
        delete identity.email;
        this.identities.saveIdentity(identity);
        migrated++;
      }
    }
    return migrated;
  }

  _provider(name) {
    const provider = this.providers.get(name);
    if (!provider || !this.enabledProviders.has(name)) {
      throw httpError(404, 'Unknown sign-in provider');
    }
    if (!provider.isConfigured() || !this.redirectBase) {
      throw httpError(503, `${name} sign-in is not configured yet`);
    }
    return provider;
  }

  _redirectUri(providerName) {
    return `${this.redirectBase}/auth/oauth/${providerName}/callback`;
  }

  // Begin a flow. linkUserId set = signed-in user linking a provider to
  // their existing account; null = sign-in / sign-up.
  // purpose='totp_reset': Google reauthentication to reset 2FA. Requires
  // a signed-in account with this provider already linked; the callback
  // mints only a one-time reset grant, never a session.
  begin(providerName, { linkUserId = null, purpose = null } = {}) {
    const provider = this._provider(providerName);
    if (purpose === 'totp_reset') {
      if (!linkUserId) throw httpError(401, 'Sign in required');
      const linked = this.identities.listIdentitiesForUser(linkUserId)
        .some((i) => i.provider === providerName);
      if (!linked) {
        throw httpError(400, 'Link this provider first, or reset two-factor with a recovery code or email link');
      }
    } else if (purpose) {
      throw httpError(400, 'Unknown sign-in purpose');
    }
    const state = newToken();
    const nonce = newToken();
    const codeVerifier = provider.supportsPkce ? newToken() : null;
    const codeChallenge = codeVerifier
      ? crypto.createHash('sha256').update(codeVerifier).digest('base64url')
      : null;
    this._prune();
    this.pendingStates.set(sha256(state), {
      provider: providerName,
      nonce,
      codeVerifier,
      linkUserId,
      purpose,
      expiresAt: this.now() + STATE_TTL_MS,
    });
    return {
      authorizationUrl: provider.authorizationUrl({
        state, nonce, codeChallenge, redirectUri: this._redirectUri(providerName),
        reauth: purpose === 'totp_reset',
      }),
    };
  }

  // Provider callback. Returns {exchangeCode, provider} for the frontend
  // redirect; the session itself is only released via exchange().
  async complete(providerName, { code, state, error, formUser } = {}) {
    const provider = this._provider(providerName);
    if (error) throw httpError(401, 'Sign-in was cancelled or denied');
    if (!code || !state) throw httpError(400, 'Missing authorization code or state');
    const pending = this.pendingStates.get(sha256(state));
    this.pendingStates.delete(sha256(state)); // single-use, even on failure
    if (!pending || pending.provider !== providerName || this.now() > pending.expiresAt) {
      throw httpError(400, 'Sign-in state expired or invalid. Try again.');
    }
    const exchanged = await provider.exchangeCode({
      code,
      codeVerifier: pending.codeVerifier,
      redirectUri: this._redirectUri(providerName),
      nonce: pending.nonce,
    }, this.http);
    const accessToken = typeof exchanged === 'string' ? exchanged : exchanged.accessToken;
    const claims = typeof exchanged === 'string' ? null : exchanged.claims;
    const profile = await provider.fetchProfile(accessToken, this.http, { claims, formUser });
    // accessToken goes out of scope here; never stored or logged.
    if (pending.purpose === 'totp_reset') {
      // Strict: the reauthenticated identity must already be linked to
      // the signed-in account. No account creation, no new linking, no
      // verified-email matching — a different Google account is denied.
      if (!profile.subject) throw httpError(401, 'Provider did not return an account id');
      const identity = this.identities.getIdentity(
        providerName, this.protector.subjectHash(providerName, profile.subject));
      if (!identity || identity.userId !== pending.linkUserId) {
        if (this.audit) this.audit.log('account.totp_reset', { userId: pending.linkUserId, outcome: 'denied:google_reauth' });
        throw httpError(403, 'That provider account is not linked to this Kanalisto account');
      }
      const resetCode = newToken();
      this.pendingTotpResets.set(sha256(resetCode), {
        userId: pending.linkUserId, provider: providerName,
        expiresAt: this.now() + EXCHANGE_TTL_MS,
      });
      return { totpResetCode: resetCode, provider: providerName };
    }
    const user = this._resolveUser(providerName, profile, pending.linkUserId);
    if (user.disabled) throw httpError(403, 'Account disabled');
    const exchangeCode = newToken();
    // 2FA accounts: session is minted only after exchange() verifies TOTP.
    this.pendingExchanges.set(sha256(exchangeCode), {
      userId: user.id, email: profile.email || null,
      totpRequired: !!user.totpEnabled,
      provider: providerName, expiresAt: this.now() + EXCHANGE_TTL_MS,
    });
    return { exchangeCode, provider: providerName, totpRequired: !!user.totpEnabled };
  }

  _resolveUser(providerName, profile, linkUserId) {
    if (!profile.subject) throw httpError(401, 'Provider did not return an account id');
    const subjectHash = this.protector.subjectHash(providerName, profile.subject);
    const existingIdentity = this.identities.getIdentity(providerName, subjectHash);
    if (existingIdentity) {
      if (linkUserId && existingIdentity.userId !== linkUserId) {
        throw httpError(409, 'This provider account is already linked to another Kanalisto account');
      }
      existingIdentity.lastLoginAt = new Date(this.now()).toISOString();
      this.identities.saveIdentity(existingIdentity);
      const user = this.auth.getAccountById(existingIdentity.userId);
      if (!user) throw httpError(401, 'Linked account no longer exists');
      return user;
    }
    let user = null;
    if (linkUserId) {
      user = this.auth.getAccountById(linkUserId);
      if (!user) throw httpError(401, 'Sign in required');
    } else if (profile.email) {
      const byEmail = this.auth.getAccountByEmail(profile.email);
      if (byEmail && profile.emailVerified) {
        user = byEmail; // verified-email linking
        if (!user.emailVerified) user.emailVerified = true;
      } else if (byEmail) {
        // Unverified provider email must not hijack an existing account.
        throw httpError(409, 'An account with this email already exists. Sign in with Google or an email magic link, then link this provider from your account page.');
      } else {
        user = this.auth.createPasswordlessAccount({
          email: profile.email, emailVerified: profile.emailVerified,
        });
      }
    } else {
      throw httpError(400, 'Provider did not share an email address. Allow email access and try again, or use an email magic link.');
    }
    this.identities.saveIdentity({
      id: crypto.randomUUID(),
      provider: providerName,
      subjectHash,
      userId: user.id,
      emailEnc: this.protector.encryptString(profile.email || null),
      createdAt: new Date(this.now()).toISOString(),
      lastLoginAt: new Date(this.now()).toISOString(),
    });
    return user;
  }

  // One-time swap: exchange code -> session.
  exchange(exchangeCode, { totpCode, recoveryCode } = {}) {
    if (!exchangeCode) throw httpError(400, 'Missing exchange code');
    const pending = this.pendingExchanges.get(sha256(exchangeCode));
    if (!pending || this.now() > pending.expiresAt) {
      this.pendingExchanges.delete(sha256(exchangeCode));
      throw httpError(400, 'Sign-in code expired or invalid. Try again.');
    }
    const user = this.auth.getAccountById(pending.userId);
    if (!user) throw httpError(401, 'Linked account no longer exists');
    if (pending.totpRequired
        && !this.auth._verifySecondFactor(user, totpCode, recoveryCode)) {
      // Keep the exchange code alive briefly so the PWA can prompt for TOTP.
      throw Object.assign(httpError(401, 'Two-factor code required'), { code: 'totp_required' });
    }
    this.pendingExchanges.delete(sha256(exchangeCode));
    if (this.audit) this.audit.log('account.oauth_login', { userId: user.id });
    return this.auth.issueSessionForUser(user, pending.email);
  }

  // One-time swap: Google-reauth reset grant -> 2FA reset. The caller
  // must still hold the account session; grant and session must agree.
  exchangeTotpReset(resetCode, userId) {
    if (!resetCode) throw httpError(400, 'Missing reset code');
    const pending = this.pendingTotpResets.get(sha256(resetCode));
    this.pendingTotpResets.delete(sha256(resetCode)); // single-use
    if (!pending || this.now() > pending.expiresAt) {
      throw httpError(400, 'Reset code expired or invalid. Try again.');
    }
    if (pending.userId !== userId) {
      if (this.audit) this.audit.log('account.totp_reset', { userId, outcome: 'denied:google_reauth' });
      throw httpError(403, 'Reset code does not belong to this account');
    }
    return this.auth.resetTotpVerified(userId, 'google_reauth');
  }

  // Frontend redirect target after callback (success or error). Only the
  // one-time exchange code / a generic error marker goes in the URL.
  frontendRedirect({ exchangeCode, totpResetCode, provider, errorMessage } = {}) {
    const base = this.frontendUrl || '/';
    const params = new URLSearchParams();
    if (totpResetCode) {
      params.set('totp_reset_code', totpResetCode);
      params.set('oauth_provider', provider || '');
    } else if (exchangeCode) {
      params.set('oauth_code', exchangeCode);
      params.set('oauth_provider', provider || '');
    } else {
      params.set('oauth_error', errorMessage || 'Sign-in failed');
    }
    return `${base}/app/?${params}`;
  }

  listLinked(userId) {
    return this.identities.listIdentitiesForUser(userId).map((i) => ({
      provider: i.provider, email: this.protector.decryptString(i.emailEnc), linkedAt: i.createdAt,
    }));
  }

  unlink(userId, providerName) {
    const linked = this.identities.listIdentitiesForUser(userId);
    if (!linked.some((i) => i.provider === providerName)) {
      throw httpError(404, 'Provider not linked');
    }
    // Unlinking the last provider is safe: the account email always
    // remains as a magic-link sign-in method.
    void linked;
    this.identities.deleteIdentity(userId, providerName);
    if (this.audit) this.audit.log('account.oauth_unlink', { userId });
    return { unlinked: providerName };
  }

  deleteForUser(userId) {
    return this.identities.deleteIdentitiesForUser(userId);
  }

  _prune() {
    const now = this.now();
    for (const [key, pending] of this.pendingStates) {
      if (now > pending.expiresAt) this.pendingStates.delete(key);
    }
    for (const [key, pending] of this.pendingExchanges) {
      if (now > pending.expiresAt) this.pendingExchanges.delete(key);
    }
    for (const [key, pending] of this.pendingTotpResets) {
      if (now > pending.expiresAt) this.pendingTotpResets.delete(key);
    }
  }
}

module.exports = { OAuthService, STATE_TTL_MS, EXCHANGE_TTL_MS };
