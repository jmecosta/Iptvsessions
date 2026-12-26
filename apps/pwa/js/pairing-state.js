"use strict";
/* Kanalisto phone pairing state — pure decisions, no DOM/network.
   Single responsibility: is the saved TV still live, which connected
   TV is active, and which setup step is the user on?
   A saved deviceId can go stale (re-pair, another account, revoked
   TV), so the phone must detect that and fall back to another
   connected TV or pairing instead of sending work to a dead id. */
(function (global) {
  /* err: Error with .status from apiCall. sessionValid: a fresh sign-in
     just succeeded, so a 401 from a device endpoint means the device
     record is gone, not that the session expired. */
  function isStaleDeviceError(err, sessionValid) {
    if (!err) return false;
    if (err.status === 404) return true;
    if (err.status === 401 && sessionValid) return true;
    return /device not found|unknown device/i.test(err.message || "");
  }

  function deviceScore(device) {
    if (!device) return -1;
    return (device.onboardingStatus === "ready" ? 4 : 0) +
      (device.onboardingStatus === "loading_playlist" ? 2 : 0) +
      ((device.publicKeyJwk || device.hasPublicKey) ? 1 : 0) +
      (device.status && device.status !== "stopped" ? 1 : 0);
  }

  function compareDevices(a, b) {
    return deviceScore(b) - deviceScore(a) ||
      String(b.lastSeenAt || "").localeCompare(String(a.lastSeenAt || "")) ||
      String(b.createdAt || "").localeCompare(String(a.createdAt || "")) ||
      String(a.deviceName || "").localeCompare(String(b.deviceName || ""));
  }

  /* Best fallback when there is no valid user selection yet. */
  function bestDevice(devices) {
    return (devices || []).filter(Boolean).slice().sort(compareDevices)[0] || null;
  }

  /* Multi-TV rule: a valid TV the user selected stays active even if
     another TV looks "better" (newer/ready). Only a missing/stale
     selection falls back to the best connected TV. */
  function chooseActiveDevice(devices, activeDeviceId) {
    var list = (devices || []).filter(Boolean);
    var current = list.find(function (d) {
      return activeDeviceId && d.deviceId === activeDeviceId;
    });
    return current || bestDevice(list);
  }

  /* Active first so the current target is obvious, then ready/recent. */
  function sortDevices(devices, activeDeviceId) {
    return (devices || []).filter(Boolean).slice().sort(function (a, b) {
      var aActive = a.deviceId === activeDeviceId ? 1 : 0;
      var bActive = b.deviceId === activeDeviceId ? 1 : 0;
      return bActive - aActive || compareDevices(a, b);
    });
  }

  function deviceStatusLabel(device) {
    if (!device) return "Unknown";
    if (device.status === "playing") return "Playing";
    if (device.status === "paused") return "Paused";
    if (device.status === "error") return "Error";
    if (device.onboardingStatus === "ready") return "Ready";
    if (device.onboardingStatus === "loading_playlist" ||
        device.onboardingStatus === "loading_catalogue") return "Syncing sources";
    if (device.onboardingStatus === "paired_waiting_playlist") return "Needs sources";
    if (device.onboardingStatus === "waiting_pair") return "Waiting to pair";
    return device.status || "Connected";
  }

  function platformLabel(platform) {
    var value = String(platform || "").trim();
    var known = {
      webos: "LG webOS",
      tizen: "Samsung Tizen",
      androidtv: "Android TV",
      "android-tv": "Android TV",
      appletv: "Apple TV",
      "apple-tv": "Apple TV",
      firetv: "Fire TV",
      "fire-tv": "Fire TV",
      tv: "TV"
    };
    return known[value.toLowerCase()] || value || "TV";
  }

  function setupSteps(state) {
    var signedIn = !!state.session;
    var paired = !!state.paired;
    var ready = !!state.playlistReady;
    return [
      { id: "pair", label: "1 · Pair TV", state: paired ? "done" : "current" },
      { id: "playlist", label: "2 · Add playlist",
        state: ready ? "done" : paired ? "current" : "todo" },
      { id: "watch", label: "3 · Watch",
        state: ready ? "current" : "todo" }
    ];
  }

  function nextActionText(state) {
    if (!state.session) return "Sign in below, then enter the code from your TV (or scan its QR).";
    if (!state.paired) return "Enter the 6-character code on your TV, or scan the QR on the TV screen.";
    if (!state.playlistReady) return "TV paired. Now add / sync your playlist below.";
    return "All set — tap a channel below to play it on your TV.";
  }

  var api = {
    isStaleDeviceError: isStaleDeviceError,
    bestDevice: bestDevice,
    chooseActiveDevice: chooseActiveDevice,
    sortDevices: sortDevices,
    deviceStatusLabel: deviceStatusLabel,
    platformLabel: platformLabel,
    setupSteps: setupSteps,
    nextActionText: nextActionText
  };
  global.KanalistoPairing = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
