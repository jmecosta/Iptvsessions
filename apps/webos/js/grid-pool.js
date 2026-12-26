/* Kanalisto recycled grid pool (0.6.54, single responsibility).
 *
 * Why Movies/Series "All" felt stuck going down: every 24-title
 * window shift rebuilt all 48 portrait cards through innerHTML —
 * parse + layout + 48 poster decodes on the keypress, on a weak TV
 * CPU. This pool creates each card element ONCE and ring-buffers
 * them: slot = globalIndex % cap, so shifting by one page (24 of a
 * 48 window) leaves the overlapping half completely untouched and
 * rebinds only the 24 slots that changed. Cards are positioned by
 * transform inside a fixed-geometry relative box (no grid layout,
 * no reflow per shift), and poster images are deferred: title +
 * initials paint on the keypress, img src lands in small batches
 * afterwards (focused row first), stale assignments cancelled.
 *
 * SOLID: pool owns DOM recycling/positioning/image scheduling only.
 * The app injects bind(el,item,gi) -> {src,cached} for content and
 * owns filtering, focus and playback. Document/scheduler injected
 * for unit tests with a fake DOM.
 */
(function (global) {
  'use strict';

  function create(options) {
    options = options || {};
    var doc = options.document ||
      (typeof document !== 'undefined' ? document : null);
    var bind = options.bind || function () { return null; };
    var schedule = options.schedule || function (fn) {
      /* Member call keeps the window receiver (0.6.88): bare
         global.requestAnimationFrame() in strict mode / detached rAF
         throws "Illegal invocation" on strict TV browsers, and
         that escaped through render into onboarding errors. */
      if (typeof global.requestAnimationFrame === 'function') {
        try { return global.requestAnimationFrame(fn); }
        catch (e) { /* fall through to timer */ }
      }
      return global.setTimeout(fn, 16);
    };
    var columns = options.columns || 6;
    var container = null;
    var slots = [];        // [{wrap,el,art,initials,img,title,meta,gi,sig}]
    var cap = 0;
    var imageQueue = [];   // [{slot,gi,src,dist}]
    var imageQueued = false;
    var stats = { created: 0, bound: 0, skipped: 0, images: 0 };

    function makeSlot() {
      var wrap = doc.createElement('div');
      wrap.className = 'poolSlot';
      var el = doc.createElement('button');
      el.className = 'poster focusable';
      var art = doc.createElement('span');
      art.className = 'posterArt';
      var initials = doc.createElement('span');
      initials.className = 'posterInitials';
      var img = doc.createElement('img');
      img.className = 'posterImg';
      img.setAttribute('alt', '');
      img.setAttribute('decoding', 'async');
      img.onload = function () {
        img.classList.add('loaded');
        initials.style.display = 'none';
      };
      img.onerror = function () {
        if (global.KanalistoLogoError &&
            global.KanalistoLogoError(img)) return;
        art.classList.remove('hasLogo');
        initials.style.display = '';
        img.removeAttribute('src');
        img.classList.remove('loaded');
      };
      art.appendChild(initials);
      art.appendChild(img);
      var title = doc.createElement('span');
      title.className = 'posterTitle';
      var meta = doc.createElement('span');
      meta.className = 'posterMeta';
      el.appendChild(art);
      el.appendChild(title);
      el.appendChild(meta);
      wrap.appendChild(el);
      container.appendChild(wrap);
      stats.created++;
      return { wrap: wrap, el: el, art: art, initials: initials,
        img: img, title: title, meta: meta, gi: -1, sig: null,
        src: '' };
    }

    function pumpImages() {
      imageQueued = false;
      /* Focused row first, then nearest rows; a few decodes per
         frame so D-pad input is never queued behind poster work. */
      imageQueue.sort(function (a, b) { return a.dist - b.dist; });
      var batch = imageQueue.splice(0, 6);
      batch.forEach(function (job) {
        var slot = job.slot;
        if (slot.gi !== job.gi || slot.src !== job.src) return;
        if (slot.img.getAttribute('src') === job.src) return;
        slot.img.setAttribute('src', job.src);
        stats.images++;
      });
      if (imageQueue.length) queuePump();
    }
    function queuePump() {
      if (imageQueued) return;
      imageQueued = true;
      schedule(pumpImages);
    }

    /* items: window slice; start: global index of items[0].
       opts: {cap,rowPitch,colPitch,focusIndex,signature(item,gi)} */
    function render(items, start, opts) {
      opts = opts || {};
      if (!container || !doc) return stats;
      var nextCap = Math.max(1, opts.cap || items.length || 1);
      if (nextCap !== cap) {
        /* Profile change (live 120 <-> VOD 48): ring mapping
           changes, force a full rebind once. */
        cap = nextCap;
        slots.forEach(function (s) { s.gi = -1; s.sig = null; });
        imageQueue.length = 0;
      }
      while (slots.length < Math.min(cap, Math.max(items.length, 1)))
        slots.push(makeSlot());
      var rows = Math.ceil(items.length / columns);
      var height = rows * (opts.rowPitch || 440);
      if (container._poolHeight !== height) {
        container._poolHeight = height;
        container.style.height = height + 'px';
      }
      var focusRow = Math.floor(((opts.focusIndex || start) - start) /
        columns);
      var seen = {};
      items.forEach(function (item, i) {
        var gi = start + i;
        var slot = slots[gi % cap];
        seen[gi % cap] = 1;
        var row = Math.floor(i / columns), col = i % columns;
        var x = col * (opts.colPitch || 256);
        var y = row * (opts.rowPitch || 440);
        if (slot._x !== x || slot._y !== y) {
          slot._x = x; slot._y = y;
          slot.wrap.style.transform =
            'translate3d(' + x + 'px,' + y + 'px,0)';
        }
        if (slot.wrap.style.display === 'none')
          slot.wrap.style.display = '';
        var sig = opts.signature ? opts.signature(item, gi) : gi;
        if (slot.gi === gi && slot.sig === sig) {
          stats.skipped++;
          return;
        }
        slot.gi = gi; slot.sig = sig;
        stats.bound++;
        /* Clear the old poster before bind so a recycled card never
           flashes the previous title's artwork. */
        slot.img.removeAttribute('src');
        slot.img.removeAttribute('data-logo-url');
        slot.img.removeAttribute('data-logo-retry');
        slot.img.classList.remove('loaded');
        slot.initials.style.display = '';
        var image = bind(slot, item, gi) || {};
        slot.src = image.src || '';
        if (slot.src) {
          if (image.cached && Math.abs(row - focusRow) <= 1) {
            slot.img.setAttribute('src', slot.src);
            stats.images++;
          } else {
            imageQueue.push({ slot: slot, gi: gi, src: slot.src,
              dist: Math.abs(row - focusRow) });
          }
        }
      });
      slots.forEach(function (slot, i) {
        if (!seen[i] && slot.wrap.style.display !== 'none') {
          slot.wrap.style.display = 'none';
          slot.gi = -1; slot.sig = null; slot.src = '';
        }
      });
      if (imageQueue.length) queuePump();
      return stats;
    }

    return {
      mount: function (el) { container = el; },
      render: render,
      stats: function () { return stats; },
      slotCount: function () { return slots.length; },
      /* Test hook: drain deferred images synchronously. */
      flushImages: function () {
        while (imageQueue.length) pumpImages();
      }
    };
  }

  var api = { create: create };
  global.KanalistoGridPool = api;
  if (typeof module !== 'undefined' && module.exports)
    module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
