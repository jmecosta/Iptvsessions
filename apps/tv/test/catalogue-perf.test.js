'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..', '..', '..');
const Display = require('../../webos/js/channel-display.js');
const Index = require('../../webos/js/catalogue-index.js');
const Country = require('../../webos/js/country.js');
const Grid = require('../../webos/js/grid-paging.js');

function rows(n, offset = 0) {
  const out = [];
  for (let i = offset; i < offset + n; i++) {
    out.push({
      name: 'PT| Channel ' + (i % 9000) + (i % 3 ? ' HD' : ''),
      group: 'PT| DESPORTO', kind: 'live',
      streamUrlTemplate: '/live/{username}/{password}/' + i,
    });
  }
  return out;
}

test('0.6.24 incremental merge: tail only, no full re-dedupe', () => {
  const ix = Index.create({ display: Display, country: Country });
  const first = ix.addRaw(rows(5000));
  assert.ok(first.added.length > 4000);
  const sizeAfterFirst = ix.size();
  const firstDisplay = ix.list()[0];
  const variantsBefore = firstDisplay.variants.length;
  // Merge remaining 52,784 rows in pages: earlier displays are the
  // same objects, only variants/counts grow incrementally.
  for (let o = 5000; o < 57784; o += 5000) {
    ix.addRaw(rows(Math.min(5000, 57784 - o), o));
  }
  assert.equal(ix.rawCount(), 57784);
  assert.ok(ix.size() > sizeAfterFirst);
  assert.equal(ix.list()[0], firstDisplay);
  assert.ok(firstDisplay.variants.length > variantsBefore);
  assert.equal(ix.kindCounts().live, ix.size());
  const pt = ix.countryList().find((c) => c.code === 'PT');
  assert.equal(pt.count, ix.size(), 'country count is combined, not raw');
});

test('0.6.24 filtered/search cache + token index + find', () => {
  const ix = Index.create({ display: Display, country: Country });
  ix.addRaw(rows(20000));
  let scans = 0;
  const pred = (c) => { scans++; return c.country === 'PT'; };
  const a = ix.query('live|PT|All|', '', pred);
  const scansAfterFirst = scans;
  const b = ix.query('live|PT|All|', '', pred);
  assert.equal(a, b, 'same cached array');
  assert.equal(scans, scansAfterFirst, 'no rescan on cache hit');
  const found = ix.query('live|PT|All|channel 42', 'channel 42', () => true);
  assert.ok(found.length > 0);
  assert.ok(found.every((c) => /42/.test(c.displayName)));
  assert.equal(ix.find('Channel 42').displayName, 'Channel 42');
  assert.equal(ix.find('nope', null, ix.list()[0].displayKey), ix.list()[0]);
  // Version bump invalidates filtered cache.
  ix.addRaw([{ name: 'PT| Channel 42 FHD', group: 'PT| DESPORTO',
    kind: 'live', streamUrlTemplate: '/live/{username}/{password}/x' }]);
  const c2 = ix.query('live|PT|All|', '', pred);
  assert.notEqual(c2, a);
});

test('0.6.24 combiner adopts pre-combined service rows', () => {
  const combiner = Display.createCombiner();
  combiner.add(rows(100));
  const combined = combiner.list();
  const ix = Index.create({ display: Display, country: Country });
  ix.addRaw(combined);
  assert.equal(ix.size(), combined.length);
  assert.equal(ix.list()[0].variants.length, combined[0].variants.length);
});

test('0.6.24 virtual grid: bounded DOM window reaches the end', () => {
  assert.equal(Grid.WINDOW, 120);
  let start = 0;
  const seen = new Set();
  for (let guard = 0; guard < 1000; guard++) {
    const w = Grid.virtualWindow(49961, start);
    assert.ok(w.rendered - w.start <= 120, 'DOM window bounded');
    for (let i = w.start; i < w.rendered; i++) seen.add(i);
    if (!w.hasMore) break;
    start = Grid.shiftStart(start, 49961, 1);
  }
  assert.equal(seen.size, 49961, 'every channel reachable');
  assert.equal(Grid.virtualWindow(447, 387).rendered, 447);
  assert.equal(Grid.shiftStart(60, 447, -1), 0);
});

test('0.6.24 wiring: index script, incremental merge, prefs diagnostics', () => {
  const html = fs.readFileSync(path.join(root, 'apps/webos/index.html'), 'utf8');
  const app = fs.readFileSync(path.join(root, 'apps/webos/js/app.js'), 'utf8');
  const appinfo = JSON.parse(fs.readFileSync(
    path.join(root, 'apps/webos/appinfo.json'), 'utf8'));
  assert.equal(appinfo.version, '0.6.36');
  assert.ok(html.includes('js/catalogue-index.js'));
  assert.match(app, /catalogueIndex\.unseenRows\(rows\)/); /* 0.6.28 order-independent merge */
  assert.match(app, /catalogueIndex\.query\(/);
  assert.match(app, /virtualWindow\(filtered\.length,gridStart\)/);
  assert.match(app, /prefsDiagLine\(\)/);
  assert.match(app, /Prefs: v /);
  // channel-display verbatim across clients + service lib.
  const webos = fs.readFileSync(
    path.join(root, 'apps/webos/js/channel-display.js'), 'utf8');
  for (const f of ['apps/pwa/js/channel-display.js',
    'apps/tizen/js/channel-display.js',
    'apps/webos-service/com.kanalisto.app.service/lib/channel-display.js']) {
    assert.equal(fs.readFileSync(path.join(root, f), 'utf8'), webos, f);
  }
  const job = fs.readFileSync(path.join(root,
    'apps/webos-service/com.kanalisto.app.service/lib/job.js'), 'utf8');
  assert.match(job, /combined\.json/);
  assert.match(job, /buildCombined/);
});
