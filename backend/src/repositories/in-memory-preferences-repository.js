'use strict';
/* Storage interface: get(deviceId), save(deviceId, prefs), delete(deviceId).
   Preferences are display customization only (countries/groups/order/
   favourites) — never credentials. */
class InMemoryPreferencesRepository {
  constructor() { this.byDevice = new Map(); }
  get(deviceId) { return this.byDevice.get(deviceId) || null; }
  save(deviceId, prefs) { this.byDevice.set(deviceId, prefs); return prefs; }
  delete(deviceId) { this.byDevice.delete(deviceId); }
}
module.exports = { InMemoryPreferencesRepository };
