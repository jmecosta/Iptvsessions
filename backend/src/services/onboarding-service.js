'use strict';
// Single responsibility: phone-first onboarding orchestration.
// TV shows a pairing code (PairingService); the signed-in phone adds the
// playlist as ciphertext only through CredentialRelayService:
//   mode 'tv-fetch'         encrypted {playlistUrl, credentials}; the TV
//                           downloads/parses/indexes locally.
//   mode 'encrypted-import' encrypted {channels, credentials} parsed on
//                           the phone/Android companion.
// Zero backend catalogue metadata: no channels/providerHash/catalogueId
// are accepted or stored, and there is no backend playlist fetch. The TV
// polls status, decrypts locally, and reports ready. No typing on the TV.
//
// Device onboardingStatus lifecycle:
//   waiting_pair -> paired_waiting_playlist -> loading_playlist -> ready
// (loading_playlist = encrypted playlist relayed, TV has not confirmed
//  ready yet; re-adding a playlist returns the device to that state.)

const { assertNoCredentials, assertNoCardData, badRequest, isSafeDiagnosticCode } = require('../validation');
const { cleanDevice, ONBOARDING_STATUSES } = require('../device-cleanup');
const { PURPOSES } = require('./credential-relay-service');

const STATUSES = ONBOARDING_STATUSES;

class OnboardingService {
  constructor({ deviceRepository, credentialRelayService, now = () => Date.now() }) {
    if (!deviceRepository) throw new Error('OnboardingService requires a deviceRepository');
    if (!credentialRelayService) throw new Error('OnboardingService requires a credentialRelayService');
    this.devices = deviceRepository;
    this.relay = credentialRelayService;
    this.now = now;
  }

  _device(deviceId) {
    const device = this.devices.getDevice(deviceId);
    if (!device) throw Object.assign(new Error('Device not found'), { status: 404 });
    cleanDevice(device);
    return device;
  }

  _ownedDevice(deviceId, userId) {
    const device = this.devices.getDevice(deviceId);
    if (!device || !userId || device.ownerUserId !== userId) {
      throw Object.assign(new Error('Device not found'), { status: 404 });
    }
    cleanDevice(device);
    return device;
  }

  status(deviceId) {
    const device = this._device(deviceId);
    return {
      deviceId: device.id,
      deviceName: device.name,
      platform: device.platform,
      onboardingStatus: device.onboardingStatus
        || (device.ownerUserId ? 'paired_waiting_playlist' : 'waiting_pair'),
      paired: !!device.ownerUserId,
      hasPublicKey: !!device.publicKeyJwk,
      credentialRelayPending: this.relay.hasPending(deviceId),
      credentialRelayPurpose: this.relay.pendingPurpose(deviceId),
      onboardingError: device.onboardingError || null,
      onboardingErrorCode: device.onboardingErrorCode || null,
      updatedAt: device.onboardingUpdatedAt || null,
    };
  }

  /* Phone (session owner): add/replace this TV's playlist.
     input: {mode:'tv-fetch'|'encrypted-import',
             encryptedCredentials:{algorithm, wrappedKey|ephemeralPublicKeyJwk, iv, ciphertext}}
     mode defaults to 'encrypted-import'. Any plaintext catalogue field
     (channels, providerHash, catalogueId, name, ...) is rejected. */
  addPlaylist(deviceId, userId, input = {}) {
    const device = this._ownedDevice(deviceId, userId);
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw badRequest('playlist must be a JSON object');
    }
    assertNoCredentials(input);
    assertNoCardData(input);
    for (const key of Object.keys(input)) {
      if (key !== 'mode' && key !== 'encryptedCredentials') {
        throw badRequest(
          `Playlist field not accepted (ciphertext only, no catalogue metadata): ${key}`);
      }
    }
    if (!input.encryptedCredentials) {
      throw badRequest(
        'encryptedCredentials required: the playlist is encrypted to the TV, never sent plaintext');
    }
    const mode = input.mode == null ? 'encrypted-import' : String(input.mode);
    if (!PURPOSES.includes(mode)) {
      throw badRequest(`mode must be one of: ${PURPOSES.join(', ')}`);
    }
    const relay = this.relay.upload(deviceId, userId, {
      ...input.encryptedCredentials, purpose: mode,
    });
    device.onboardingStatus = 'loading_playlist';
    device.onboardingError = null;
    device.onboardingErrorCode = null;
    device.onboardingUpdatedAt = new Date(this.now()).toISOString();
    this.devices.saveDevice(device);
    return {
      mode,
      relayId: relay.relayId,
      relayExpiresAt: relay.expiresAt,
      onboardingStatus: device.onboardingStatus,
    };
  }

  // TV (device token): playlist load failed. Surface a short, sanitized
  // message to the phone and return to paired_waiting_playlist so the user
  // can retry instead of staring at a spinner. The TV must never include
  // the playlist URL or credentials in the message.
  reportError(deviceId, message, code) {
    const device = this._device(deviceId);
    /* Success beats stale error: a late/duplicate error report after
       the TV already confirmed ready must not flip it back to failed.
       A genuine re-add sets loading_playlist first, so it still works. */
    if (device.onboardingStatus === 'ready') return this.status(deviceId);
    /* Never relay a raw native receiver error (0.6.88): older TVs
       reported "Illegal invocation" verbatim and it stuck on the
       Pair screen as "Playlist failed: Illegal invocation" while
       channels were loaded. Map it to a coded, actionable verdict. */
    const rawMessage = String(message || 'TV could not load the playlist.');
    const illegal = /illegal invocation/i.test(rawMessage);
    device.onboardingError = (illegal
      ? 'TV browser blocked the request (source_unreachable). Update the TV app, then try again.'
      : rawMessage)
      .replace(/https?:\/\/\S+/gi, '[url]').slice(0, 300);
    device.onboardingErrorCode = isSafeDiagnosticCode(code) ? code
      : (illegal ? 'source_unreachable' : null);
    device.onboardingStatus = device.ownerUserId ? 'paired_waiting_playlist' : 'waiting_pair';
    device.onboardingUpdatedAt = new Date(this.now()).toISOString();
    this.devices.saveDevice(device);
    return this.status(deviceId);
  }

  // TV confirms the encrypted playlist was decrypted + loaded locally.
  markReady(deviceId) {
    const device = this._device(deviceId);
    device.onboardingStatus = 'ready';
    device.onboardingError = null;
    device.onboardingErrorCode = null;
    device.onboardingUpdatedAt = new Date(this.now()).toISOString();
    device.lastSeenAt = device.onboardingUpdatedAt;
    this.devices.saveDevice(device);
    return this.status(deviceId);
  }
}

module.exports = { OnboardingService, STATUSES };
