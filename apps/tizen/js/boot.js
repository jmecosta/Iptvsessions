/* Kanalisto boot policy (single responsibility): every restore stage
   is time-boxed and the whole boot has a hard deadline, so the splash
   can never spin forever. Pure + injectable timers for tests. */
(function (global) {
  'use strict';
  var TIMEOUTS = {
    pingMs: 4000,          /* TV service ping */
    credentialsMs: 5000,   /* TV service credentials */
    servicePageMs: 8000,  /* one 5000-row local service catalogue page */
    deadlineMs: 20000,     /* whole boot: splash -> Home/Pair/error */
    firstPageRows: 5000    /* open Home after page 1; rest behind */
  };

  /* Reject with code 'boot_timeout' if promise does not settle in ms.
     Late settlement is ignored by callers via their generation token. */
  function withTimeout(promise, ms, label, timers) {
    /* Receiver-safe timers (0.6.88): {setTimeout: setTimeout} stored
       detached and called as t.setTimeout() loses the window
       receiver — "Illegal invocation" on strict TV browsers.
       Always invoke through global, injected or not. */
    var t = {
      setTimeout: function (fn, delay) {
        return timers && timers.setTimeout
          ? timers.setTimeout.call(global, fn, delay)
          : global.setTimeout(fn, delay);
      },
      clearTimeout: function (id) {
        return timers && timers.clearTimeout
          ? timers.clearTimeout.call(global, id)
          : global.clearTimeout(id);
      }
    };
    return new Promise(function (resolve, reject) {
      var settled = false;
      var timer = t.setTimeout(function () {
        if (settled) return;
        settled = true;
        var e = new Error((label || 'Boot step') + ' timed out');
        e.code = 'boot_timeout';
        reject(e);
      }, ms);
      Promise.resolve(promise).then(function (v) {
        if (settled) return;
        settled = true; t.clearTimeout(timer); resolve(v);
      }, function (e) {
        if (settled) return;
        settled = true; t.clearTimeout(timer); reject(e);
      });
    });
  }

  /* Map done/total into a [from,to] splash progress band. */
  function percent(done, total, from, to) {
    if (!total || total <= 0) return from;
    var ratio = Math.max(0, Math.min(1, done / total));
    return Math.round(from + (to - from) * ratio);
  }

  /* Paging termination (0.6.9): a page loop ends on an empty page, a
     short page (pageCount < limit: actual total is what we hold, even
     if the source reported a larger total — e.g. 35000/40000 where the
     catalogue really ends), reaching the reported total, or a
     non-advancing offset. Never loop on empty pages forever. */
  function paging(offset, pageCount, limit, total, accumulated) {
    var hasTotal = typeof total === 'number' && total > 0;
    var reported = hasTotal ? total : accumulated;
    var done = pageCount <= 0 || pageCount < limit ||
      (hasTotal && accumulated >= reported) || accumulated <= offset;
    return {
      done: done,
      nextOffset: accumulated,
      total: done ? Math.min(reported, accumulated) : reported
    };
  }

  /* Home opens as soon as the first full page is in (or the whole
     catalogue, when it is smaller). Remaining pages merge behind
     Home; a late/stalled page can never trap the splash again. */
  function shouldOpenHome(rows, total) {
    /* Any usable partial (>250) opens Home; rest merges behind.
       Waiting for a full 5000 trapped re-paired TVs whose first
       page timed out / arrived short behind the splash. */
    if (rows > 250) return true;
    var want = total && total > 0
      ? Math.min(TIMEOUTS.firstPageRows, total) : TIMEOUTS.firstPageRows;
    return rows >= want && rows > 0;
  }

  var api = { TIMEOUTS: TIMEOUTS, withTimeout: withTimeout,
    percent: percent, paging: paging, shouldOpenHome: shouldOpenHome };
  global.KanalistoBoot = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
