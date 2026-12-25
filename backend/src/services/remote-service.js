'use strict';
// Single responsibility: phone->TV remote command queue + device state.
// Commands carry channel metadata/path templates only; the TV injects its
// locally-stored credentials. Prototype transport is long-poll; production
// should swap the waiter mechanism for WebSockets/SSE behind this interface.
const crypto = require('node:crypto');
const { assertNoCredentials, sanitizeChannel, badRequest } = require('../validation');

const COMMAND_TYPES = ['play', 'pause', 'resume', 'stop', 'channel_up', 'channel_down', 'favourite'];
const MAX_QUEUED_COMMANDS = 50;
const DEVICE_STATUSES = ['idle', 'playing', 'paused', 'stopped', 'error'];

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
    return device;
  }
  _iso() { return new Date(this.now()).toISOString(); }

  enqueueCommand(deviceId, input = {}) {
    const device = this._device(deviceId);
    assertNoCredentials(input);
    const type = String(input.type || '');
    if (!COMMAND_TYPES.includes(type)) {
      throw badRequest(`Unknown command type: ${type}. Allowed: ${COMMAND_TYPES.join(', ')}`);
    }
    const command = {
      id: crypto.randomUUID(),
      type,
      channel: (type === 'play' || type === 'favourite') ? sanitizeChannel(input.channel) : null,
      createdAt: this._iso(),
      deliveredAt: null,
      ackedAt: null,
    };
    device.commands.push(command);
    while (device.commands.length > MAX_QUEUED_COMMANDS) {
      const i = device.commands.findIndex((c) => c.ackedAt);
      device.commands.splice(i >= 0 ? i : 0, 1);
    }
    this.devices.saveDevice(device);
    const waiters = this.waiters.get(deviceId);
    if (waiters) { for (const resolve of waiters) resolve(); waiters.clear(); }
    return command;
  }

  pendingCommands(deviceId) {
    const device = this._device(deviceId);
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
    const command = device && device.commands.find((c) => c.id === commandId);
    if (!command) return false;
    command.ackedAt = this._iso();
    this.devices.saveDevice(device);
    return true;
  }

  reportState(deviceId, input = {}) {
    const device = this._device(deviceId);
    assertNoCredentials(input);
    const status = DEVICE_STATUSES.includes(input.status) ? input.status : device.state.status;
    device.state = {
      status,
      nowPlaying: input.nowPlaying
        ? sanitizeChannel(input.nowPlaying)
        : (status === 'stopped' || status === 'idle' ? null : device.state.nowPlaying),
      updatedAt: this._iso(),
    };
    if (Array.isArray(input.favourites)) {
      device.favourites = input.favourites.slice(0, 500).map((f) => String(f).slice(0, 200));
    }
    device.lastSeenAt = device.state.updatedAt;
    this.devices.saveDevice(device);
    return this.publicState(deviceId);
  }

  publicState(deviceId) {
    const device = this.devices.getDevice(deviceId);
    if (!device) return null;
    return {
      deviceId: device.id, deviceName: device.name, platform: device.platform,
      pairedControllers: device.controllerTokenHashes.length,
      lastSeenAt: device.lastSeenAt,
      favourites: device.favourites,
      ...device.state,
    };
  }
}

module.exports = { RemoteService, COMMAND_TYPES };
