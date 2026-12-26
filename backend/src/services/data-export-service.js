'use strict';
/* GDPR Art. 15/20 data export: everything stored about the signed-in
   account, in machine-readable JSON. Excludes secrets by design:
   password/session/token hashes, OAuth subject hashes, and blinded
   trending aggregates (not attributable to the account). Zero catalogue
   metadata is stored, so none is exported; encrypted preferences /
   snapshots are reported as presence + timestamps only. */
class DataExportService {
  constructor({ authService, oauthService, pairingService, encryptedBlobService, now = () => Date.now() }) {
    Object.assign(this, { authService, oauthService, pairingService, encryptedBlobService, now });
  }
  exportForUser(publicUser) {
    const userId = publicUser.id;
    const stored = this.authService.getAccountById(userId);
    const devices = this.pairingService.listDevicesForUser(userId).map((d) => {
      const prefs = this.encryptedBlobService
        ? this.encryptedBlobService.preferencesStatus(d.deviceId) : null;
      const snapshot = this.encryptedBlobService
        ? this.encryptedBlobService.getSnapshot(d.deviceId) : null;
      return {
        ...d, // includes per-device shareTrending consent
        encryptedPreferences: prefs && prefs.updatedAt
          ? { encrypted: true, updatedAt: prefs.updatedAt } : null,
        encryptedSnapshot: snapshot
          ? { encrypted: true, received: snapshot.received,
            totalChunks: snapshot.totalChunks, expiresAt: snapshot.expiresAt }
          : null,
      };
    });
    return {
      exportedAt: new Date(this.now()).toISOString(),
      account: {
        id: publicUser.id, email: publicUser.email,
        emailVerified: publicUser.emailVerified, createdAt: publicUser.createdAt,
        shareTrending: !!(stored && stored.shareTrending === true),
        phonePublicKeyJwk: (stored && stored.phonePublicKeyJwk) || null,
        linkedProviders: this.oauthService ? this.oauthService.listLinked(userId) : [],
      },
      devices,
      notes: [
        'Playlist credentials, provider hostnames, and catalogue metadata are never stored by Kanalisto; they live only on your devices, relayed as ciphertext.',
        'Trending counts are blinded token aggregates and cannot be attributed to your account, so they are not included.',
        'No payment card data is ever stored by Kanalisto.',
      ],
    };
  }
}
module.exports = { DataExportService };
