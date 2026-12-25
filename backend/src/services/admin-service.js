'use strict';
/* Admin area: ADMIN_EMAILS allowlist + mandatory admin 2FA. Account
   list/detail are pseudonymous (masked email); plaintext email only via
   explicit reveal, audited. Every action audited with actor+target hashes,
   never PII. Disable/delete/reset cascade through AuthService. */
function httpError(status, message, code) {
  return Object.assign(new Error(message), { status, ...(code ? { code } : {}) });
}
class AdminService {
  constructor({ authService, pairingService, catalogueService, oauthService, protector, audit }) {
    Object.assign(this, { authService, pairingService, catalogueService, oauthService, protector, audit });
  }
  requireAdmin(publicUser) {
    if (!publicUser || !this.authService.isAdmin(publicUser.id)) {
      throw httpError(403, 'Admin access required');
    }
    const admin = this.authService.getAccountById(publicUser.id);
    if (!admin.totpEnabled) {
      throw httpError(403, 'Set up two-factor authentication first — it is required for every account',
        'totp_setup_required');
    }
    return admin;
  }
  _audit(event, admin, targetId, outcome = 'ok') {
    if (this.audit) this.audit.log(event, { userId: admin.id, targetUserId: targetId, outcome });
  }
  _target(targetId) {
    const user = this.authService.getAccountById(targetId);
    if (!user) throw httpError(404, 'Account not found');
    return user;
  }
  _summary(u) {
    return {
      id: u.id,
      idHash: this.protector.actorHash(u.id),
      emailMasked: this.authService.maskedEmail(u),
      createdAt: u.createdAt,
      lastLoginAt: u.lastLoginAt || null,
      emailVerified: !!u.emailVerified,
      totpEnabled: !!u.totpEnabled,
      hasPassword: !!u.passwordHash,
      plan: u.plan || 'trial',
      status: u.disabled ? 'disabled' : 'active',
      isAdmin: this.authService.isAdmin(u.id),
      devices: this.pairingService.devices.listDevicesByOwner(u.id).length,
      catalogues: this.catalogueService.catalogues.list()
        .filter((c) => c.ownerUserId === u.id).length,
      providers: this.oauthService
        ? this.oauthService.identities.listIdentitiesForUser(u.id).map((i) => i.provider) : [],
    };
  }
  listUsers(publicUser, { q = '' } = {}) {
    this.requireAdmin(publicUser);
    const needle = String(q || '').trim().toLowerCase();
    let users = this.authService.users.listUsers().map((u) => this._summary(u));
    if (needle) {
      users = users.filter((u) => [u.id, u.idHash, u.emailMasked, u.status, u.plan,
        u.emailVerified ? 'verified' : 'unverified',
        u.totpEnabled ? '2fa on' : '2fa off', ...u.providers]
        .join(' ').toLowerCase().includes(needle));
    }
    users.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    this._audit('admin.list_users', publicUser, null);
    return { users, total: users.length, mailerEnabled: this.authService.mailerConfigured() };
  }
  getUser(publicUser, targetId) {
    this.requireAdmin(publicUser);
    const user = this._target(targetId);
    const devices = this.pairingService.listDevicesForUser(user.id)
      .map(({ nowPlaying, ...d }) => d); // no viewing titles in admin
    const catalogues = this.catalogueService.catalogues.list()
      .filter((c) => c.ownerUserId === user.id)
      .map((c) => { const s = c.summary(); delete s.providerHash; return s; });
    this._audit('admin.view_user', publicUser, user.id);
    return { user: this._summary(user), devices, catalogues,
      mailerEnabled: this.authService.mailerConfigured() };
  }
  revealEmail(publicUser, targetId) {
    this.requireAdmin(publicUser);
    const user = this._target(targetId);
    this._audit('admin.reveal_email', publicUser, user.id);
    return { email: this.authService.revealEmail(user.id) };
  }
  async action(publicUser, targetId, action) {
    this.requireAdmin(publicUser);
    const user = this._target(targetId);
    const self = targetId === publicUser.id;
    let result;
    if (action === 'disable' || action === 'enable') {
      if (self && action === 'disable') throw httpError(400, 'You cannot disable your own admin account');
      const updated = this.authService.setDisabled(targetId, action === 'disable');
      result = { id: updated.id, status: updated.disabled ? 'disabled' : 'active' };
    } else if (action === 'reset-2fa') {
      if (self) throw httpError(400, 'Reset your own 2FA from Account → Reset 2FA');
      result = this.authService.adminResetTotp(targetId);
    } else if (action === 'mark-verified') {
      result = this.authService.adminMarkEmailVerified(targetId);
    } else if (action === 'resend-confirmation') {
      result = await this.authService.adminResendVerification(targetId);
    } else if (action === 'delete') {
      if (self) throw httpError(400, 'Use account deletion for your own account');
      result = this.authService.deleteAccountAdmin(targetId);
    } else {
      throw httpError(404, 'Unknown admin action');
    }
    this._audit(`admin.${action.replace(/-/g, '_')}_user`, publicUser, targetId);
    return result;
  }
  // Back-compat wrappers
  setDisabled(publicUser, targetId, disabled) {
    return this.action(publicUser, targetId, disabled ? 'disable' : 'enable');
  }
  deleteUser(publicUser, targetId) { return this.action(publicUser, targetId, 'delete'); }
  auditLog(publicUser, limit = 100) {
    this.requireAdmin(publicUser);
    const entries = this.audit && this.audit.recent ? this.audit.recent(limit) : [];
    this._audit('admin.view_audit', publicUser, null);
    return { entries };
  }
}
module.exports = { AdminService };
