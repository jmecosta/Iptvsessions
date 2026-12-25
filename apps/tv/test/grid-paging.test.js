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

test('virtual window: shift scroll compensation (All blank regression)', () => {
  /* Live PT "All": 365 channels, count correct, grid blank after
     wheel-scrolling; Sports worked. Shifting the window grows the
     top spacer by PAGE/COLUMNS rows, so scrollTop must move by the
     same delta or the viewport sits inside the spacer. */
  assert.equal(paging.scrollDelta(0, 60, 196), 10 * 196);
  assert.equal(paging.scrollDelta(60, 120, 196), 10 * 196);
  assert.equal(paging.scrollDelta(120, 60, 196), -10 * 196);
  assert.equal(paging.scrollDelta(0, 60, 440), 10 * 440);
  /* Final partial shift (365 total: maxStart 305) compensates by
     the actual spacer rows, not a full page. */
  assert.equal(paging.shiftStart(240, 365, 1), 300);
  assert.equal(paging.scrollDelta(300, 305, 196),
    (Math.floor(305 / 6) - Math.floor(300 / 6)) * 196);
  /* Wiring: shiftGrid compensates, topic/section change resets
     scroll, scroll handler ignores self-caused scroll events. */
  assert.match(app, /scrollDelta\(gridStart,next/);
  assert.match(app, /\$\('home'\)\.scrollTop=0/);
  assert.match(app, /\$\('results'\)\.scrollTop=0/);
  assert.match(app, /_gridShiftAt/);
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
  assert.match(app, /loadMoreHtml\('grid'/);
  assert.match(app, /loadMoreHtml\('result'/);
  assert.match(app, /KanalistoGridPaging\.shouldExpand/);
  assert.match(app, /expandGrid\(nav\.currentId\(\)\)/);
  assert.match(app, /fkey!==gridKey/);
  assert.match(index, /js\/grid-paging\.js/);
  const appinfo = JSON.parse(fs.readFileSync(
    path.join(root, 'apps/webos/appinfo.json'), 'utf8'));
  assert.equal(appinfo.version, '0.6.42');
});
