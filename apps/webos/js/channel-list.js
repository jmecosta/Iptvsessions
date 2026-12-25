/* Kanalisto in-player channel list (0.6.35): pure window/index logic
 * for the overlay shown while a live stream loads/plays. No DOM, no
 * catalogue knowledge — app.js injects the list and renders the window,
 * so a 365-channel list never builds 365 DOM rows over the video. */
(function (global) {
  'use strict';
  var PAGE = 15;
  function clampIndex(index, total) {
    if (!total || total < 1) return -1;
    index = Math.floor(Number(index) || 0);
    return Math.max(0, Math.min(index, total - 1));
  }
  function moveIndex(index, delta, total) {
    if (!total || total < 1) return -1;
    return clampIndex(clampIndex(index, total) + (Number(delta) || 0), total);
  }
  /* Render window centred on the focused channel, clamped at both
     ends so the panel is always full when the list is long enough. */
  function windowFor(total, focus, size) {
    size = Math.max(1, Math.floor(size || PAGE));
    if (!total || total < 1) return { start: 0, end: 0, total: 0 };
    var at = clampIndex(focus, total);
    var start = Math.max(0, Math.min(at - Math.floor(size / 2),
      Math.max(0, total - size)));
    return { start: start, end: Math.min(total, start + size), total: total };
  }
  /* Current channel lookup: identity first (same object from the
     filtered grid), then combined displayKey, then folded name — a
     re-merged catalogue may hand back a fresh object for the same
     channel while the list is open. */
  function indexOfCurrent(list, current, fold) {
    if (!list || !list.length || !current) return -1;
    var i = list.indexOf(current);
    if (i >= 0) return i;
    if (current.displayKey) {
      for (i = 0; i < list.length; i++)
        if (list[i].displayKey === current.displayKey) return i;
    }
    var name = fold ? fold(current.displayName || current.name)
      : String(current.displayName || current.name || '').toLowerCase();
    for (i = 0; i < list.length; i++) {
      var other = fold ? fold(list[i].displayName || list[i].name)
        : String(list[i].displayName || list[i].name || '').toLowerCase();
      if (other === name) return i;
    }
    return -1;
  }
  var api = { PAGE: PAGE, clampIndex: clampIndex, moveIndex: moveIndex,
    windowFor: windowFor, indexOfCurrent: indexOfCurrent };
  global.KanalistoChannelList = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
