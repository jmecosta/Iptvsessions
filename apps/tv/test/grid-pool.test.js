'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const poolModule = require('../../webos/js/grid-pool.js');
const root = path.join(__dirname, '..', '..', '..');
const app = fs.readFileSync(path.join(root, 'apps/webos/js/app.js'), 'utf8');
const index = fs.readFileSync(path.join(root, 'apps/webos/index.html'), 'utf8');
const css = fs.readFileSync(path.join(root, 'apps/webos/css/style.css'), 'utf8');

/* Minimal fake DOM: just what the pool touches. */
function fakeEl(tag) {
  const el = {
    tag, children: [], style: {}, attrs: {}, className: '',
    textContent: '', parentNode: null,
    classList: {
      _set: new Set(),
      add(c) { this._set.add(c); },
      remove(c) { this._set.delete(c); },
      contains(c) { return this._set.has(c); }
    },
    appendChild(child) { child.parentNode = el; el.children.push(child); },
    setAttribute(k, v) { el.attrs[k] = String(v); },
    getAttribute(k) { return k in el.attrs ? el.attrs[k] : null; },
    removeAttribute(k) { delete el.attrs[k]; }
  };
  return el;
}
function makePool(bound) {
  const scheduled = [];
  const pool = poolModule.create({
    document: { createElement: fakeEl },
    schedule: fn => scheduled.push(fn),
    bind(slot, item, gi) {
      bound.push(gi);
      slot.title.textContent = item.name;
      slot.el.setAttribute('data-focus-id', 'grid-' + gi);
      return { src: 'poster-' + gi + '.jpg', cached: gi < 12 };
    }
  });
  const container = fakeEl('div');
  pool.mount(container);
  return { pool, container, scheduled };
}
const items = (start, n) =>
  Array.from({ length: n }, (_, i) => ({ name: 'Film ' + (start + i) }));
const opts = start => ({ cap: 48, rowPitch: 444, colPitch: 256,
  focusIndex: start, signature: (c, gi) => 'movies|' + gi });

test('0.6.54 pool: shift rebinds only changed half, creates once', () => {
  const bound = [];
  const { pool, container } = makePool(bound);
  pool.render(items(0, 48), 0, opts(0));
  assert.equal(pool.slotCount(), 48);
  assert.equal(pool.stats().created, 48);
  assert.equal(bound.length, 48);
  /* Down one page (24 of 48): overlapping 24 untouched. */
  bound.length = 0;
  pool.render(items(24, 48), 24, opts(24));
  assert.equal(pool.stats().created, 48, 'no new DOM nodes');
  assert.equal(container.children.length, 48);
  assert.deepEqual(bound.sort((a, b) => a - b),
    Array.from({ length: 24 }, (_, i) => 48 + i));
  assert.equal(pool.stats().skipped, 24);
  /* Back up: same, only the returning page rebinds. */
  bound.length = 0;
  pool.render(items(0, 48), 0, opts(0));
  assert.deepEqual(bound.sort((a, b) => a - b),
    Array.from({ length: 24 }, (_, i) => i));
  /* Deep paging through 18,219: DOM stays 48. */
  for (let start = 24; start < 18219 - 48; start += 24)
    pool.render(items(start, 48), start, opts(start));
  assert.equal(pool.slotCount(), 48);
  assert.equal(pool.stats().created, 48);
});

test('0.6.54 pool: transform positioning, deferred images', () => {
  const bound = [];
  const { pool, container, scheduled } = makePool(bound);
  pool.render(items(0, 48), 0, opts(0));
  const wraps = container.children;
  /* Slot 7 = row 1, col 1 by transform, fixed container height. */
  assert.equal(wraps[7].style.transform, 'translate3d(256px,444px,0)');
  assert.equal(container.style.height, (8 * 444) + 'px');
  /* Cached near focus paints now; the rest deferred, not set. */
  const imgOf = gi => wraps[gi % 48].children[0].children[0].children[1];
  assert.equal(imgOf(0).getAttribute('src'), 'poster-0.jpg');
  assert.equal(imgOf(30).getAttribute('src'), null);
  assert.ok(scheduled.length >= 1, 'image pump scheduled');
  pool.flushImages();
  assert.equal(imgOf(30).getAttribute('src'), 'poster-30.jpg');
  /* Recycled slot never flashes previous poster. */
  pool.render(items(24, 48), 24, opts(24));
  assert.equal(imgOf(48).getAttribute('src'), null);
  pool.flushImages();
  assert.equal(imgOf(48).getAttribute('src'), 'poster-48.jpg');
  /* Short final page hides unused slots. */
  pool.render(items(18200, 19), 18200, opts(18200));
  const visible = wraps.filter(w => w.style.display !== 'none');
  assert.equal(visible.length, 19);
});

test('0.6.54 wiring: persistent pool DOM, no grid innerHTML', () => {
  assert.match(index, /id="gridPool" class="poolGrid"/);
  assert.match(index, /id="resultsPool" class="poolGrid"/);
  assert.match(index, /js\/grid-pool\.js/);
  assert.match(app, /KanalistoGridPool\.create/);
  assert.match(app, /renderPool\(gridPool,win\)/);
  assert.match(app, /renderPool\(resultsPool,win\)/);
  /* The shift path must not rebuild rails/results HTML. */
  assert.doesNotMatch(app, /\$\('rails'\)\.innerHTML/);
  assert.doesNotMatch(app, /box\.innerHTML=\(gridSpacer/);
  assert.doesNotMatch(app, /loadMoreHtml/);
  /* Deferred artwork prefetch + meta cache. */
  assert.match(app, /prefetchGridArtwork\(\);},700\)/);
  assert.match(app, /c\._cardMeta/);
  assert.match(css, /\.poolSlot\{position:absolute/);
  assert.match(css, /contain:layout style paint/);
  const focus = fs.readFileSync(path.join(root,
    'apps/webos/js/focus-nav.js'), 'utf8');
  assert.match(focus, /poolSlot/);
  assert.equal(fs.readFileSync(path.join(root,
    'apps/tizen/js/focus-nav.js'), 'utf8'), focus);
  const appinfo = JSON.parse(fs.readFileSync(
    path.join(root, 'apps/webos/appinfo.json'), 'utf8'));
  assert.equal(appinfo.version, '0.6.90');
});
