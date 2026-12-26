'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..', '..', '..');
const D = require(path.join(root, 'apps/webos/js/channel-display.js'));
global.KanalistoDisplay = D;
const Index = require(path.join(root, 'apps/webos/js/catalogue-index.js'));
const { PlaylistJob } = require(path.join(root,
  'apps/webos-service/com.kanalisto.app.service/lib/job.js'));

test('0.6.25 DAZN HD/RAW/plain combine to one card', () => {
  assert.equal(D.cleanName('PT| DAZN 1 RAW'), 'DAZN 1');
  assert.equal(D.cleanName('DAZN 1 HD RAW'), 'DAZN 1');
  assert.equal(D.qualityOf('DAZN 1 RAW').label, 'RAW');
  const out = D.dedupe([
    { name: 'PT| DAZN 1 HD', country: 'PT', kind: 'live', group: 'PT| DESPORTO' },
    { name: 'PT| DAZN 1 RAW', country: 'PT', kind: 'live', group: 'PT| DESPORTO' },
    { name: 'DAZN 1', country: 'PT', kind: 'live', group: 'PT| DESPORTO' },
    { name: 'PT| DAZN 2 RAW', country: 'PT', kind: 'live', group: 'PT| DESPORTO' }
  ]);
  assert.equal(out.length, 2);
  assert.equal(out[0].displayName, 'DAZN 1');
  assert.equal(out[0].variants.length, 3);
  assert.deepEqual(out[0].variants.map((v) => v.qualityLabel),
    ['HD', 'RAW', 'SD']);
  /* Verbatim copies stay identical. */
  const webos = fs.readFileSync(
    path.join(root, 'apps/webos/js/channel-display.js'), 'utf8');
  for (const f of ['apps/tizen/js/channel-display.js',
    'apps/pwa/js/channel-display.js',
    'apps/webos-service/com.kanalisto.app.service/lib/channel-display.js'])
    assert.equal(fs.readFileSync(path.join(root, f), 'utf8'), webos);
});

test('0.6.25 Home All pool is PT live only, not every movie', () => {
  const idx = Index.create({});
  const rows = [];
  for (let i = 0; i < 450; i++)
    rows.push({ name: 'PT| Channel ' + i, country: 'PT', kind: 'live', group: 'PT| G' });
  for (let i = 0; i < 27000; i++)
    rows.push({ name: 'Film Nr' + i + ' (2020)', kind: 'movie', group: 'Drama' });
  idx.addRaw(rows);
  assert.equal(idx.poolSize({ kind: 'live', country: 'PT' }), 450);
  const all = idx.query('home|PT|All|', '', () => true,
    { kind: 'live', country: 'PT' });
  assert.equal(all.length, 450);
  const app = fs.readFileSync(path.join(root, 'apps/webos/js/app.js'), 'utf8');
  assert.match(app, /section==='home'&&!q&&channelKind\(c\)!=='live'/);
  assert.match(app, /var limit=offset===0\?1000:5000/);
});

test('0.6.25 service first page is relevant-country live first', () => {
  const job = new PlaylistJob({});
  const rows = [];
  for (let i = 0; i < 3000; i++)
    rows.push({ name: 'Film Nr' + i + ' (2021)', kind: 'movie', group: 'Drama' });
  for (let i = 0; i < 450; i++)
    rows.push({ name: 'PT| Channel ' + i, country: 'PT', kind: 'live', group: 'PT| G' });
  job.buildCombined(rows, 1);
  const page = job.channelsPage(0, 1000, { kind: 'live', country: 'PT' });
  assert.equal(page.relevantTotal, 450);
  assert.equal(page.total, 3450);
  assert.ok(page.channels.slice(0, 450)
    .every((c) => c.kind === 'live' && c.country === 'PT'));
  const rest = job.channelsPage(1000, 5000, { kind: 'live', country: 'PT' });
  const keys = new Set(page.channels.concat(rest.channels)
    .map((c) => c.displayKey));
  assert.equal(keys.size, 3450); /* no duplicates across pages */
  const appinfo = JSON.parse(fs.readFileSync(
    path.join(root, 'apps/webos/appinfo.json'), 'utf8'));
  assert.equal(appinfo.version, '0.6.91');
});

test('0.6.28 quality word anywhere combines DAZN HD 1 with DAZN 1', () => {
  for (const name of ['DAZN HD 1', 'HD DAZN 1', 'DAZN RAW 1',
    'DAZN FHD 1', 'DAZN 1 HEVC', 'DAZN (4K) 1', 'PT| DAZN - SD - 1'])
    assert.equal(D.cleanName(name), 'DAZN 1', name);
  assert.equal(D.vodTitle('Raw Deal (1986) 4K'), 'Raw Deal');
  const out = D.dedupe([
    { name: 'PT| DAZN 1', country: 'PT', kind: 'live', group: 'PT| DESPORTO' },
    { name: 'PT| DAZN HD 1', country: 'PT', kind: 'live', group: 'PT| DESPORTO' },
    { name: 'PT| DAZN RAW 1', country: 'PT', kind: 'live', group: 'PT| DESPORTO' },
    { name: 'PT| DAZN HD 2', country: 'PT', kind: 'live', group: 'PT| DESPORTO' }
  ]);
  assert.equal(out.length, 2);
  assert.equal(out[0].displayName, 'DAZN 1');
  assert.deepEqual(out[0].variants.map((v) => v.qualityLabel),
    ['HD', 'RAW', 'SD']);
  /* Stale split cards from an older cache re-combine by variant. */
  const stale = D.dedupe([
    { name: 'DAZN 1', displayName: 'DAZN 1', country: 'PT', kind: 'live',
      displayKey: 'pt|live|dazn 1',
      variants: [{ name: 'DAZN 1', country: 'PT', kind: 'live',
        qualityLabel: 'SD' }] },
    { name: 'DAZN HD 1', displayName: 'DAZN HD 1', country: 'PT',
      kind: 'live', displayKey: 'pt|live|dazn hd 1',
      variants: [{ name: 'DAZN HD 1', country: 'PT', kind: 'live' }] }
  ]);
  assert.equal(stale.length, 1);
  assert.equal(stale[0].variants.length, 2);
});

test('0.6.28 combined cache v2 rebuilds as v6 on restore', () => {
  const raw = [
    { name: 'DAZN 1', country: 'PT', kind: 'live' },
    { name: 'DAZN HD 1', country: 'PT', kind: 'live' }
  ];
  const files = {
    'catalogue.json': { channels: raw, savedAt: 1 },
    'combined.json': { version: 2, rawCount: 2, channels: [
      { name: 'DAZN 1', displayKey: 'pt|live|dazn 1', variants: [raw[0]] },
      { name: 'DAZN HD 1', displayKey: 'pt|live|dazn hd 1',
        variants: [raw[1]] }
    ] }
  };
  const store = {
    readJson: (name) => files[name] || null,
    writeJson: (name, value) => { files[name] = value; }
  };
  const job = new PlaylistJob({ store });
  assert.equal(job.restore(), true);
  assert.equal(job.combined.length, 1);
  assert.equal(job.combined[0].displayName, 'DAZN 1');
  assert.equal(job.combined[0].variants.length, 2);
  assert.equal(files['combined.json'].version, 6);
});
