'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const paging = require('../../webos/js/grid-paging.js');
const topics = require('../../webos/js/topics.js');
const root = path.join(__dirname, '..', '..', '..');
const app = fs.readFileSync(path.join(root, 'apps/webos/js/app.js'), 'utf8');
const index = fs.readFileSync(path.join(root, 'apps/webos/index.html'), 'utf8');

test('grid paging: All reaches past the first 60 (DAZN 4/5 case)', () => {
  /* 447 PT channels in provider order; the missing sports channels sit
     beyond the old hard slice(0,60) cap. */
  const all = Array.from({ length: 447 }, (_, i) => 'ch-' + i);
  let limit = paging.PAGE;
  assert.equal(paging.window(all.length, limit).rendered, 60);
  assert.equal(paging.window(all.length, limit).hasMore, true);
  /* D-pad down from the last rendered row expands, repeatedly,
     until every channel is rendered. */
  let guard = 0;
  while (paging.window(all.length, limit).hasMore && guard++ < 20) {
    const w = paging.window(all.length, limit);
    assert.equal(paging.shouldExpand('down', w.rendered - 1,
      w.rendered, w.total), true);
    limit = paging.nextLimit(limit, all.length);
  }
  assert.equal(paging.window(all.length, limit).rendered, 447);
  assert.equal(paging.window(all.length, limit).hasMore, false);
});

test('grid paging: edge rules', () => {
  assert.equal(paging.shouldExpand('down', 53, 60, 447), false);
  assert.equal(paging.shouldExpand('down', 54, 60, 447), true);
  assert.equal(paging.shouldExpand('right', 58, 60, 447), false);
  assert.equal(paging.shouldExpand('right', 59, 60, 447), true);
  assert.equal(paging.shouldExpand('down', 59, 60, 60), false);
  assert.equal(paging.shouldExpand('up', 59, 60, 447), false);
  assert.equal(paging.targetIndex('down', 59, 447), 65);
  assert.equal(paging.targetIndex('down', 445, 447), 446);
  assert.equal(paging.nextLimit(420, 447), 447);
  assert.deepEqual(paging.window(0, 60),
    { total: 0, rendered: 0, hasMore: false });
});

test('virtual window: capped spacers, viewport compensation', () => {
  /* 0.6.46: honest spacers for 18,219 movies made a ~1.3Mpx blank
     runway; wheel scroll never reached the document-bottom trigger
     and Load more sat below it — only 1-120 were reachable. */
  assert.equal(paging.spacerRows(3017), paging.SPACER_ROWS);
  assert.equal(paging.spacerRows(3), 3);
  assert.equal(paging.spacerRows(-1), 0);
  /* Same cards stay under the viewport: uncapped spacer growth
     cancels the window slide; once capped, one page back. */
  assert.equal(paging.viewportDelta(0, 60, 440), 0);
  assert.equal(paging.viewportDelta(600, 660, 440), -10 * 440);
  assert.equal(paging.viewportDelta(660, 600, 440), 10 * 440);
  assert.equal(paging.shiftStart(240, 365, 1), 300);
  /* Wiring: shiftGrid compensates, topic/section change resets
     scroll, scroll handler ignores self-caused scroll events. */
  assert.match(app, /viewportDelta\(gridStart,next/);
  assert.match(app, /\$\('home'\)\.scrollTop=0/);
  assert.match(app, /\$\('results'\)\.scrollTop=0/);
  assert.match(app, /_gridShiftAt/);
});

test('wheel scroll pages at rendered edge: 18,219 movies reachable', () => {
  const total = 18219, rowH = 440;
  /* Rendered window 0-119 occupies 20 rows; viewport near its
     bottom shifts forward long before the document bottom. */
  const view = { direction: 1, scrollTop: 7600, clientHeight: 872,
    renderedTop: 0, renderedBottom: 20 * rowH,
    hasMore: true, hasPrev: false, threshold: 1200 };
  assert.equal(paging.scrollShiftDirection(view), 1);
  assert.equal(paging.scrollShiftDirection(
    { ...view, scrollTop: 1000 }), 0);
  assert.equal(paging.scrollShiftDirection(
    { ...view, direction: -1 }), 0);
  assert.equal(paging.scrollShiftDirection(
    { ...view, hasMore: false }), 0);
  /* Scrolling up near the rendered top shifts back. */
  assert.equal(paging.scrollShiftDirection({ direction: -1,
    scrollTop: 9000, clientHeight: 872, renderedTop: 8800,
    renderedBottom: 17600, hasMore: true, hasPrev: true,
    threshold: 1200 }), -1);
  /* Repeated shifts walk the whole catalogue in bounded DOM. */
  let start = 0, guard = 0;
  while (paging.virtualWindow(total, start).hasMore && guard++ < 1000)
    start = paging.shiftStart(start, total, 1);
  assert.equal(paging.virtualWindow(total, start).end, total);
  /* Load more sits beside rendered cards, before the spacer, and
     the scroll handler measures rendered cards — not scrollHeight. */
  /* 0.6.54: persistent Load more + spacers beside the pool. */
  assert.match(app, /updateLoadMore\(\$\('gridLoadMore'\)/);
  assert.match(app, /updateLoadMore\(\$\('resultLoadMore'\)/);
  assert.match(app, /setSpacer\(\$\('gridBottomSpacer'\)/);
  assert.match(app, /scrollShiftDirection/);
  assert.doesNotMatch(app, /el\.scrollHeight-400/);
  assert.match(app, /spacerRows\(rows,gridProfile\(\)\)\*gridRowPitch/);
});

test('topic inference: variant groups classify combined channel', () => {
  const combined = { name: 'Example Sport 4', group: 'PT| GENERALISTAS',
    kind: 'live', variants: [
      { name: 'Example Sport 4', group: 'PT| GENERALISTAS' },
      { name: 'Example Sport 4 HD', group: 'PT| DESPORTO' }] };
  assert.equal(topics.topicOf(combined), 'Sports');
  assert.equal(topics.topicOf({ name: 'Film One', kind: 'movie' }), 'Movies');
  assert.equal(topics.topicOf({ name: 'Show One', kind: 'series' }), 'Series');
  const copies = ['apps/webos/js/topics.js', 'apps/tizen/js/topics.js',
    'apps/pwa/js/topics.js', 'backend/src/topics.js']
    .map(f => fs.readFileSync(path.join(root, f), 'utf8'));
  copies.forEach(c => assert.equal(c, copies[0]));
});

test('app wiring: paged grid/results, load more, D-pad + scroll expand', () => {
  assert.doesNotMatch(app, /filtered\.slice\(0,60\)/);
  assert.doesNotMatch(app, /filtered\.slice\(0,36\)/);
  assert.match(app, /filtered\.slice\(win\.start,win\.rendered\)/);
  assert.match(app, /renderPool\(gridPool,win\)/);
  assert.match(app, /renderPool\(resultsPool,win\)/);
  assert.match(app, /KanalistoGridPaging\.shouldExpand/);
  assert.match(app, /shiftGrid\(dir,nav\.currentId\(\),false\)/);
  assert.match(app, /fkey!==gridKey/);
  assert.match(index, /js\/grid-paging\.js/);
  const appinfo = JSON.parse(fs.readFileSync(
    path.join(root, 'apps/webos/appinfo.json'), 'utf8'));
  assert.equal(appinfo.version, '0.6.55');
});

test('0.6.47 VOD page buffer: 24-page slide, 48-card DOM, prefetch', () => {
  const vod = paging.profile(true), live = paging.profile(false);
  assert.equal(vod.page, 24); assert.equal(vod.window, 48);
  assert.equal(live.page, 60); assert.equal(live.window, 120);
  const total = 18219;
  let w = paging.virtualWindow(total, 0, vod);
  assert.equal(w.rendered, 48); assert.equal(w.hasMore, true);
  let start = 0, guard = 0;
  while (paging.virtualWindow(total, start, vod).hasMore && guard++ < 2000)
    start = paging.shiftStart(start, total, 1, vod);
  assert.equal(paging.virtualWindow(total, start, vod).end, total);
  assert.equal(paging.shiftStart(48, total, -1, vod), 24);
  assert.equal(paging.spacerRows(3000, vod), 8);
  assert.equal(paging.viewportDelta(0, 24, 440, vod), 0);
  assert.equal(paging.viewportDelta(480, 504, 440, vod), -4 * 440);
  /* Wiring: profile by section, next/prev artwork prefetch off-DOM,
     lazy posters past row 2, delegated poster clicks, cached
     Recent rail, throttled scroll checks. */
  assert.match(app, /KanalistoGridPaging\.profile\(isVodSection\(\)\)/);
  assert.match(app, /prefetchGridArtworkSoon/);
  assert.match(app, /win\.rendered\+page/);
  assert.match(fs.readFileSync(path.join(root,
    'apps/webos/js/grid-pool.js'),'utf8'),/imageQueue\.push/);
  assert.match(app, /root\._postersBound/);
  assert.match(app, /recentRailCache/);
  assert.match(app, /_scrollCheckAt/);
  const poster = fs.readFileSync(path.join(root,
    'apps/webos/js/poster.js'), 'utf8');
  assert.match(poster, /loading="lazy"/);
  ['apps/tizen/js/poster.js', 'apps/pwa/js/poster.js'].forEach(f =>
    assert.equal(fs.readFileSync(path.join(root, f), 'utf8'), poster));
  const focus = fs.readFileSync(path.join(root,
    'apps/webos/js/focus-nav.js'), 'utf8');
  assert.match(focus, /_focusedEl/);
  assert.equal(fs.readFileSync(path.join(root,
    'apps/tizen/js/focus-nav.js'), 'utf8'), focus);
});
