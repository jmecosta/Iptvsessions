'use strict';
// Single responsibility: phone-first onboarding orchestration.
// TV shows a pairing code (PairingService); the signed-in phone adds the
// playlist here: catalogue metadata is stored private to the account and
// assigned to the device, credentials travel only as ciphertext through
// CredentialRelayService. The TV polls status, decrypts locally, loads the
// assigned catalogue, and reports ready. No typing on the TV, ever.
//
// TV does the heavy lifting (Jorge, 2026-12-25): the phone encrypts the
// playlist URL to the TV key (mode 'tv-fetch', ciphertext relay only —
// backend never sees the URL); the TV's packaged Node JS service
// downloads natively (no CORS), parses/indexes locally, stores
// credentials TV-only, and syncs metadata/templates/providerHash via
// submitDeviceCatalogue(). Backend transient fetch (addPlaylistFromUrl)
// remains only as a fallback for TVs without a native service (Tizen);
// upload/paste is the zero-see option.
//
// Device onboardingStatus lifecycle:
//   waiting_pair -> paired_waiting_playlist -> loading_catalogue -> ready
// (loading_catalogue = playlist uploaded, TV has not confirmed ready yet;
//  re-adding a playlist from the phone returns the device to that state.)

const { parseM3U, toPathTemplate, providerHash } = require('../parser');
const { SafePlaylistFetcher, isSafeDiagnosticCode } = require('./safe-playlist-fetcher');
const { TvCredentialEncryptor } = require('./tv-credential-encryptor');
const { InMemoryRateLimiter } = require('../rate-limiter');

const STATUSES = ['waiting_pair', 'paired_waiting_playlist', 'loading_catalogue', 'ready'];
const MAX_CHANNELS = 60000;

// Extract {providerBase, username, password} from candidate URLs in
// memory only. Stream URLs win for providerBase; credentials may live in
// the playlist URL query/userinfo/path or in the stream URLs.
function extractCredentials(urls) {
  let providerBase = '';
  let username = '';
  let password = '';
  for (const raw of urls) {
    if (!raw) continue;
    let u;
    try { u = new URL(String(raw)); } catch { continue; }
    if (!providerBase) providerBase = u.origin;
    username = username || u.searchParams.get('username') || u.searchParams.get('user') || '';
    password = password || u.searchParams.get('password') || u.searchParams.get('pass') || '';
    if (u.username) username = username || decodeURIComponent(u.username);
    if (u.password) password = password || decodeURIComponent(u.password);
    const m = /\/(?:live|movie|series)\/([^/]+)\/([^/]+)\//i.exec(u.pathname);
    if (m && m[1] !== '{username}') {
      username = username || decodeURIComponent(m[1]);
      password = password || decodeURIComponent(m[2]);
    }
  }
  return { providerBase, username, password };
}

class OnboardingService {
  constructor({
    deviceRepository, catalogueService, credentialRelayService, now = () => Date.now(),
    playlistFetcher, credentialEncryptor, fetchRateLimiter,
  }) {
    if (!deviceRepository) throw new Error('OnboardingService requires a deviceRepository');
    if (!catalogueService) throw new Error('OnboardingService requires a catalogueService');
    if (!credentialRelayService) throw new Error('OnboardingService requires a credentialRelayService');
    this.devices = deviceRepository;
    this.catalogues = catalogueService;
    this.relay = credentialRelayService;
    this.now = now;
    this.playlistFetcher = playlistFetcher || new SafePlaylistFetcher({ now });
    this.credentialEncryptor = credentialEncryptor || new TvCredentialEncryptor();
    this.fetchRateLimiter = fetchRateLimiter || new InMemoryRateLimiter({
      maxAttempts: 10, windowMs: 60 * 60 * 1000, now,
    });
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
      channelCount: device.catalogueId && this.catalogues.get(device.catalogueId)
        ? this.catalogues.get(device.catalogueId).summary().channelCount : null,
      hasPublicKey: !!device.publicKeyJwk,
      credentialRelayPending: this.relay.hasPending(deviceId),
      credentialRelayPurpose: this.relay.pendingPurpose(deviceId),
      onboardingError: device.onboardingError || null,
      onboardingErrorCode: device.onboardingErrorCode || null,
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
      device.onboardingErrorCode = null;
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
    device.onboardingErrorCode = null;
    device.onboardingUpdatedAt = new Date(this.now()).toISOString();
    this.devices.saveDevice(device);
    return {
      catalogue: catalogue.summary(),
      relayId: relay.relayId,
      relayExpiresAt: relay.expiresAt,
      onboardingStatus: device.onboardingStatus,
    };
  }

  // Phone (session owner): browser-only add by playlist URL. The backend
  // fetches the playlist transiently (SSRF-hardened), strips it to
  // metadata/templates, encrypts credentials to the TV, and discards all
  // plaintext. Errors are generic: the URL/host/credentials never appear
  // in messages, storage, or logs.
  async addPlaylistFromUrl(deviceId, userId, input = {}, { sourceKey = '' } = {}) {
    const device = this._ownedDevice(deviceId, userId);
    if (!device.publicKeyJwk) {
      throw Object.assign(
        new Error('TV has no encryption key registered; update/re-pair the TV app first'),
        { status: 409 });
    }
    const limitKey = `playlist-fetch:${userId}:${sourceKey}`;
    if (this.fetchRateLimiter.isLimited(limitKey)) {
      throw Object.assign(
        new Error('Too many playlist downloads. Wait a while, or upload/paste the .m3u file instead.'),
        { status: 429 });
    }
    this.fetchRateLimiter.record(limitKey);
    let fetched = null;
    let credentials = null;
    try {
      fetched = await this.playlistFetcher.fetch(input.playlistUrl);
      const parsed = parseM3U(fetched.text).slice(0, MAX_CHANNELS);
      if (!parsed.length) {
        throw Object.assign(
          new Error('No channels found in that playlist. Check the link, or upload/paste the .m3u file instead.'),
          { status: 422, code: 'bad_content' });
      }
      credentials = extractCredentials([
        parsed.find((c) => c.streamUrl)?.streamUrl,
        input.playlistUrl,
        fetched.finalUrl?.toString(),
        ...parsed.slice(0, 20).map((c) => c.streamUrl),
      ]);
      if (!credentials.providerBase) {
        throw Object.assign(
          new Error('Could not find a provider address in that playlist. Upload/paste the .m3u file instead.'),
          { status: 422, code: 'bad_content' });
      }
      const channels = parsed.map((c) => ({
        name: c.name,
        group: c.group || 'Other',
        tvgId: c.tvgId || '',
        streamUrlTemplate: toPathTemplate(c.streamUrl || ''),
        logoPathTemplate: c.logo ? toPathTemplate(c.logo) : '',
      })).filter((c) => c.streamUrlTemplate.startsWith('/'));
      if (!channels.length) {
        throw Object.assign(
          new Error('No usable channel URLs in that playlist. Upload/paste the .m3u file instead.'),
          { status: 422, code: 'bad_content' });
      }
      const encryptedCredentials = this.credentialEncryptor.encrypt(device.publicKeyJwk, credentials);
      const catalogue = this.catalogues.addFromMetadata(
        input.name || 'My playlist', channels, providerHash(credentials.providerBase), userId);
      let relay;
      try {
        relay = this.relay.upload(deviceId, userId, {
          ...encryptedCredentials, catalogueId: catalogue.id,
        });
      } catch (err) {
        this.catalogues.deleteById(catalogue.id);
        throw err;
      }
      device.catalogueId = catalogue.id;
      device.onboardingStatus = 'loading_catalogue';
      device.onboardingError = null;
      device.onboardingErrorCode = null;
      device.onboardingUpdatedAt = new Date(this.now()).toISOString();
      this.devices.saveDevice(device);
      return {
        mode: 'backend-fetch',
        catalogue: catalogue.summary(),
        relayId: relay.relayId,
        relayExpiresAt: relay.expiresAt,
        onboardingStatus: device.onboardingStatus,
      };
    } catch (err) {
      // Fetcher/validation errors are already generic; anything unexpected
      // is replaced so no URL/host/credential can leak via an error path.
      if (err && err.status) throw err;
      throw Object.assign(
        new Error('Could not download the playlist from that link. Check the link, or upload/paste the .m3u file instead.'),
        { status: 502, code: 'network' });
    } finally {
      fetched = null;
      credentials = null;
    }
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
    device.onboardingErrorCode = null;
    device.onboardingUpdatedAt = new Date(this.now()).toISOString();
    this.devices.saveDevice(device);
    return { catalogue: catalogue.summary(), onboardingStatus: device.onboardingStatus };
  }

  // TV (device token): tv-fetch/parse failed. Surface a short, sanitized
  // message to the phone and return to paired_waiting_playlist so the user
  // can retry (upload/paste) instead of staring at a spinner. The TV must
  // never include the playlist URL or credentials in the message.
  reportError(deviceId, message, code) {
    const device = this._device(deviceId);
    device.onboardingError = String(message || 'TV could not load the playlist.')
      .replace(/https?:\/\/\S+/gi, '[url]').slice(0, 300);
    // Exact safe diagnostic code from the TV (dns/tls/timeout/
    // http_status_N/bad_content/...); whitelist shape only.
    device.onboardingErrorCode = isSafeDiagnosticCode(code) ? code : null;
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
      countries: catalogue.listCountries(),
      offset: page.offset,
      limit: page.limit,
      total: page.total,
      nextOffset: page.nextOffset,
      hasMore: page.hasMore,
      channels: page.channels,
    };
  }

  // Phone (session owner): catalogue summary for customization UI —
  // group + country counts with flags, no channel dump needed.
  catalogueSummary(deviceId, userId) {
    const device = this._ownedDevice(deviceId, userId);
    const catalogue = device.catalogueId ? this.catalogues.get(device.catalogueId) : null;
    if (!catalogue) return null;
    return { catalogue: catalogue.summary(), groups: catalogue.listGroups(),
      countries: catalogue.listCountries(), topics: catalogue.listTopics() };
  }

  // Phone (session owner): search assigned catalogue (favourites picker).
  catalogueSearch(deviceId, userId, { q = '', group = '', country = '', kind = '', topic = '', limit = 50, offset = 0 } = {}) {
    const device = this._ownedDevice(deviceId, userId);
    const catalogue = device.catalogueId ? this.catalogues.get(device.catalogueId) : null;
    if (!catalogue) return null;
    return { ...catalogue.searchPage({ q, group, country, kind, topic, limit, offset }),
      catalogue: catalogue.summary() };
  }

  // TV confirms credentials decrypted + catalogue loaded locally.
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
