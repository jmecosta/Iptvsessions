'use strict';
/* GDPR Art. 15/20 data export: everything stored about the signed-in
   account, in machine-readable JSON. Excludes secrets by design:
   password/session/token hashes, OAuth subject hashes, provider
   credentials (never stored), and anonymous trending aggregates
   (not attributable to the account). */
class DataExportService {
  constructor({ authService, oauthService, pairingService, catalogueService, preferencesService, now = () => Date.now() }) {
    Object.assign(this, { authService, oauthService, pairingService, catalogueService, preferencesService, now });
  }
  exportForUser(publicUser) {
    const userId = publicUser.id;
    const devices = this.pairingService.listDevicesForUser(userId).map((d) => ({
      ...d,
      preferences: this.preferencesService ? this.preferencesService.get(d.deviceId).preferences : null,
    }));
    const catalogues = this.catalogueService.catalogues.list()
      .filter((c) => c.ownerUserId === userId)
      .map((c) => ({
        id: c.id, name: c.name, createdAt: c.createdAt, providerHash: c.providerHash,
        channels: c.channels.map((ch) => ({
          name: ch.name, group: ch.group, tvgId: ch.tvgId,
          country: ch.country, streamUrlTemplate: ch.streamUrlTemplate,
          logoPathTemplate: ch.logoPathTemplate,
        })),
      }));
    return {
      exportedAt: new Date(this.now()).toISOString(),
      account: {
        id: publicUser.id, email: publicUser.email,
        emailVerified: publicUser.emailVerified, createdAt: publicUser.createdAt,
        linkedProviders: this.oauthService ? this.oauthService.listLinked(userId) : [],
      },
      devices,
      catalogues,
      notes: [
        'Playlist credentials and provider hostnames are never stored by Kanalisto; they live only on your TV.',
        'Trending counts are anonymous aggregates and cannot be attributed to your account, so they are not included.',
        'No payment card data is ever stored by Kanalisto.',
      ],
    };
  }
}
module.exports = { DataExportService };
