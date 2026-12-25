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
  /* Virtual window (0.6.24): at most WINDOW cards exist in the DOM
     however deep the user pages; the window slides by PAGE and
     spacers keep the scroll height honest. Rendering cumulative
     pages made every expand re-create hundreds of cards. */
  var WINDOW = 120;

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

  function virtualWindow(total, start) {
    total = Math.max(0, total | 0);
    var maxStart = Math.max(0, total - PAGE);
    start = Math.max(0, Math.min(start | 0, maxStart));
    var end = Math.min(total, start + WINDOW);
    return { total: total, start: start, rendered: end, end: end,
      hasMore: end < total, hasPrev: start > 0 };
  }
  function shiftStart(start, total, dir) {
    var w = virtualWindow(total, start);
    if (dir > 0) return w.hasMore
      ? Math.min(w.start + PAGE, Math.max(0, total - PAGE)) : w.start;
    return Math.max(0, w.start - PAGE);
  }
  /* Scroll compensation for a window shift (0.6.33): sliding the
     window by PAGE grows/shrinks the top spacer by PAGE/COLUMNS
     rows. Keeping the old scrollTop then points the viewport into
     the spacer — Live "All" showed 365 channels and a blank grid
     after wheel-scrolling, while a topic chip (fresh scroller)
     worked. Move scrollTop by the spacer delta so the same cards
     stay under the viewport. */
  function scrollDelta(oldStart, newStart, rowHeight) {
    var rows = (Math.floor(newStart / COLUMNS) -
      Math.floor(oldStart / COLUMNS));
    return rows * (rowHeight | 0);
  }
  var api = { PAGE: PAGE, COLUMNS: COLUMNS, WINDOW: WINDOW,
    window: windowOf, virtualWindow: virtualWindow,
    shiftStart: shiftStart, scrollDelta: scrollDelta,
    nextLimit: nextLimit, shouldExpand: shouldExpand,
    targetIndex: targetIndex };
  global.KanalistoGridPaging = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
