/* Kanalisto in-player channel list (0.6.37): pure window/index/order logic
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
  /* Stable overlay order (0.6.37): the in-player list follows
     catalogue (provider) order, never recent-first — recent-first is
     only for the Home/Live main pages. Items missing from the
     reference keep their relative order after the known ones, so
     changing channel never moves a row to the top. */
  function stableOrder(list, reference) {
    if (!list || list.length < 2) return (list || []).slice();
    /* Keyed by displayKey/name, not Map: older webOS Chromium. */
    function keyOf(c) {
      return c && (c.displayKey ||
        String(c.displayName || c.name || '').toLowerCase());
    }
    var byKey = {};
    (reference || []).forEach(function (c, i) {
      var k = keyOf(c);
      if (k && byKey[k] == null) byKey[k] = i;
    });
    return list.map(function (c, i) {
      var k = keyOf(c);
      return { c: c, i: i,
        r: k && byKey[k] != null ? byKey[k] : Infinity };
    }).sort(function (a, b) {
      return (a.r - b.r) || (a.i - b.i);
    }).map(function (x) { return x.c; });
  }
  var api = { PAGE: PAGE, clampIndex: clampIndex, moveIndex: moveIndex,
    windowFor: windowFor, indexOfCurrent: indexOfCurrent,
    stableOrder: stableOrder };
  global.KanalistoChannelList = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
