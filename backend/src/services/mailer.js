'use strict';
// Mailer interface (dependency-inverted): sendEmailVerification({email, token}),
// sendPasswordReset({email, token}). Production injects a real transactional
// email implementation (EU processor, see docs/LEGAL.md).
//
// This stub deliberately sends NOTHING — no fake email sending. Until a real
// mailer is wired in server.js, email verification and password reset are
// unavailable and accounts are usable without verification (documented
// production TODO in docs/ARCHITECTURE.md).

class NoopMailer {
  async sendEmailVerification() { return { queued: false, reason: 'mailer-not-configured' }; }
  async sendPasswordReset() { return { queued: false, reason: 'mailer-not-configured' }; }
}

module.exports = { NoopMailer };
