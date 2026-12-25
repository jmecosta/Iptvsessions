'use strict';
// Single responsibility: Kanalisto account auth use-cases
// (register/login/logout/me/delete, session issue/verify/revoke).
// Depends on injected UserRepository + SessionRepository interfaces, rate
// limiters, clock, password hasher, mailer, and an account-deletion cascade
// callback — never on HTTP or concrete storage.
//
// Kanalisto account auth ONLY. IPTV playlist credentials still never reach
// the backend (credential-free rule, AGENTS.md). Passwords are scrypt-hashed,
// session tokens are stored hash-only, errors are generic (no enumeration).
const crypto = require('node:crypto');
const { sha256, newToken } = require('../tokens');
const { hashPassword, verifyPassword, MIN_PASSWORD_LENGTH, MAX_PASSWORD_LENGTH } = require('../passwords');
const { InMemoryRateLimiter } = require('../rate-limiter');
const { NoopMailer } = require('./mailer');

const DEFAULT_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function httpError(status, message) { return Object.assign(new Error(message), { status }); }
function normalizeEmail(email) { return String(email || '').trim().toLowerCase(); }
function publicUser(user) {
  return { id: user.id, email: user.email, emailVerified: !!user.emailVerified, createdAt: user.createdAt };
}

class AuthService {
  constructor({
    userRepository,
    sessionRepository,
    now = () => Date.now(),
    sessionTtlMs = DEFAULT_SESSION_TTL_MS,
    passwordParams, // tests inject cheaper scrypt params
    loginRateLimiter,
    registerRateLimiter,
    mailer = new NoopMailer(),
    onDeleteAccount = () => {}, // cascade: devices + private catalogues
  } = {}) {
    if (!userRepository) throw new Error('AuthService requires a userRepository');
    if (!sessionRepository) throw new Error('AuthService requires a sessionRepository');
    this.users = userRepository;
    this.sessions = sessionRepository;
    this.now = now;
    this.sessionTtlMs = sessionTtlMs;
    this.passwordParams = passwordParams;
    this.loginLimiter = loginRateLimiter
      || new InMemoryRateLimiter({ maxAttempts: 10, windowMs: 15 * 60 * 1000, now });
    this.registerLimiter = registerRateLimiter
      || new InMemoryRateLimiter({ maxAttempts: 10, windowMs: 60 * 60 * 1000, now });
    this.mailer = mailer;
    this.onDeleteAccount = onDeleteAccount;
    // Verified against for unknown emails so login timing does not reveal
    // whether an account exists.
    this._dummyHash = hashPassword(crypto.randomBytes(24).toString('base64'), passwordParams);
  }

  _validateCredentials(email, password) {
    if (!EMAIL_RE.test(email) || email.length > 254) throw httpError(400, 'Enter a valid email address');
    if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) {
      throw httpError(400, `Password must be at least ${MIN_PASSWORD_LENGTH} characters`);
    }
    if (password.length > MAX_PASSWORD_LENGTH) throw httpError(400, 'Password is too long');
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

  async register({ email, password } = {}, { sourceKey = 'unknown' } = {}) {
    const normalized = normalizeEmail(email);
    this._validateCredentials(normalized, password);
    if (this.registerLimiter.isLimited(`register:${sourceKey}`)) {
      throw httpError(429, 'Too many attempts; try again later');
    }
    this.registerLimiter.record(`register:${sourceKey}`);
    if (this.users.getUserByEmail(normalized)) {
      // Generic: do not confirm that the email is already registered.
      throw httpError(400, 'Registration failed. Check your details or sign in.');
    }
    const user = this.users.saveUser({
      id: crypto.randomUUID(),
      email: normalized,
      passwordHash: hashPassword(password, this.passwordParams),
      emailVerified: false,
      createdAt: new Date(this.now()).toISOString(),
    });
    // Verification email is a production TODO (NoopMailer sends nothing).
    await this.mailer.sendEmailVerification({ email: user.email, token: newToken() });
    return { user: publicUser(user), ...this._issueSession(user) };
  }

  login({ email, password } = {}, { sourceKey = 'unknown' } = {}) {
    const normalized = normalizeEmail(email);
    const limitKey = `login:${sourceKey}:${normalized}`;
    if (this.loginLimiter.isLimited(limitKey)) {
      throw httpError(429, 'Too many attempts; try again later');
    }
    const user = EMAIL_RE.test(normalized) ? this.users.getUserByEmail(normalized) : null;
    const ok = verifyPassword(String(password || ''), user && user.passwordHash ? user.passwordHash : this._dummyHash);
    // Social-only accounts have passwordHash=null: password login always fails.
    if (!user || !ok) {
      this.loginLimiter.record(limitKey);
      throw httpError(401, 'Invalid email or password');
    }
    this.loginLimiter.reset(limitKey);
    return { user: publicUser(user), ...this._issueSession(user) };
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
    return user ? publicUser(user) : null;
  }

  logout(token) {
    if (!token) return false;
    return this.sessions.deleteSessionByTokenHash(sha256(token));
  }

  // GDPR erasure: password-confirmed, cascades to devices + private
  // catalogues via the injected callback, then removes sessions + user.
  deleteAccount(userId, password) {
    const user = this.users.getUserById(userId);
    if (!user) throw httpError(404, 'Account not found');
    // Social-only accounts confirm by typing DELETE instead of a password.
    const confirmed = user.passwordHash
      ? verifyPassword(String(password || ''), user.passwordHash)
      : String(password || '') === 'DELETE';
    if (!confirmed) throw httpError(401, 'Invalid email or password');
    this.onDeleteAccount(user.id);
    this.sessions.deleteSessionsForUser(user.id);
    this.users.deleteUser(user.id);
    return { deleted: true };
  }

  // --- Social login support (OAuthService) ---
  // Issue a normal session for an already-authenticated user (social login
  // gets exactly the same session semantics as password login).
  issueSessionForUser(user) {
    return { user: publicUser(user), ...this._issueSession(user) };
  }
  getAccountByEmail(email) { return this.users.getUserByEmail(normalizeEmail(email)); }
  getAccountById(id) { return this.users.getUserById(id); }
  hasPassword(userId) {
    const user = this.users.getUserById(userId);
    return !!(user && user.passwordHash);
  }
  createSocialAccount({ email, emailVerified }) {
    const normalized = normalizeEmail(email);
    if (!EMAIL_RE.test(normalized)) throw httpError(400, 'Provider did not share a valid email');
    if (this.users.getUserByEmail(normalized)) {
      throw httpError(409, 'An account with this email already exists. Sign in, then link the provider.');
    }
    return this.users.saveUser({
      id: crypto.randomUUID(),
      email: normalized,
      passwordHash: null, // social-only until a password is set
      emailVerified: !!emailVerified,
      createdAt: new Date(this.now()).toISOString(),
    });
  }

  // Always the same response, account or not (no enumeration). Real reset
  // tokens/emails are a production TODO behind the mailer interface; the
  // stub mailer sends nothing, so no reset is possible yet.
  async requestPasswordReset({ email } = {}) {
    const user = this.users.getUserByEmail(normalizeEmail(email));
    if (user) await this.mailer.sendPasswordReset({ email: user.email, token: newToken() });
    return { accepted: true };
  }
}

module.exports = { AuthService, DEFAULT_SESSION_TTL_MS };
