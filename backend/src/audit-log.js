'use strict';
/* Audit log without PII: structured JSON lines with event name, timestamp,
   and a peppered actor hash only. Never email, IP, token, playlist URL,
   provider host, or channel title. Retention is the host log policy
   (docs/PRIVACY.md); events support breach investigation (GDPR Art. 33). */
class AuditLogger {
  constructor({ protector = null, sink = (line) => console.log(line), now = () => Date.now() } = {}) {
    this.protector = protector;
    this.sink = sink;
    this.now = now;
    this.entries = []; // bounded in-memory ring for Admin audit view
  }
  log(event, { userId = null, targetUserId = null, outcome = 'ok' } = {}) {
    const entry = {
      ts: new Date(this.now()).toISOString(),
      audit: event,
      actor: this.protector ? this.protector.actorHash(userId) : null,
      target: targetUserId && this.protector ? this.protector.actorHash(targetUserId) : null,
      outcome,
    };
    this.entries.push(entry); if (this.entries.length > 500) this.entries.splice(0, this.entries.length - 500);
    try { this.sink(JSON.stringify(entry)); } catch { /* audit must never break requests */ }
    return entry;
  }
  recent(limit = 100) { return this.entries.slice(-Math.max(1, Math.min(500, limit))).reverse(); }
}
module.exports = { AuditLogger };
