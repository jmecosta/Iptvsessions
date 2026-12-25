/* Kanalisto boot policy (single responsibility): every restore stage
   is time-boxed and the whole boot has a hard deadline, so the splash
   can never spin forever. Pure + injectable timers for tests. */
(function (global) {
  'use strict';
  var TIMEOUTS = {
    pingMs: 4000,          /* TV service ping */
    credentialsMs: 5000,   /* TV service credentials */
    servicePageMs: 12000,  /* one 5000-row service catalogue page */
    backendPageMs: 12000,  /* one 2000-row backend catalogue page */
    deadlineMs: 30000      /* whole boot: splash -> Home/Pair/error */
  };

  /* Reject with code 'boot_timeout' if promise does not settle in ms.
     Late settlement is ignored by callers via their generation token. */
  function withTimeout(promise, ms, label, timers) {
    var t = timers || { setTimeout: setTimeout, clearTimeout: clearTimeout };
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

  var api = { TIMEOUTS: TIMEOUTS, withTimeout: withTimeout, percent: percent };
  global.KanalistoBoot = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
