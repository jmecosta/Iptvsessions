'use strict';
// Single responsibility: phone-first onboarding orchestration.
// TV shows a pairing code (PairingService); the signed-in phone adds the
// playlist here: catalogue metadata is stored private to the account and
// assigned to the device, credentials travel only as ciphertext through
// CredentialRelayService. The TV polls status, decrypts locally, loads the
// assigned catalogue, and reports ready. No typing on the TV, ever.
//
// TV-fetch fallback (provider blocks browser CORS on the phone): the phone
// encrypts {playlistUrl, providerBase, username, password} to the TV
// (relay purpose 'tv-fetch', mode 'tv-fetch' below). The TV downloads the
// M3U directly from the provider, parses locally, and uploads only
// credential-free metadata/templates via submitDeviceCatalogue(). The
// backend never sees the playlist URL, hostname, or credentials.
//
// Device onboardingStatus lifecycle:
//   waiting_pair -> paired_waiting_playlist -> loading_catalogue -> ready
// (loading_catalogue = playlist uploaded, TV has not confirmed ready yet;
//  re-adding a playlist from the phone returns the device to that state.)

const STATUSES = ['waiting_pair', 'paired_waiting_playlist', 'loading_catalogue', 'ready'];

class OnboardingService {
  constructor({ deviceRepository, catalogueService, credentialRelayService, now = () => Date.now() }) {
    if (!deviceRepository) throw new Error('OnboardingService requires a deviceRepository');
    if (!catalogueService) throw new Error('OnboardingService requires a catalogueService');
    if (!credentialRelayService) throw new Error('OnboardingService requires a credentialRelayService');
    this.devices = deviceRepository;
    this.catalogues = catalogueService;
    this.relay = credentialRelayService;
    this.now = now;
  }

  _device(deviceId) {
    const device = this.devices.getDevice(deviceId);
    if (!device) throw Object.assign(new Error('Device not found'), { status: 404 });
    return device;
  }

  _ownedDevice(deviceId, userId) {
    const device = this.devices.getDevice(deviceId);
    if (!device || !userId || device.ownerUserId !== userId) {
      throw Object.assign(new Error('Device not found'), { status: 404 });
    }
    return device;
  }

  status(deviceId) {
    const device = this._device(deviceId);
    return {
      deviceId: device.id,
      deviceName: device.name,
      platform: device.platform,
      onboardingStatus: device.onboardingStatus || (device.ownerUserId ? 'paired_waiting_playlist' : 'waiting_pair'),
      paired: !!device.ownerUserId,
      catalogueId: device.catalogueId || null,
      hasPublicKey: !!device.publicKeyJwk,
      credentialRelayPending: this.relay.hasPending(deviceId),
      credentialRelayPurpose: this.relay.pendingPurpose(deviceId),
      onboardingError: device.onboardingError || null,
      updatedAt: device.onboardingUpdatedAt || null,
    };
  }

  // Phone (session owner): add/replace this TV's playlist.
  // input: {name, providerHash, channels:[metadata+templates],
  //         encryptedCredentials:{algorithm, wrappedKey|ephemeralPublicKeyJwk, iv, ciphertext}}
  // TV-fetch mode: {mode:'tv-fetch', encryptedCredentials} — no channels;
  // the encrypted payload carries playlistUrl and the TV fetches/parses the
  // M3U itself, then submitDeviceCatalogue() assigns the result.
  addPlaylist(deviceId, userId, input = {}) {
    const device = this._ownedDevice(deviceId, userId);
    if (!input.encryptedCredentials) {
      throw Object.assign(
        new Error('encryptedCredentials required: credentials are encrypted to the TV, never sent plaintext'),
        { status: 400 });
    }
    if (input.mode === 'tv-fetch') {
      if (input.channels || input.providerHash) {
        throw Object.assign(
          new Error('tv-fetch mode takes no channels/providerHash: the TV parses the playlist and uploads metadata itself'),
          { status: 400 });
      }
      const relay = this.relay.upload(deviceId, userId, {
        ...input.encryptedCredentials, purpose: 'tv-fetch',
      });
      device.onboardingStatus = 'loading_catalogue';
      device.onboardingError = null;
      device.onboardingUpdatedAt = new Date(this.now()).toISOString();
      this.devices.saveDevice(device);
      return {
        mode: 'tv-fetch',
        relayId: relay.relayId,
        relayExpiresAt: relay.expiresAt,
        onboardingStatus: device.onboardingStatus,
      };
    }
    const catalogue = this.catalogues.addFromMetadata(
      input.name || 'My playlist', input.channels, input.providerHash, userId);
    let relay;
    try {
      relay = this.relay.upload(deviceId, userId, {
        ...input.encryptedCredentials, catalogueId: catalogue.id,
      });
    } catch (err) {
      // Do not leave an orphan catalogue assigned to nothing.
      this.catalogues.deleteById(catalogue.id);
      throw err;
    }
    device.catalogueId = catalogue.id;
    device.onboardingStatus = 'loading_catalogue';
    device.onboardingError = null;
    device.onboardingUpdatedAt = new Date(this.now()).toISOString();
    this.devices.saveDevice(device);
    return {
      catalogue: catalogue.summary(),
      relayId: relay.relayId,
      relayExpiresAt: relay.expiresAt,
      onboardingStatus: device.onboardingStatus,
    };
  }

  // TV (device token, enforced by caller): after a tv-fetch, the TV uploads
  // the credential-free metadata/templates it parsed locally. Assigned to
  // the device and owned by the paired account; validation rejects any
  // credential fields / absolute stream URLs before storage.
  submitDeviceCatalogue(deviceId, input = {}) {
    const device = this._device(deviceId);
    if (!device.ownerUserId) {
      throw Object.assign(new Error('TV is not paired to an account yet'), { status: 409 });
    }
    const catalogue = this.catalogues.addFromMetadata(
      input.name || 'My playlist', input.channels, input.providerHash, device.ownerUserId);
    device.catalogueId = catalogue.id;
    device.onboardingStatus = 'loading_catalogue';
    device.onboardingError = null;
    device.onboardingUpdatedAt = new Date(this.now()).toISOString();
    this.devices.saveDevice(device);
    return { catalogue: catalogue.summary(), onboardingStatus: device.onboardingStatus };
  }

  // TV (device token): tv-fetch/parse failed. Surface a short, sanitized
  // message to the phone and return to paired_waiting_playlist so the user
  // can retry (upload/paste) instead of staring at a spinner. The TV must
  // never include the playlist URL or credentials in the message.
  reportError(deviceId, message) {
    const device = this._device(deviceId);
    device.onboardingError = String(message || 'TV could not load the playlist.')
      .replace(/https?:\/\/\S+/gi, '[url]').slice(0, 300);
    device.onboardingStatus = device.ownerUserId ? 'paired_waiting_playlist' : 'waiting_pair';
    device.onboardingUpdatedAt = new Date(this.now()).toISOString();
    this.devices.saveDevice(device);
    return this.status(deviceId);
  }

  // TV (device token, enforced by caller): assigned catalogue metadata page.
  // Templates only — the TV adds its local provider base + credentials.
  deviceCatalogue(deviceId, { offset = 0, limit = 1000 } = {}) {
    const device = this._device(deviceId);
    if (!device.catalogueId) return null;
    const catalogue = this.catalogues.get(device.catalogueId);
    if (!catalogue) return null;
    const page = catalogue.listChannels({ offset, limit });
    return {
      catalogue: catalogue.summary(),
      groups: catalogue.listGroups(),
      offset: page.offset,
      total: page.total,
      channels: page.channels,
    };
  }

  // TV confirms credentials decrypted + catalogue loaded locally.
  markReady(deviceId) {
    const device = this._device(deviceId);
    device.onboardingStatus = 'ready';
    device.onboardingError = null;
    device.onboardingUpdatedAt = new Date(this.now()).toISOString();
    device.lastSeenAt = device.onboardingUpdatedAt;
    this.devices.saveDevice(device);
    return this.status(deviceId);
  }
}

module.exports = { OnboardingService, STATUSES };
