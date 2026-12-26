'use strict';
// Single responsibility: phone->TV remote command queue + device state.
// Zero catalogue metadata: play/favourite commands travel only as
// {encryptedCommand:{algorithm,wrappedKey|ephemeralPublicKeyJwk,iv,
// ciphertext}} encrypted to the TV key. Plaintext types are allowed only
// for metadata-free transport controls (pause/resume/stop/channel_up/
// channel_down/request_snapshot). Device state is status only —
// nowPlaying/favourites are rejected. Transport is long-poll.
const crypto = require('node:crypto');
const { assertNoCredentials, assertNoCardData, badRequest } = require('../validation');
const { validateEncryptedPayload } = require('../encrypted-payload');
const { cleanDevice, PLAINTEXT_COMMAND_TYPES, DEVICE_STATUSES } = require('../device-cleanup');

const MAX_QUEUED_COMMANDS = 50;
const COMMAND_TTL_MS = 15 * 60 * 1000; // ephemeral relay: unacked commands are discarded

class RemoteService {
  constructor({ deviceRepository, now = () => Date.now() }) {
    if (!deviceRepository) throw new Error('RemoteService requires a deviceRepository');
    this.devices = deviceRepository;
    this.now = now;
    this.waiters = new Map(); // deviceId -> Set<resolve> for long-poll
  }

  _device(deviceId) {
    const device = this.devices.getDevice(deviceId);
    if (!device) throw Object.assign(new Error('Device not found'), { status: 404 });
    cleanDevice(device); // strip any legacy metadata before use/output
    return device;
  }
  _iso() { return new Date(this.now()).toISOString(); }

  enqueueCommand(deviceId, input = {}) {
    const device = this._device(deviceId);
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw badRequest('command must be a JSON object');
    }
    assertNoCredentials(input);
    assertNoCardData(input);
    for (const key of Object.keys(input)) {
      if (key !== 'type' && key !== 'encryptedCommand') {
        throw badRequest(`Command field not accepted (ciphertext only): ${key}`);
      }
    }
    let command;
    if (input.encryptedCommand != null) {
      if (input.type != null) {
        throw badRequest('Send either encryptedCommand or a plaintext transport type, not both');
      }
      command = {
        id: crypto.randomUUID(),
        encryptedCommand: validateEncryptedPayload(input.encryptedCommand, {
          label: 'encryptedCommand',
        }),
        createdAt: this._iso(),
        deliveredAt: null,
        ackedAt: null,
      };
    } else {
      const type = String(input.type || '');
      if (!PLAINTEXT_COMMAND_TYPES.includes(type)) {
        throw badRequest(
          `Plaintext command type not allowed: ${type || '(missing)'}. `
          + `Allowed: ${PLAINTEXT_COMMAND_TYPES.join(', ')}; `
          + 'play/favourite must use encryptedCommand');
      }
      command = {
        id: crypto.randomUUID(), type,
        createdAt: this._iso(), deliveredAt: null, ackedAt: null,
      };
    }
    this._pruneExpired(device);
    device.commands.push(command);
    while (device.commands.length > MAX_QUEUED_COMMANDS) device.commands.shift();
    this.devices.saveDevice(device);
    const waiters = this.waiters.get(deviceId);
    if (waiters) { for (const resolve of waiters) resolve(); waiters.clear(); }
    return command;
  }

  _pruneExpired(device) {
    const cutoff = this.now() - COMMAND_TTL_MS;
    device.commands = device.commands.filter((c) => {
      const at = Date.parse(c.createdAt || '');
      return Number.isFinite(at) && at >= cutoff && !c.ackedAt;
    });
  }

  // TV poll: commands exactly as stored (ciphertext stays ciphertext).
  pendingCommands(deviceId) {
    const device = this._device(deviceId);
    this._pruneExpired(device);
    device.lastSeenAt = this._iso();
    const pending = device.commands.filter((c) => !c.ackedAt);
    for (const c of pending) if (!c.deliveredAt) c.deliveredAt = this._iso();
    this.devices.saveDevice(device);
    return pending;
  }

  waitForCommands(deviceId, waitMs) {
    if (this.pendingCommands(deviceId).length || waitMs <= 0) return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => { clearTimeout(timer); resolve(); };
      const timer = setTimeout(done, waitMs);
      if (!this.waiters.has(deviceId)) this.waiters.set(deviceId, new Set());
      this.waiters.get(deviceId).add(done);
    });
  }

  ackCommand(deviceId, commandId) {
    const device = this.devices.getDevice(deviceId);
    if (device) cleanDevice(device);
    const at = device ? device.commands.findIndex((c) => c.id === commandId) : -1;
    if (at < 0) return false;
    device.commands.splice(at, 1); // ack = discard, ciphertext not retained
    this.devices.saveDevice(device);
    return true;
  }

  // Status only. nowPlaying/favourites (and any other field) rejected.
  reportState(deviceId, input = {}) {
    const device = this._device(deviceId);
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw badRequest('state must be a JSON object {status}');
    }
    assertNoCredentials(input);
    assertNoCardData(input);
    for (const key of Object.keys(input)) {
      if (key !== 'status') {
        throw badRequest(`State field not accepted (status only): ${key}`);
      }
    }
    if (input.status != null && !DEVICE_STATUSES.includes(input.status)) {
      throw badRequest(`status must be one of: ${DEVICE_STATUSES.join(', ')}`);
    }
    device.state = {
      status: input.status || device.state.status,
      updatedAt: this._iso(),
    };
    device.lastSeenAt = device.state.updatedAt;
    this.devices.saveDevice(device);
    return this.publicState(deviceId);
  }

  publicState(deviceId) {
    const device = this.devices.getDevice(deviceId);
    if (!device) return null;
    cleanDevice(device);
    return {
      deviceId: device.id, deviceName: device.name, platform: device.platform,
      pairedControllers: device.controllerTokenHashes.length,
      lastSeenAt: device.lastSeenAt,
      status: device.state.status,
      updatedAt: device.state.updatedAt,
    };
  }
}

module.exports = { RemoteService, COMMAND_TYPES: PLAINTEXT_COMMAND_TYPES, PLAINTEXT_COMMAND_TYPES, COMMAND_TTL_MS };
