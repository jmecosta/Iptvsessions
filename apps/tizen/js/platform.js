'use strict';
/* Kanalisto Samsung Tizen platform adapter.
 *
 * Single responsibility: everything Tizen-specific that is not playback
 * (device identity, remote-control key registration, app exit). Playback
 * lives in avplay.js; UI/app logic must depend on this small interface,
 * never on the global `tizen` object directly (AGENTS.md: dependency
 * inversion — the environment is injected via createPlatform(env)).
 *
 * UMD: sets window.KanalistoPlatform in the TV app and module.exports
 * under Node for tests. The exported object is the default instance
 * (bound to the real global) with createPlatform attached for injection.
 */
(function (global) {
  /* Remote keys the app handles beyond the always-delivered basics
     (arrows, Enter, Return). Names are Tizen tvinputdevice key names;
     a model that lacks one must not break registration of the rest. */
  var KEYS = [
    'MediaPlay', 'MediaPause', 'MediaPlayPause',
    'MediaFastForward', 'MediaRewind', 'MediaStop',
    'MediaTrackPrevious', 'MediaTrackNext',
    'ChannelUp', 'ChannelDown',
    'Info',
    'ColorF0Red', 'ColorF1Green', 'ColorF2Yellow', 'ColorF3Blue'
  ];

  /* env: the global-like object to read `tizen` / `window` from.
     Accepts { tizen, window }, a window itself, or nothing (real global). */
  function createPlatform(env) {
    var root = env || global;
    var tizen = root.tizen ||
      ((root.tvinputdevice || root.application) ? root : null);
    var win = root.window || root;

    function registerKeys() {
      var device = tizen && tizen.tvinputdevice;
      if (!device) return [];
      if (typeof device.registerKeyBatch === 'function') {
        try {
          device.registerKeyBatch(KEYS.slice());
          return KEYS.slice();
        } catch (e) { /* fall through to per-key registration */ }
      }
      if (typeof device.registerKey !== 'function') return [];
      var registered = [];
      KEYS.forEach(function (key) {
        try {
          device.registerKey(key);
          registered.push(key);
        } catch (e) { /* key unsupported on this model: skip it */ }
      });
      return registered;
    }

    /* Returns true when an exit path was invoked. */
    function exitApp() {
      try {
        if (tizen && tizen.application &&
            typeof tizen.application.getCurrentApplication === 'function') {
          tizen.application.getCurrentApplication().exit();
          return true;
        }
      } catch (e) { /* fall back to window.close below */ }
      try {
        if (win && typeof win.close === 'function') {
          win.close();
          return true;
        }
      } catch (e) { /* nothing else we can do */ }
      return false;
    }

    return {
      deviceName: 'Samsung TV',
      platform: 'tizen',
      /* AVPlay takes the stream URL as-is: no <source type> negotiation,
         unlike the HTML5 <video> path. Callers pass plain URLs. */
      plainSourceTypes: true,
      isTizen: !!tizen,
      registerKeys: registerKeys,
      exitApp: exitApp
    };
  }

  var api = createPlatform(global);
  api.createPlatform = createPlatform;
  api.KEYS = KEYS.slice();
  /* Media/channel keys must be registered before the remote sends them. */
  if (api.isTizen) api.registerKeys();

  global.KanalistoPlatform = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
