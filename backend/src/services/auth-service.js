'use strict';
// Single responsibility: Kanalisto account auth use-cases
// (register/login/logout/me/delete, session issue/verify/revoke).
// Depends on injected UserRepository + SessionRepository interfaces, rate
// limiters, clock, password hasher, mailer, and an account-deletion cascade
// callback — never on HTTP or concrete storage.
//
// Kanalisto account auth ONLY. IPTV playlist credentials still never reach
// the backend (credential-free rule, AGENTS.md). Passwordless by design:
// Google/Apple/Microsoft/GitHub OAuth (OAuthService) or email magic link — no
// Kanalisto passwords are accepted or stored (legacy hashes are deleted
// on boot). Session tokens are stored hash-only, errors generic.
const crypto = require('node:crypto');
const { sha256, newToken } = require('../tokens');
const { InMemoryRateLimiter } = require('../rate-limiter');
const { NoopMailer } = require('./mailer');
const totp = require('../totp');
const { validatePublicKeyJwk } = require('../encrypted-payload');
const VERIFY_TTL_MS = 24 * 60 * 60 * 1000;
const MAGIC_LINK_TTL_MS = 15 * 60 * 1000; // single-use email sign-in link
const TOTP_RESET_EMAIL_TTL_MS = 30 * 60 * 1000; // single-use email link

const DEFAULT_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function httpError(status, message) { return Object.assign(new Error(message), { status }); }
function normalizeEmail(email) { return String(email || '').trim().toLowerCase(); }
function publicUser(user, displayEmail = null, isAdmin = false) {
  // Email is never stored plaintext: display comes from the transient
  // login/register/Google profile value or the AES-GCM display copy.
  return {
    id: user.id, email: displayEmail, emailVerified: !!user.emailVerified,
    createdAt: user.createdAt, plan: user.plan || 'trial',
    trialEndsAt: (user.billing && user.billing.trialEndsAt) || null,
    subscriptionStatus: (user.billing && user.billing.status) || null,
    status: user.disabled ? 'disabled' : 'active',
    totpEnabled: !!user.totpEnabled,
    // Kanalisto TOTP is optional for regular accounts (Google/Apple/
    // Microsoft bring their own MFA; magic link proves mailbox control)
    // and mandatory only for admins. If enabled, it is still required
    // at sign-in. Admin without TOTP: setup gate (403 totp_setup_required).
    totpSetupRequired: isAdmin && !user.totpEnabled,
    isAdmin,
    // Blinded trending is opt-in, default off (server-enforced consent).
    shareTrending: user.shareTrending === true,
    hasPhoneKey: !!user.phonePublicKeyJwk,
  };
}

class AuthService {
  constructor({
    userRepository,
    sessionRepository,
    now = () => Date.now(),
    sessionTtlMs = DEFAULT_SESSION_TTL_MS,
    loginRateLimiter,
    registerRateLimiter,
    totpResetEmailRateLimiter,
    mailer = new NoopMailer(),
    onDeleteAccount = () => {}, // cascade: devices + encrypted blobs
    protector = null, // DataProtector: email HMAC + encrypted display copy
    audit = null,
    adminEmails = [], // ADMIN_EMAILS allowlist (hashed immediately, not stored)
    publicBaseUrl = '', // for verification links
  } = {}) {
    if (!userRepository) throw new Error('AuthService requires a userRepository');
    if (!sessionRepository) throw new Error('AuthService requires a sessionRepository');
    this.users = userRepository;
    this.sessions = sessionRepository;
    this.now = now;
    this.sessionTtlMs = sessionTtlMs;
    this.loginLimiter = loginRateLimiter
      || new InMemoryRateLimiter({ maxAttempts: 10, windowMs: 15 * 60 * 1000, now });
    this.registerLimiter = registerRateLimiter
      || new InMemoryRateLimiter({ maxAttempts: 10, windowMs: 60 * 60 * 1000, now });
    this.totpResetEmailLimiter = totpResetEmailRateLimiter
      || new InMemoryRateLimiter({ maxAttempts: 3, windowMs: 60 * 60 * 1000, now });
    this.mailer = mailer;
    this.onDeleteAccount = onDeleteAccount;
    const { DataProtector } = require('../data-protection');
    this.protector = protector || new DataProtector({});
    this.audit = audit;
    this.publicBaseUrl = String(publicBaseUrl || '').replace(/\/+$/, '');
    this.adminEmailHashes = new Set((adminEmails || [])
      .map((e) => normalizeEmail(e)).filter(Boolean)
      .map((e) => this.protector.emailHash(e)));
    this._migrateLegacyUsers();
    // Pending magic links: HMAC(token) -> {emailHash,emailEnc,expiresAt}.
    // In-memory only (15-min TTL); a restart just means requesting a new
    // link. No account is created until the link is confirmed.
    this.pendingMagicLinks = new Map();
  }


  _displayEmail(user, transientEmail = null) {
    return transientEmail || this.protector.decryptString(user && user.emailEnc);
  }
  publicUser(user, transientEmail = null) {
    return publicUser(user, this._displayEmail(user, transientEmail),
      !!user && this.adminEmailHashes.has(user.emailHash));
  }
  /* Migrate pre-hardening rows {email} -> {emailHash, emailEnc} in place
     and re-save (Postgres adapter persists the rewrite, encrypted). */
  _migrateLegacyUsers() {
    if (!this.users.listUsers) return 0;
    let migrated = 0;
    for (const user of this.users.listUsers()) {
      let changed = false;
      if (user.email && !user.emailHash) {
        user.emailVerified = true; // grandfather pre-confirmation accounts
        user.emailHash = this.protector.emailHash(user.email);
        user.emailEnc = this.protector.encryptString(normalizeEmail(user.email));
        delete user.email;
        changed = true;
      }
      // Passwordless migration: legacy password hashes are deleted, not
      // kept. The account survives via its linked Google identity and/or
      // a magic link to the same email (mailbox control = proof).
      if ('passwordHash' in user) { delete user.passwordHash; changed = true; }
      if (typeof user.shareTrending !== 'boolean') { user.shareTrending = false; changed = true; }
      if (user.phonePublicKeyJwk === undefined) { user.phonePublicKeyJwk = null; changed = true; }
      if (changed) { this.users.saveUser(user); migrated++; }
    }
    return migrated;
  }
  _issueSession(user) {
    // Rotation: a fresh login/register revokes every previous session, so a
    // leaked old token dies as soon as the owner signs in again.
    this.sessions.deleteSessionsForUser(user.id);
    const token = newToken();
    const expiresAt = this.now() + this.sessionTtlMs;
    this.sessions.saveSession({
      tokenHash: sha256(token), userId: user.id,
      createdAt: this.now(), expiresAt,
    });
    return { token, expiresAt: new Date(expiresAt).toISOString() };
  }

  /* --- Email magic link (passwordless) ---
     Request is generic (no enumeration, no account creation). Confirm
     creates the account on first use (email verified by mailbox proof)
     or signs into the existing one. Token HMAC-hashed, single-use,
     15-min expiry; opening the link does not sign in (mail scanners
     prefetch) — the landing page must POST the confirm. */
  async requestMagicLink({ email } = {}, { sourceKey = 'unknown' } = {}) {
    const normalized = normalizeEmail(email);
    if (!EMAIL_RE.test(normalized) || normalized.length > 254) {
      throw httpError(400, 'Enter a valid email address');
    }
    if (!this.mailerConfigured()) {
      throw Object.assign(httpError(503,
        'Email sign-in is not configured on the server yet. Use Google, Apple, Microsoft or GitHub, or set RESEND_API_KEY + MAIL_FROM.'),
        { code: 'mailer_not_configured' });
    }
    const limitKey = `magic:${this.protector.sourceHash(sourceKey)}:${this.protector.emailHash(normalized)}`;
    if (this.registerLimiter.isLimited(limitKey)) {
      throw httpError(429, 'Too many sign-in links; wait a while and try again');
    }
    this.registerLimiter.record(limitKey);
    const token = newToken();
    this._pruneMagicLinks();
    this.pendingMagicLinks.set(this.protector.hmac('magic-link', token), {
      emailHash: this.protector.emailHash(normalized),
      emailEnc: this.protector.encryptString(normalized),
      expiresAt: this.now() + MAGIC_LINK_TTL_MS,
    });
    const magicUrl = `${this.publicBaseUrl}/app/?magic=${encodeURIComponent(token)}`;
    try {
      const sent = await this.mailer.sendMagicLink({ email: normalized, token, magicUrl });
      if (!sent || sent.queued === false) throw new Error('mailer refused');
    } catch {
      this.pendingMagicLinks.delete(this.protector.hmac('magic-link', token));
      throw Object.assign(httpError(502, 'Sign-in email could not be sent. Try Google, Apple, Microsoft or GitHub instead.'),
        { code: 'email_send_failed' });
    }
    return { ok: true, expiresInMinutes: 15 };
  }
  _pruneMagicLinks() {
    for (const [k, v] of this.pendingMagicLinks) {
      if (this.now() > v.expiresAt) this.pendingMagicLinks.delete(k);
    }
  }
  confirmMagicLink(token, { totpCode, recoveryCode } = {}, { sourceKey = 'unknown' } = {}) {
    const limitKey = `magic-confirm:${this.protector.sourceHash(sourceKey)}`;
    if (this.loginLimiter.isLimited(limitKey)) {
      throw httpError(429, 'Too many attempts; try again later');
    }
    const hash = this.protector.hmac('magic-link', String(token || ''));
    const pending = this.pendingMagicLinks.get(hash);
    if (!pending || this.now() > pending.expiresAt) {
      this.pendingMagicLinks.delete(hash);
      this.loginLimiter.record(limitKey);
      throw httpError(400, 'Sign-in link expired or already used. Request a new one.');
    }
    const email = this.protector.decryptString(pending.emailEnc);
    let user = this.users.getUserByEmailHash(pending.emailHash);
    if (user && user.disabled) throw httpError(403, 'Account disabled');
    if (user && user.totpEnabled && !this._verifySecondFactor(user, totpCode, recoveryCode)) {
      // Keep the link alive briefly so the PWA can prompt for TOTP.
      throw Object.assign(httpError(401, 'Two-factor code required'), { code: 'totp_required' });
    }
    this.pendingMagicLinks.delete(hash); // single-use
    if (!user) {
      user = this.createPasswordlessAccount({ email, emailVerified: true });
    } else if (!user.emailVerified) {
      user.emailVerified = true; // mailbox proof
      this.users.saveUser(user);
    }
    this.loginLimiter.reset(limitKey);
    if (this.audit) this.audit.log('account.magic_login', { userId: user.id });
    return this.issueSessionForUser(user, email);
  }

  // Returns the public user for a bearer session token, or null.
  authenticate(token) {
    if (!token) return null;
    const session = this.sessions.getSessionByTokenHash(sha256(token));
    if (!session) return null;
    if (this.now() > session.expiresAt) {
      this.sessions.deleteSessionByTokenHash(session.tokenHash);
      return null;
    }
    const user = this.users.getUserById(session.userId);
    return user ? this.publicUser(user) : null;
  }

  logout(token) {
    if (!token) return false;
    return this.sessions.deleteSessionByTokenHash(sha256(token));
  }

  // GDPR erasure: type-DELETE confirmation (passwordless), cascades to
  // devices + encrypted blobs via the injected callback.
  deleteAccount(userId, confirmation) {
    const user = this.users.getUserById(userId);
    if (!user) throw httpError(404, 'Account not found');
    if (String(confirmation || '') !== 'DELETE') {
      throw httpError(401, 'Type DELETE to confirm account deletion');
    }
    this.onDeleteAccount(user.id);
    this.sessions.deleteSessionsForUser(user.id);
    this.users.deleteUser(user.id);
    if (this.audit) this.audit.log('account.delete', { userId: user.id });
    return { deleted: true };
  }

  // --- Social login support (OAuthService) ---
  // Issue a normal session for an already-authenticated user (social login
  // gets exactly the same session semantics as password login).
  issueSessionForUser(user, transientEmail = null) {
    if (user.disabled) throw httpError(403, 'Account disabled');
    user.lastLoginAt = new Date(this.now()).toISOString();
    this.users.saveUser(user);
    return { user: this.publicUser(user, transientEmail), ...this._issueSession(user) };
  }
  /* Unverified limits bite only once a real mailer is configured;
     otherwise confirmation is impossible and locking users out helps no one. */
  verificationEnforced() { return !!this.mailer && !(this.mailer instanceof NoopMailer); }
  mailerConfigured() { return this.verificationEnforced(); }
  isAdmin(userId) {
    const user = this.users.getUserById(userId);
    return !!user && this.adminEmailHashes.has(user.emailHash);
  }
  /* --- Email confirmation: hashed single-use token, 24h expiry --- */
  async _sendVerification(user, email) {
    const token = newToken();
    user.verifyTokenHash = this.protector.hmac('email-verify', token);
    user.verifyExpiresAt = this.now() + VERIFY_TTL_MS;
    this.users.saveUser(user);
    const verifyUrl = `${this.publicBaseUrl}/app/?verify=${encodeURIComponent(token)}`;
    try { await this.mailer.sendEmailVerification({ email, token, verifyUrl }); }
    catch { /* generic: registration still succeeds, resend available */ }
    return { sent: true };
  }
  async resendVerification(userId, email) {
    const user = this.users.getUserById(userId);
    if (!user) throw httpError(404, 'Account not found');
    if (user.emailVerified) return { sent: false, alreadyVerified: true };
    const addr = normalizeEmail(email) || this._displayEmail(user);
    if (!addr || this.protector.emailHash(addr) !== user.emailHash) {
      throw httpError(400, 'Enter the account email to resend confirmation');
    }
    return this._sendVerification(user, addr);
  }
  verifyEmail(token) {
    const hash = this.protector.hmac('email-verify', String(token || ''));
    const user = this.users.listUsers().find((u) => u.verifyTokenHash === hash);
    if (!user || !user.verifyExpiresAt || this.now() > user.verifyExpiresAt) {
      throw httpError(400, 'Confirmation link expired or invalid. Sign in and resend.');
    }
    user.emailVerified = true;
    user.verifyTokenHash = null;
    user.verifyExpiresAt = null;
    this.users.saveUser(user);
    if (this.audit) this.audit.log('account.email_verified', { userId: user.id });
    return { verified: true };
  }
  /* --- TOTP 2FA + recovery codes (hashed, single-use) --- */
  _verifySecondFactor(user, totpCode, recoveryCode) {
    const secret = this.protector.decryptString(user.totpSecretEnc);
    if (totpCode && secret && totp.verifyCode(secret, totpCode, this.now())) return true;
    if (recoveryCode) {
      const hash = this.protector.hmac('recovery-code',
        String(recoveryCode).toUpperCase().replace(/[^A-Z0-9]/g, ''));
      const idx = (user.recoveryCodeHashes || []).indexOf(hash);
      if (idx >= 0) {
        user.recoveryCodeHashes.splice(idx, 1); // single-use
        this.users.saveUser(user);
        return true;
      }
    }
    return false;
  }
  setupTotp(userId) {
    const user = this.users.getUserById(userId);
    if (!user) throw httpError(404, 'Account not found');
    if (user.totpEnabled) throw httpError(400, 'Two-factor already enabled');
    // Every setup call ROTATES the pending secret: any previously shown
    // secret/QR (e.g. screenshotted) and any authenticator entry made
    // from it immediately stop working. User must delete the old entry.
    const secret = totp.generateSecret();
    user.totpPendingSecretEnc = this.protector.encryptString(secret);
    if (!user.totpPendingSecretEnc) {
      throw httpError(503, 'Encryption key not configured; cannot store 2FA secret safely');
    }
    this.users.saveUser(user);
    // Generic label: no email in the otpauth URL/QR, and short enough
    // for the PWA's on-device QR encoder.
    const label = encodeURIComponent('account');
    return { secret, otpauthUrl: `otpauth://totp/Kanalisto:${label}?secret=${secret}&algorithm=SHA1&digits=6&period=30` };
  }
  confirmTotp(userId, code) {
    const user = this.users.getUserById(userId);
    if (!user) throw httpError(404, 'Account not found');
    const secret = this.protector.decryptString(user.totpPendingSecretEnc);
    if (!secret || !totp.verifyCode(secret, code, this.now())) {
      throw httpError(400, 'Invalid two-factor code. Use the newest code from the latest Kanalisto entry in your authenticator (delete older Kanalisto entries), check your phone time is set automatically, or tap Start again for a new secret.');
    }
    const recoveryCodes = totp.generateRecoveryCodes();
    user.totpSecretEnc = user.totpPendingSecretEnc;
    user.totpPendingSecretEnc = null;
    user.totpEnabled = true;
    user.recoveryCodeHashes = recoveryCodes.map((c) =>
      this.protector.hmac('recovery-code', c.replace(/[^A-Z0-9]/g, '')));
    this.users.saveUser(user);
    if (this.audit) this.audit.log('account.totp_enabled', { userId: user.id });
    return { totpEnabled: true, totpSetupRequired: false, recoveryCodes }; // shown once, never stored plaintext
  }
  disableTotp(userId, { totpCode, recoveryCode } = {}) {
    const user = this.users.getUserById(userId);
    if (!user) throw httpError(404, 'Account not found');
    if (!user.totpEnabled) return { totpEnabled: false };
    if (this.isAdmin(userId)) {
      throw httpError(400, 'Two-factor is required for admin accounts and cannot be disabled');
    }
    if (!this._verifySecondFactor(user, totpCode, recoveryCode)) {
      throw Object.assign(httpError(401, 'Enter a current two-factor or recovery code to turn 2FA off'),
        { code: 'totp_required' });
    }
    user.totpEnabled = false; user.totpSecretEnc = null;
    user.totpPendingSecretEnc = null; user.recoveryCodeHashes = [];
    this.users.saveUser(user);
    if (this.audit) this.audit.log('account.totp_disabled', { userId: user.id });
    return { totpEnabled: false, totpSetupRequired: false };
  }
  /* Reset 2FA after a lost/deleted authenticator entry. The signed-in
     session alone is NOT enough: re-prove identity with a single-use
     recovery code here, provider reauthentication (OAuthService ->
     resetTotpVerified), or an email link. Old secret + recovery codes
     are invalidated and other sessions revoked. Regular accounts are
     then simply 2FA-off (optional); admins land in the setup gate. */
  resetTotp(userId, { recoveryCode } = {}, { sourceKey = 'unknown' } = {}) {
    const user = this.users.getUserById(userId);
    if (!user) throw httpError(404, 'Account not found');
    const limitKey = `totp-reset:${this.protector.sourceHash(sourceKey)}:${user.id}`;
    if (this.loginLimiter.isLimited(limitKey)) {
      throw httpError(429, 'Too many attempts; try again later');
    }
    let method = null;
    if (recoveryCode && this._verifySecondFactor(user, null, recoveryCode)) {
      method = 'recovery_code';
    }
    if (!method) {
      this.loginLimiter.record(limitKey);
      if (this.audit) this.audit.log('account.totp_reset', { userId: user.id, outcome: 'denied' });
      throw httpError(401, 'Reset needs a recovery code, provider reauthentication, or an email reset link');
    }
    this.loginLimiter.reset(limitKey);
    return this._applyTotpReset(user, method);
  }
  // Google-reauthenticated reset (OAuthService verified the linked
  // Google identity belongs to this account in a fresh OAuth flow).
  resetTotpVerified(userId, method = 'google_reauth') {
    const user = this.users.getUserById(userId);
    if (!user) throw httpError(404, 'Account not found');
    return this._applyTotpReset(user, method);
  }
  /* Email-link reset: signed-in user requests a link to the account
     email; the token is stored HMAC-hashed, single-use, 30-min expiry.
     Opening the link does NOT reset (mail scanners prefetch links) —
     the landing page must POST the confirm. Confirming is the proof of
     mailbox control, so it needs no session and lands the account in
     the mandatory setup gate with a fresh session. Rate limited and
     audited; clear 503 when no mailer is configured. */
  async requestTotpResetEmail(userId, { sourceKey = 'unknown' } = {}) {
    const user = this.users.getUserById(userId);
    if (!user) throw httpError(404, 'Account not found');
    if (!user.totpEnabled) throw httpError(400, 'Two-factor is not set up yet — finish setup first');
    if (!this.mailerConfigured()) {
      if (this.audit) this.audit.log('account.totp_reset', { userId: user.id, outcome: 'denied:mailer_not_configured' });
      throw Object.assign(httpError(503,
        'Email is not configured on the server yet. Set RESEND_API_KEY + MAIL_FROM (or SMTP_URL + MAIL_FROM) in the server environment, then try again.'),
        { code: 'mailer_not_configured' });
    }
    const limitKey = `totp-reset-email:${this.protector.sourceHash(sourceKey)}:${user.id}`;
    if (this.totpResetEmailLimiter.isLimited(limitKey)) {
      throw httpError(429, 'Too many reset emails; wait an hour and try again');
    }
    const email = this._displayEmail(user);
    if (!email) throw httpError(400, 'No account email on file for the reset link');
    this.totpResetEmailLimiter.record(limitKey);
    const token = newToken();
    user.totpResetTokenHash = this.protector.hmac('totp-reset-email', token);
    user.totpResetExpiresAt = this.now() + TOTP_RESET_EMAIL_TTL_MS;
    this.users.saveUser(user); // hashed only; a new request kills the old link
    const resetUrl = `${this.publicBaseUrl}/app/?totp_reset=${encodeURIComponent(token)}`;
    try {
      const sent = await this.mailer.sendTotpReset({ email, token, resetUrl });
      if (!sent || sent.queued === false) throw new Error('mailer refused');
    } catch {
      user.totpResetTokenHash = null;
      user.totpResetExpiresAt = null;
      this.users.saveUser(user);
      if (this.audit) this.audit.log('account.totp_reset', { userId: user.id, outcome: 'denied:email_send_failed' });
      throw Object.assign(httpError(502, 'Reset email could not be sent. Check the mailer configuration and try again.'),
        { code: 'email_send_failed' });
    }
    if (this.audit) this.audit.log('account.totp_reset', { userId: user.id, outcome: 'ok:email_requested' });
    return { sent: true, expiresInMinutes: 30 };
  }
  // Signed-out lockout recovery: account has 2FA on but the user lost
  // the authenticator entry and has no session/recovery code. Generic
  // response always (no account enumeration); the single-use link to
  // the account mailbox is the proof, same as a password reset.
  async requestTotpResetEmailByEmail(email, { sourceKey = 'unknown' } = {}) {
    const normalized = normalizeEmail(email);
    const user = EMAIL_RE.test(normalized)
      ? this.users.getUserByEmailHash(this.protector.emailHash(normalized)) : null;
    if (user && user.totpEnabled && !user.disabled && this.mailerConfigured()) {
      try { await this.requestTotpResetEmail(user.id, { sourceKey }); }
      catch { /* rate limit / send failure: stay generic */ }
    }
    return { ok: true };
  }
  confirmTotpResetEmail(token, { sourceKey = 'unknown' } = {}) {
    const limitKey = `totp-reset-email-confirm:${this.protector.sourceHash(sourceKey)}`;
    if (this.loginLimiter.isLimited(limitKey)) {
      throw httpError(429, 'Too many attempts; try again later');
    }
    const hash = this.protector.hmac('totp-reset-email', String(token || ''));
    const user = this.users.listUsers().find((u) => u.totpResetTokenHash === hash);
    if (!user || !user.totpResetExpiresAt || this.now() > user.totpResetExpiresAt || user.disabled) {
      this.loginLimiter.record(limitKey);
      if (this.audit) this.audit.log('account.totp_reset', { userId: user ? user.id : null, outcome: 'denied:email_link' });
      throw httpError(400, 'Reset link expired or already used. Sign in and send a new reset email.');
    }
    this.loginLimiter.reset(limitKey);
    // Single-use: _applyTotpReset clears the token hash before issuing
    // the fresh gated session.
    return this._applyTotpReset(user, 'email_link');
  }
  _applyTotpReset(user, method) {
    user.totpEnabled = false;
    user.totpSecretEnc = null; // old authenticator entry dies here
    user.totpPendingSecretEnc = null;
    user.recoveryCodeHashes = []; // every old recovery code dies too
    user.totpResetTokenHash = null; // any pending email link dies too
    user.totpResetExpiresAt = null;
    this.users.saveUser(user);
    if (this.audit) {
      this.audit.log('account.totp_reset', { userId: user.id, outcome: `ok:${method}` });
    }
    // _issueSession revokes every previous session, then issues one
    // fresh session that is gated into mandatory setup.
    return { reset: true, method, user: this.publicUser(user), ...this._issueSession(user) };
  }
  /* Admin actions (AdminService enforces allowlist + admin 2FA). */
  setDisabled(userId, disabled) {
    const user = this.users.getUserById(userId);
    if (!user) throw httpError(404, 'Account not found');
    user.disabled = !!disabled;
    this.users.saveUser(user);
    if (disabled) this.sessions.deleteSessionsForUser(userId);
    return user;
  }
  maskedEmail(user) {
    const email = this._displayEmail(user);
    if (!email || !email.includes('@')) return '•••';
    const [local, domain] = email.split('@');
    return `${local.slice(0, 1)}•••@${domain}`;
  }
  revealEmail(userId) {
    const user = this.users.getUserById(userId);
    if (!user) throw httpError(404, 'Account not found');
    return this._displayEmail(user);
  }
  adminResetTotp(userId) {
    const user = this.users.getUserById(userId);
    if (!user) throw httpError(404, 'Account not found');
    user.totpEnabled = false; user.totpSecretEnc = null;
    user.totpPendingSecretEnc = null; user.recoveryCodeHashes = [];
    user.totpResetTokenHash = null; user.totpResetExpiresAt = null;
    this.users.saveUser(user);
    this.sessions.deleteSessionsForUser(user.id); // force fresh sign-in + setup
    return { reset: true, totpEnabled: false };
  }
  adminMarkEmailVerified(userId) {
    const user = this.users.getUserById(userId);
    if (!user) throw httpError(404, 'Account not found');
    user.emailVerified = true; user.verifyTokenHash = null; user.verifyExpiresAt = null;
    this.users.saveUser(user);
    return { emailVerified: true };
  }
  async adminResendVerification(userId) {
    const user = this.users.getUserById(userId);
    if (!user) throw httpError(404, 'Account not found');
    if (user.emailVerified) return { sent: false, alreadyVerified: true };
    if (!this.mailerConfigured()) {
      throw Object.assign(httpError(503, 'Email is not configured on the server yet.'),
        { code: 'mailer_not_configured' });
    }
    return this._sendVerification(user, this._displayEmail(user));
  }
  deleteAccountAdmin(userId) {
    const user = this.users.getUserById(userId);
    if (!user) throw httpError(404, 'Account not found');
    this.onDeleteAccount(user.id);
    this.sessions.deleteSessionsForUser(user.id);
    this.users.deleteUser(user.id);
    return { deleted: true };
  }
  // Blinded-trending consent (opt-in, default off) for session plays.
  setTrendingConsent(userId, enabled) {
    const user = this.users.getUserById(userId);
    if (!user) throw httpError(404, 'Account not found');
    if (typeof enabled !== 'boolean') throw httpError(400, 'enabled must be a boolean');
    user.shareTrending = enabled;
    this.users.saveUser(user);
    return { shareTrending: user.shareTrending };
  }
  // Phone public key: TVs encrypt catalogue snapshots to it. Public
  // material only — private components are rejected by the validator.
  setPhonePublicKey(userId, publicKeyJwk) {
    const user = this.users.getUserById(userId);
    if (!user) throw httpError(404, 'Account not found');
    const validated = validatePublicKeyJwk(publicKeyJwk);
    if (!validated) throw httpError(400, 'publicKeyJwk required');
    user.phonePublicKeyJwk = validated;
    this.users.saveUser(user);
    return { publicKeyJwk: validated };
  }
  getPhonePublicKey(userId) {
    const user = userId ? this.users.getUserById(userId) : null;
    return (user && user.phonePublicKeyJwk) || null;
  }
  getAccountByEmail(email) {
    return this.users.getUserByEmailHash(this.protector.emailHash(normalizeEmail(email)));
  }
  getAccountById(id) { return this.users.getUserById(id); }
  createPasswordlessAccount({ email, emailVerified }) {
    const normalized = normalizeEmail(email);
    if (!EMAIL_RE.test(normalized)) throw httpError(400, 'Provider did not share a valid email');
    if (this.users.getUserByEmailHash(this.protector.emailHash(normalized))) {
      throw httpError(409, 'An account with this email already exists. Sign in, then link the provider.');
    }
    return this.users.saveUser({
      id: crypto.randomUUID(),
      emailHash: this.protector.emailHash(normalized),
      emailEnc: this.protector.encryptString(normalized),
      // passwordless: no passwordHash field, ever
      emailVerified: !!emailVerified, // Google asserts verification
      plan: 'trial', disabled: false, lastLoginAt: null,
      billing: { trialEndsAt: new Date(this.now() + 7 * 24 * 60 * 60 * 1000).toISOString() },
      totpEnabled: false, totpSecretEnc: null, recoveryCodeHashes: [],
      shareTrending: false, phonePublicKeyJwk: null,
      createdAt: new Date(this.now()).toISOString(),
    });
  }

}

module.exports = { AuthService, DEFAULT_SESSION_TTL_MS };
