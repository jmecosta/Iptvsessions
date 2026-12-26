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
  /* VOD profile (0.6.47): portrait posters are the expensive cards
     (big decoded images, 440px rows). Buffer one ~25-title page
     (24 = 4 rows of 6) and slide that across the catalogue: at most
     48 poster cards in the DOM instead of 120, artwork for the
     next/prev page prefetched off-DOM. Live keeps 60/120. */
  var PAGE_VOD = 24;
  var WINDOW_VOD = 48;
  function profile(vod) {
    return vod ? { page: PAGE_VOD, window: WINDOW_VOD,
        spacerRows: WINDOW_VOD / COLUMNS }
      : { page: PAGE, window: WINDOW, spacerRows: SPACER_ROWS };
  }
  function prof(p) {
    if (!p) return profile(false);
    if (typeof p === 'boolean') return profile(p);
    return p;
  }
  /* Spacers are capped at one window of rows (0.6.45). Honest
     spacers for 18,219 movies made a ~1.3Mpx blank runway: wheel
     scroll never reached the scrollHeight trigger and Load more
     sat below it, so only the first 120 titles were reachable. */
  var SPACER_ROWS = WINDOW / COLUMNS;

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

  function virtualWindow(total, start, p) {
    var pr = prof(p);
    total = Math.max(0, total | 0);
    var maxStart = Math.max(0, total - pr.page);
    start = Math.max(0, Math.min(start | 0, maxStart));
    var end = Math.min(total, start + pr.window);
    return { total: total, start: start, rendered: end, end: end,
      hasMore: end < total, hasPrev: start > 0 };
  }
  function shiftStart(start, total, dir, p) {
    var pr = prof(p);
    var w = virtualWindow(total, start, pr);
    if (dir > 0) return w.hasMore
      ? Math.min(w.start + pr.page, Math.max(0, total - pr.page)) : w.start;
    return Math.max(0, w.start - pr.page);
  }
  function spacerRows(rows, p) {
    return Math.max(0, Math.min(rows | 0, prof(p).spacerRows));
  }
  /* Scroll compensation for a window shift: move scrollTop by the
     change in a given card's content coordinate (capped top spacer
     delta minus the rows the window slid), so the same cards stay
     under the viewport. Uncapped this was 0; once the spacer cap
     bites it is one page back per forward shift. */
  function viewportDelta(oldStart, newStart, rowHeight, p) {
    var spacer = spacerRows(Math.floor(newStart / COLUMNS), p) -
      spacerRows(Math.floor(oldStart / COLUMNS), p);
    return Math.round((spacer - (newStart - oldStart) / COLUMNS) *
      (rowHeight | 0));
  }
  function scrollDelta(oldStart, newStart, rowHeight, p) {
    return viewportDelta(oldStart, newStart, rowHeight, p);
  }
  /* Wheel-scroll paging (0.6.45): shift when the viewport nears the
     RENDERED window edge, never the document bottom — with a huge
     catalogue the bottom is a blank spacer away. Direction-gated
     so compensation scroll events cannot cascade. */
  function scrollShiftDirection(view) {
    if (!view) return 0;
    var threshold = view.threshold == null ? 1200 : view.threshold;
    if (view.direction > 0 && view.hasMore &&
        view.scrollTop + view.clientHeight >=
          view.renderedBottom - threshold) return 1;
    if (view.direction < 0 && view.hasPrev &&
        view.scrollTop <= view.renderedTop + threshold) return -1;
    return 0;
  }
  var api = { PAGE: PAGE, COLUMNS: COLUMNS, WINDOW: WINDOW,
    PAGE_VOD: PAGE_VOD, WINDOW_VOD: WINDOW_VOD, profile: profile,
    SPACER_ROWS: SPACER_ROWS, spacerRows: spacerRows,
    window: windowOf, virtualWindow: virtualWindow,
    shiftStart: shiftStart, scrollDelta: scrollDelta,
    viewportDelta: viewportDelta,
    scrollShiftDirection: scrollShiftDirection,
    nextLimit: nextLimit, shouldExpand: shouldExpand,
    targetIndex: targetIndex };
  global.KanalistoGridPaging = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
