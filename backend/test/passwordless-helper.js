'use strict';
/* Passwordless test fixtures: mint a session directly through
   AuthService (account creation as magic-link/OAuth confirm would),
   plus a capturing mailer for real magic-link flow tests. */
function sessionFor(auth, email, { emailVerified = true } = {}) {
  const normalized = String(email).trim().toLowerCase();
  let user = auth.getAccountByEmail(normalized);
  if (!user) user = auth.createPasswordlessAccount({ email: normalized, emailVerified });
  return auth.issueSessionForUser(user, normalized);
}
function mintSession(built, email, opts) {
  const session = sessionFor(built.authService, email, opts);
  return { status: 201, json: session };
}
function capturingMailer() {
  const sent = [];
  const mailer = {
    sent,
    async sendMagicLink(msg) { sent.push({ kind: 'magic', ...msg }); return { queued: true }; },
    async sendEmailVerification(msg) { sent.push({ kind: 'verify', ...msg }); return { queued: true }; },
    async sendTotpReset(msg) { sent.push({ kind: 'totp-reset', ...msg }); return { queued: true }; },
  };
  return mailer;
}
module.exports = { sessionFor, mintSession, capturingMailer };
