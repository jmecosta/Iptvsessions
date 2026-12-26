/* Kanalisto TV spatial navigation (shared verbatim by webOS / Tizen).
 *
 * Explicit row model instead of geometric nearest-neighbour guessing:
 *   sidenav (left icon column) | toolbar -> hero -> rail 1 -> rail 2 ...
 * Left/right move inside a row (clamped, no wrap). Up/down move to the
 * adjacent row, restoring that row's remembered item (focus memory), so
 * going down into cards and back up returns to the same chip/card.
 *
 * SOLID: FocusModel is the pure navigation state machine (no DOM, unit
 * tested with simulated key sequences). FocusManager is the thin DOM
 * adapter (scan annotated elements, apply focus, scroll). Apps inject
 * their element list; neither class knows about views or channels.
 *
 * Elements opt in with:
 *   data-nav-row="toolbar" data-nav-order="10" data-focus-id="chip-All"
 */
(function (global) {
  'use strict';

  function FocusModel() {
    this.rows = [];        // [{id, items:[focusId,...]}]
    this.rowIndex = -1;
    this.itemIndex = -1;
    this.memory = {};      // rowId -> focusId last focused in that row
  }
  FocusModel.prototype.setRows = function (rows) {
    var current = this.current();
    this.rows = (rows || []).filter(function (r) { return r && r.items && r.items.length; });
    if (current && this.focus(current)) return current;
    // Current vanished (re-render): restore remembered item of its old row,
    // else first item of first row. Never invent focus on a text input:
    // callers choose the initial focus explicitly.
    for (var i = 0; i < this.rows.length; i++) {
      var remembered = this.memory[this.rows[i].id];
      if (remembered && this.rows[i].items.indexOf(remembered) >= 0) {
        return this.focus(remembered);
      }
    }
    if (this.rows.length) return this.focus(this.rows[0].items[0]);
    this.rowIndex = -1; this.itemIndex = -1;
    return null;
  };
  FocusModel.prototype.current = function () {
    var row = this.rows[this.rowIndex];
    return row ? row.items[this.itemIndex] || null : null;
  };
  FocusModel.prototype.currentRow = function () {
    var row = this.rows[this.rowIndex];
    return row ? row.id : null;
  };
  FocusModel.prototype.focus = function (id) {
    for (var r = 0; r < this.rows.length; r++) {
      var i = this.rows[r].items.indexOf(id);
      if (i >= 0) {
        this.rowIndex = r; this.itemIndex = i;
        this.memory[this.rows[r].id] = id;
        return id;
      }
    }
    return null;
  };
  /* A row with id 'sidenav' is a left icon column, not a horizontal
     row: up/down move inside it, right exits into content (remembered
     row/item), left from the first content item enters it. Content
     up/down skips the sidenav row entirely. */
  FocusModel.prototype.move = function (dir) {
    if (!this.rows.length) return null;
    if (this.rowIndex < 0) return this.focus(this.rows[0].items[0]);
    var row = this.rows[this.rowIndex];
    var sideIndex = -1;
    for (var i = 0; i < this.rows.length; i++) {
      if (this.rows[i].id === 'sidenav') sideIndex = i;
    }
    if (row.id === 'sidenav') {
      if (dir === 'up' || dir === 'down') {
        var nextSide = this.itemIndex + (dir === 'down' ? 1 : -1);
        nextSide = Math.max(0, Math.min(nextSide, row.items.length - 1));
        return this.focus(row.items[nextSide]);
      }
      if (dir === 'right') {
        var rememberedId = this.memory.__content;
        if (rememberedId && this.focus(rememberedId)) return rememberedId;
        for (var r = 0; r < this.rows.length; r++) {
          if (this.rows[r].id !== 'sidenav') return this.focus(this.rows[r].items[0]);
        }
      }
      return this.current();
    }
    this.memory.__content = this.current();
    if (dir === 'left' && this.itemIndex === 0 && sideIndex >= 0) {
      var side = this.rows[sideIndex];
      var rememberedSide = this.memory.sidenav;
      return this.focus(
        rememberedSide && side.items.indexOf(rememberedSide) >= 0
          ? rememberedSide : side.items[0]);
    }
    if (dir === 'left' || dir === 'right') {
      var next = this.itemIndex + (dir === 'right' ? 1 : -1);
      next = Math.max(0, Math.min(next, row.items.length - 1));
      return this.focus(row.items[next]);
    }
    if (dir === 'up' || dir === 'down') {
      var targetRow = this.rowIndex + (dir === 'down' ? 1 : -1);
      if (targetRow === sideIndex) targetRow += (dir === 'down' ? 1 : -1);
      if (targetRow < 0 || targetRow >= this.rows.length) return this.current();
      var target = this.rows[targetRow];
      var remembered = this.memory[target.id];
      if (remembered && target.items.indexOf(remembered) >= 0) {
        return this.focus(remembered);
      }
      var index = Math.min(this.itemIndex, target.items.length - 1);
      return this.focus(target.items[index]);
    }
    return this.current();
  };

  /* How far a scroller must move so rect sits inside bounds with
     margin to spare (0.6.41: focused portrait cards were cut at the
     left/bottom edge — scrollIntoView 'nearest' aligns the unscaled
     box to the edge, then the focus scale + outline overflow it, and
     older webOS Chromium ignores scroll-margin). Pure, unit tested. */
  function scrollDelta(rect, bounds, margin) {
    var x = 0, y = 0;
    if (rect.bottom > bounds.bottom - margin) y = rect.bottom - (bounds.bottom - margin);
    else if (rect.top < bounds.top + margin) y = rect.top - (bounds.top + margin);
    if (rect.right > bounds.right - margin) x = rect.right - (bounds.right - margin);
    else if (rect.left < bounds.left + margin) x = rect.left - (bounds.left + margin);
    return { x: x, y: y };
  }

  /* DOM adapter: scans [data-nav-row] elements in the given roots. */
  function FocusManager(options) {
    options = options || {};
    this.model = new FocusModel();
    this.elements = {};    // focusId -> element
    this.roots = options.roots || function () { return [document]; };
    this.onFocus = options.onFocus || function () {};
  }
  FocusManager.prototype.scan = function () {
    var found = [];
    this.roots().forEach(function (root) {
      if (!root || !root.querySelectorAll) return;
      Array.prototype.forEach.call(
        root.querySelectorAll('.focusable[data-nav-row]'), function (el) {
          if (el.offsetParent === null && el !== document.activeElement) return;
          if (el.disabled) return;
          found.push(el);
        });
    });
    return found;
  };
  FocusManager.prototype.refresh = function (preferredId) {
    var els = this.scan();
    this.elements = {};
    var byRow = {}, order = {};
    els.forEach(function (el, i) {
      var id = el.getAttribute('data-focus-id') || el.id || ('nav-' + i);
      el.setAttribute('data-focus-id', id);
      this.elements[id] = el;
      var rowId = el.getAttribute('data-nav-row');
      if (!byRow[rowId]) { byRow[rowId] = []; order[rowId] = Number(el.getAttribute('data-nav-order') || 0); }
      byRow[rowId].push(id);
    }, this);
    var rows = Object.keys(byRow)
      .sort(function (a, b) { return order[a] - order[b]; })
      .map(function (rowId) { return { id: rowId, items: byRow[rowId] }; });
    var id = this.model.setRows(rows);
    if (preferredId && this.elements[preferredId]) id = this.model.focus(preferredId);
    if (id) this.apply(id, false);
    return id;
  };
  FocusManager.prototype.apply = function (id, scroll) {
    var el = this.elements[id];
    if (!el) return null;
    /* O(1) focus paint (0.6.47): toggling every element on each
       D-pad move cost a full DOM class pass per press. */
    if (this._focusedEl && this._focusedEl !== el)
      this._focusedEl.classList.remove('focused');
    el.classList.add('focused');
    this._focusedEl = el;
    try { el.focus({ preventScroll: true }); } catch (e) { el.focus(); }
    if (scroll !== false && el.scrollIntoView) {
      var isCard = el.classList.contains('poster');
      /* Pool cards (0.6.54) are transform-positioned: scrollIntoView
         forces layout + horizontal centring per D-pad press.
         ensureVisible alone nudges the scroller by the exact delta. */
      var inPool = el.parentNode && el.parentNode.classList &&
        el.parentNode.classList.contains('poolSlot');
      if (!inPool)
        el.scrollIntoView({ block: 'nearest', behavior: 'auto',
          inline: isCard ? 'center' : 'nearest' });
      if (isCard) this.ensureVisible(el);
    }
    this.onFocus(el, id);
    return el;
  };
  /* Nudge every scrollable ancestor so the focused card (scaled,
     outline included via the margin) is fully inside it. Margin
     also covers the scale still animating when measured. */
  FocusManager.prototype.ensureVisible = function (el) {
    var margin = 20;
    var rect = el.getBoundingClientRect();
    var node = el.parentElement || el.parentNode;
    while (node && node !== document.body) {
      if (node.getBoundingClientRect) {
        var canY = node.scrollHeight > node.clientHeight + 1;
        var canX = node.scrollWidth > node.clientWidth + 1;
        if (canY || canX) {
          var d = scrollDelta(rect,
            node.getBoundingClientRect(), margin);
          if (canY && d.y) node.scrollTop += d.y;
          if (canX && d.x) node.scrollLeft += d.x;
        }
      }
      node = node.parentElement || node.parentNode;
    }
  };
  /* Prime a row's remembered item without moving focus now: the
     next up/down into that row lands there (mini Maximize). */
  FocusManager.prototype.remember = function (rowId, id) {
    if (rowId && id) this.model.memory[rowId] = id;
  };
  FocusManager.prototype.focusId = function (id) {
    if (!this.elements[id]) this.refresh();
    var focused = this.model.focus(id);
    return focused ? this.apply(focused) : null;
  };
  FocusManager.prototype.focusElement = function (el) {
    if (!el) return null;
    var id = el.getAttribute('data-focus-id') || el.id;
    if (!id || !this.elements[id]) this.refresh();
    id = el.getAttribute('data-focus-id') || el.id;
    return id ? this.focusId(id) : null;
  };
  FocusManager.prototype.move = function (dir) {
    var id = this.model.move(dir);
    return id ? this.apply(id) : null;
  };
  FocusManager.prototype.currentElement = function () {
    var id = this.model.current();
    return id ? this.elements[id] || null : null;
  };
  FocusManager.prototype.currentId = function () { return this.model.current(); };

  var api = { FocusModel: FocusModel, FocusManager: FocusManager,
    scrollDelta: scrollDelta };
  global.KanalistoFocus = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
