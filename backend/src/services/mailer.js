'use strict';
/* Mailer interface (dependency-inverted):
     sendEmailVerification({email, token, verifyUrl})
     sendTotpReset({email, token, resetUrl})   // 30-min single-use link
     sendMagicLink({email, token, magicUrl})  // 15-min single-use sign-in
   Implementations from env (never commit keys):
   - RESEND_API_KEY + MAIL_FROM  -> Resend HTTP API (preferred)
   - SMTP_URL + MAIL_FROM        -> nodemailer SMTP transport
   - neither                     -> NoopMailer (sends nothing)
   Tokens are single-use, hashed at rest in AuthService, 24h expiry. */
class NoopMailer {
  async sendEmailVerification() { return { queued: false, reason: 'mailer-not-configured' }; }
  async sendTotpReset() { return { queued: false, reason: 'mailer-not-configured' }; }
  async sendMagicLink() { return { queued: false, reason: 'mailer-not-configured' }; }
}
class ResendMailer {
  constructor({ apiKey, from, fetchImpl = globalThis.fetch }) {
    this.apiKey = apiKey; this.from = from; this.fetch = fetchImpl;
  }
  async _send(to, subject, text) {
    const res = await this.fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: this.from, to: [to], subject, text }),
    });
    if (!res.ok) throw new Error(`Resend send failed (${res.status})`);
    return { queued: true };
  }
  sendEmailVerification({ email, verifyUrl }) {
    return this._send(email, 'Confirm your Kanalisto email',
      `Confirm your Kanalisto account (link expires in 24 hours):\n${verifyUrl}\n\nIf you did not sign up, ignore this email.`);
  }
  sendTotpReset({ email, resetUrl }) {
    return this._send(email, 'Reset your Kanalisto two-factor',
      `Reset two-factor for your Kanalisto account (link expires in 30 minutes, works once):\n${resetUrl}\n\nOpen the link and confirm the reset, then set up a new authenticator entry. Your old code and recovery codes stop working.\n\nIf you did not request this, ignore this email — nothing changes.`);
  }
  sendMagicLink({ email, magicUrl }) {
    return this._send(email, 'Sign in to Kanalisto',
      `Sign in to Kanalisto (link expires in 15 minutes, works once):
${magicUrl}

Open the link and confirm sign-in. No password needed.

If you did not request this, ignore this email.`);
  }
}
class SmtpMailer {
  constructor({ smtpUrl, from, transport = null }) {
    this.from = from;
    this.transport = transport || require('nodemailer').createTransport(smtpUrl);
  }
  async _send(to, subject, text) {
    await this.transport.sendMail({ from: this.from, to, subject, text });
    return { queued: true };
  }
  sendEmailVerification({ email, verifyUrl }) {
    return this._send(email, 'Confirm your Kanalisto email',
      `Confirm your Kanalisto account (link expires in 24 hours):\n${verifyUrl}\n\nIf you did not sign up, ignore this email.`);
  }
  sendTotpReset({ email, resetUrl }) {
    return this._send(email, 'Reset your Kanalisto two-factor',
      `Reset two-factor for your Kanalisto account (link expires in 30 minutes, works once):\n${resetUrl}\n\nOpen the link and confirm the reset, then set up a new authenticator entry. Your old code and recovery codes stop working.\n\nIf you did not request this, ignore this email — nothing changes.`);
  }
  sendMagicLink({ email, magicUrl }) {
    return this._send(email, 'Sign in to Kanalisto',
      `Sign in to Kanalisto (link expires in 15 minutes, works once):
${magicUrl}

Open the link and confirm sign-in. No password needed.

If you did not request this, ignore this email.`);
  }
}
function mailerFromEnv(env = process.env) {
  if (env.RESEND_API_KEY && env.MAIL_FROM) return new ResendMailer({ apiKey: env.RESEND_API_KEY, from: env.MAIL_FROM });
  if (env.SMTP_URL && env.MAIL_FROM) return new SmtpMailer({ smtpUrl: env.SMTP_URL, from: env.MAIL_FROM });
  return new NoopMailer();
}
module.exports = { NoopMailer, ResendMailer, SmtpMailer, mailerFromEnv };
