"use strict";
/* Kanalisto phone pairing state — pure decisions, no DOM/network.
   Single responsibility: is the saved TV still live, and which setup
   step is the user on? (1 Pair, 2 Add playlist, 3 Watch.)
   The backend is in-memory on the free tier: a restart wipes accounts
   and devices, so a saved deviceId can go stale at any time. The phone
   must detect that and fall back to pairing instead of hiding the form. */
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
    setupSteps: setupSteps,
    nextActionText: nextActionText
  };
  global.KanalistoPairing = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
