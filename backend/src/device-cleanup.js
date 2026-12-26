'use strict';
// Single responsibility: strip legacy catalogue metadata from a stored
// device record (zero backend catalogue metadata). Used on Postgres load
// (migration: cleaned device is persisted back) and defensively whenever
// a device is read for output, so pre-migration in-memory records cannot
// leak catalogueId/favourites/nowPlaying/command channel metadata.

const PLAINTEXT_COMMAND_TYPES = [
  'pause', 'resume', 'stop', 'channel_up', 'channel_down', 'request_snapshot',
  'request_sync_bundle',
];
const DEVICE_STATUSES = ['idle', 'playing', 'paused', 'stopped', 'error'];
const ONBOARDING_STATUSES = [
  'waiting_pair', 'paired_waiting_playlist', 'loading_playlist', 'ready',
];

function cleanCommand(command) {
  if (!command || typeof command !== 'object') return null;
  const base = {
    id: String(command.id || ''),
    createdAt: command.createdAt || null,
    deliveredAt: command.deliveredAt || null,
    ackedAt: command.ackedAt || null,
  };
  if (!base.id) return null;
  const enc = command.encryptedCommand;
  if (enc && typeof enc === 'object' && enc.algorithm && enc.iv && enc.ciphertext
      && (enc.wrappedKey || enc.ephemeralPublicKeyJwk)) {
    const encryptedCommand = { algorithm: enc.algorithm };
    if (enc.wrappedKey) encryptedCommand.wrappedKey = enc.wrappedKey;
    if (enc.ephemeralPublicKeyJwk) encryptedCommand.ephemeralPublicKeyJwk = enc.ephemeralPublicKeyJwk;
    encryptedCommand.iv = enc.iv;
    encryptedCommand.ciphertext = enc.ciphertext;
    return { id: base.id, encryptedCommand, createdAt: base.createdAt,
      deliveredAt: base.deliveredAt, ackedAt: base.ackedAt };
  }
  // Plaintext commands survive only for metadata-free transport controls.
  if (PLAINTEXT_COMMAND_TYPES.includes(command.type)
      && !('channel' in command) && !('title' in command)
      && !('favourite' in command) && !('favourites' in command)) {
    return { id: base.id, type: command.type, createdAt: base.createdAt,
      deliveredAt: base.deliveredAt, ackedAt: base.ackedAt };
  }
  return null; // legacy play/favourite/channel commands are dropped
}

// Mutates `device` in place; returns true when anything changed.
function cleanDevice(device) {
  if (!device || typeof device !== 'object') return false;
  const before = JSON.stringify(device);
  delete device.catalogueId;
  delete device.favourites;
  const state = device.state && typeof device.state === 'object' ? device.state : {};
  device.state = {
    status: DEVICE_STATUSES.includes(state.status) ? state.status : 'idle',
    updatedAt: state.updatedAt || null,
  };
  device.commands = (Array.isArray(device.commands) ? device.commands : [])
    .map(cleanCommand).filter(Boolean);
  if (!Array.isArray(device.controllerTokenHashes)) device.controllerTokenHashes = [];
  if (device.onboardingStatus === 'loading_catalogue') {
    device.onboardingStatus = 'loading_playlist';
  } else if (!ONBOARDING_STATUSES.includes(device.onboardingStatus)) {
    device.onboardingStatus = device.ownerUserId ? 'paired_waiting_playlist' : 'waiting_pair';
  }
  device.shareTrending = device.shareTrending === true; // opt-in, default off
  return JSON.stringify(device) !== before;
}

module.exports = { cleanDevice, cleanCommand, PLAINTEXT_COMMAND_TYPES, DEVICE_STATUSES, ONBOARDING_STATUSES };
