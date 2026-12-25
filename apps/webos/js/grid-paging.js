/* Kanalisto flat-grid paging (single responsibility, pure).
 *
 * The grid renders one page of cards at a time for TV performance, but
 * "All" must mean all: every filtered channel is reachable by paging
 * further (D-pad down/right at the rendered edge, Load more, scroll).
 * This module owns only the paging arithmetic; app.js owns DOM/focus.
 */
(function (global) {
  'use strict';
  var PAGE = 60;
  var COLUMNS = 6;

  function windowOf(total, limit) {
    total = Math.max(0, total | 0);
    var rendered = Math.min(total, Math.max(PAGE, limit | 0));
    return { total: total, rendered: rendered, hasMore: rendered < total };
  }
  function nextLimit(limit, total) {
    var w = windowOf(total, limit);
    return w.hasMore ? Math.min(w.total, w.rendered + PAGE) : w.rendered;
  }
  /* D-pad at the rendered edge expands instead of dead-ending:
     down from the last rendered row, right from the last card. */
  function shouldExpand(dir, index, rendered, total) {
    if (rendered >= total || index < 0 || index >= rendered) return false;
    if (dir === 'right') return index === rendered - 1;
    if (dir === 'down') return index >= rendered - COLUMNS;
    return false;
  }
  function targetIndex(dir, index, total) {
    var target = index + (dir === 'down' ? COLUMNS : 1);
    return Math.min(target, Math.max(0, total - 1));
  }

  var api = { PAGE: PAGE, COLUMNS: COLUMNS, window: windowOf,
    nextLimit: nextLimit, shouldExpand: shouldExpand,
    targetIndex: targetIndex };
  global.KanalistoGridPaging = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
