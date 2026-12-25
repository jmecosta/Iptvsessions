'use strict';
/* Sequential provider access (0.6.50, single responsibility).
   Every service operation that opens a provider connection —
   stream probe, embedded-subtitle scan, subtitle extraction,
   sidecar fetch — runs one at a time through this queue. Running
   them concurrently against a max_connections=1 account made the
   provider kill the movie or the subtitle fetch (usually both:
   movie kept stopping, subtitles never arrived). The player and
   the TV-local proxy are gated app-side; this queue serialises
   everything the service itself starts. A failed job never blocks
   the queue. */
function ProviderQueue() {
  this.tail = Promise.resolve();
  this.pending = 0;
}
ProviderQueue.prototype.run = function (fn) {
  var self = this;
  this.pending++;
  var result = this.tail.then(function () { return fn(); });
  this.tail = result.then(function () { self.pending--; },
    function () { self.pending--; });
  return result;
};
module.exports = { ProviderQueue: ProviderQueue };
