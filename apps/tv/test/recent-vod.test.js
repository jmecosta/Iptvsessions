'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..', '..', '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const app = read('apps/webos/js/app.js');

test('0.6.40 Movies/Series sections lead with a Recent rail', () => {
  /* Exact-kind recent lookup, deduped, most-recent first. */
  assert.match(app, /kind!=='live'&&kind!=='vod'&&k!==kind/);
  // Videos Recent is exact-kind too: live channels never leak in.
  assert.match(app, /live never leaks into Videos/);
  assert.match(app, /if\(seen\[recentKey\(c\)\]\)return;/);
  /* Rail rendered inside each VOD section above the grid. */
  assert.match(app, /var recentVod=recentItems\(section\);/);
  assert.match(app, /railHtml\('Recent',recentVod,0,false,isVodSection\(\)\)/);
  /* Portrait poster cards with source counts, like the grid. */
  assert.match(app, /portrait:itemPortrait/);
  assert.match(app, /variantLabel:itemPortrait\?'sources':'qualities'/);
  /* Home rails unchanged: Recent live + Continue watching VOD. */
  assert.match(app, /\['Recent',recentItems\('live'\)\]/);
  assert.match(app, /\['Continue watching',recentItems\('vod'\)\]/);
});

test('0.6.40 episode play records parent series in Recent', () => {
  assert.match(app, /var recentChannel=\(c\._episode&&seriesContext&&seriesContext\.series\)/);
  assert.match(app, /key:newRecentKey/);
  /* Legacy "Title S1E2" entries resolve to the parent series. */
  assert.match(app, /function recentLookupName\(name\)/);
  assert.match(app, /replace\(\/\\s\+S\\d\+E\\d\+\$\/i,''\)/);
  assert.match(app, /findChannel\(recentLookupName\(r\.name\),r\.group,r\.key\)/);
  /* History cap: live zapping must not evict watched VOD. */
  assert.match(app, /recent=out\.slice\(0,60\);/);
});

test('version 0.6.52', () => {
  assert.equal(JSON.parse(read('apps/webos/appinfo.json')).version, '0.6.86');
  assert.match(app, /APP_VERSION='0\.6\.84'/);
  assert.match(read('apps/webos/index.html'), /v0\.6\.84/);
  assert.equal(JSON.parse(read(
    'apps/webos-service/com.kanalisto.app.service/package.json')).version,
    '0.6.86');
});
