'use strict';
/* Admin access: ADMIN_EMAILS allowlist (hashed in AuthService), 2FA
   mandatory for every account (admins included), pseudonymous account list (no plaintext emails by
   default), every action audited without PII. Disable/delete cascade
   through AuthService (devices/catalogues/identities/sessions). */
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
  listUsers(publicUser) {
    this.requireAdmin(publicUser);
    const users = this.authService.users.listUsers().map((u) => ({
      id: u.id,
      idHash: this.protector.actorHash(u.id),
      createdAt: u.createdAt,
      lastLoginAt: u.lastLoginAt || null,
      emailVerified: !!u.emailVerified,
      totpEnabled: !!u.totpEnabled,
      plan: u.plan || 'free',
      status: u.disabled ? 'disabled' : 'active',
      isAdmin: this.authService.isAdmin(u.id),
      devices: this.pairingService.devices.listDevicesByOwner(u.id).length,
      catalogues: this.catalogueService.catalogues.list()
        .filter((c) => c.ownerUserId === u.id).length,
      providers: this.oauthService
        ? this.oauthService.identities.listIdentitiesForUser(u.id).map((i) => i.provider) : [],
      // No plaintext email by default. Ever.
    })).sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
    if (this.audit) this.audit.log('admin.list_users', { userId: publicUser.id });
    return { users };
  }
  setDisabled(publicUser, targetId, disabled) {
    this.requireAdmin(publicUser);
    if (targetId === publicUser.id && disabled) {
      throw httpError(400, 'You cannot disable your own admin account');
    }
    const user = this.authService.setDisabled(targetId, disabled);
    if (this.audit) {
      this.audit.log(disabled ? 'admin.disable_user' : 'admin.enable_user',
        { userId: publicUser.id });
    }
    return { id: user.id, status: user.disabled ? 'disabled' : 'active' };
  }
  deleteUser(publicUser, targetId) {
    this.requireAdmin(publicUser);
    if (targetId === publicUser.id) throw httpError(400, 'Use account deletion for your own account');
    const result = this.authService.deleteAccountAdmin(targetId);
    if (this.audit) this.audit.log('admin.delete_user', { userId: publicUser.id });
    return result;
  }
}
module.exports = { AdminService };
