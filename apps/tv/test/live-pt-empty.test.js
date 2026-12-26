'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..', '..', '..');
global.KanalistoDisplay = require(path.join(root, 'apps/webos/js/channel-display.js'));
global.KanalistoCountry = require(path.join(root, 'apps/webos/js/country.js'));
const Index = require(path.join(root, 'apps/webos/js/catalogue-index.js'));
const { PlaylistJob } = require(path.join(root,
  'apps/webos-service/com.kanalisto.app.service/lib/job.js'));

test('0.6.28 Xtream rows without country annotate before relevant paging', () => {
  const job = new PlaylistJob({});
  const rows = [];
  for (let i = 0; i < 2000; i++)
    rows.push({ name: 'Film Nr' + i + ' (2021)', kind: 'movie', group: 'Drama' });
  for (let i = 0; i < 450; i++) /* Xtream: no country field */
    rows.push({ name: 'RTP ' + i, kind: 'live', group: 'PT| GENERALISTAS',
      streamUrlTemplate: '/live/{username}/{password}/' + i + '.m3u8' });
  job.buildCombined(rows, 1);
  const page = job.channelsPage(0, 1000, { kind: 'live', country: 'PT' });
  assert.equal(page.relevantTotal, 450);
  assert.ok(page.channels.slice(0, 450).every((c) => c.country === 'PT'));
});

test('0.6.28 merge is order-independent: PT rows moved front never skipped', () => {
  const idx = Index.create({});
  const mk = (i, cc) => ({ name: cc + '| Channel ' + i, country: cc,
    kind: 'live', group: cc + '| G',
    streamUrlTemplate: '/live/{username}/{password}/' + cc + i + '.m3u8' });
  const first = []; for (let i = 0; i < 1000; i++) first.push(mk(i, 'FI'));
  idx.addRaw(first); /* boot first page, no PT yet */
  assert.equal(idx.poolSize({ kind: 'live', country: 'PT' }), 0);
  const reordered = [];
  for (let i = 0; i < 450; i++) reordered.push(mk(i, 'PT'));
  reordered.push(...first);
  const unseen = idx.unseenRows(reordered);
  assert.equal(unseen.length, 450);
  idx.addRaw(unseen);
  assert.equal(idx.poolSize({ kind: 'live', country: 'PT' }), 450);
  assert.equal(idx.unseenRows(reordered).length, 0); /* idempotent */
});

test('0.6.28 empty Live restores instead of stuck 0; version bumped', () => {
  const app = fs.readFileSync(path.join(root, 'apps/webos/js/app.js'), 'utf8');
  assert.match(app, /Restoring your channels/);
  assert.match(app, /refreshCatalogueBehind\(\)/);
  assert.match(app, /unseenRows\(slice\)/);
  assert.doesNotMatch(app, /rows\.slice\(catalogueIndex\.rawCount\(\)\)/);
  const appinfo = JSON.parse(fs.readFileSync(
    path.join(root, 'apps/webos/appinfo.json'), 'utf8'));
  assert.equal(appinfo.version, '0.6.82');
});
