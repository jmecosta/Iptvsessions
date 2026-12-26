'use strict';
/* Sync preferences: backend stores ONLY country/topic/order; phone
   and TVs duplicate locally, merge preserving favourites/groups,
   restore after reinstall/re-pair. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..', '..', '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

test('version 0.6.75 / PWA .65', () => {
  assert.equal(JSON.parse(read('apps/webos/appinfo.json')).version, '0.6.75');
  assert.ok(read('apps/pwa/index.html').includes('Kanalisto build 2026.12.26.65'));
});

test('TV polls sync prefs, merges subset, seeds from local duplicate', () => {
  for (const app of [read('apps/webos/js/app.js'), read('apps/tizen/js/app.js')]) {
    assert.ok(app.includes("'/devices/'+deviceId+'/sync-preferences'"));
    assert.ok(app.includes('pollSyncPreferences'));
    assert.ok(app.includes('pushSyncPreferences'));
    assert.ok(app.includes('SYNC_PREF_FIELDS'));
    // Merge preserves device-local favourites/groups.
    assert.ok(app.includes('Object.keys(prefs).forEach'));
    assert.ok(app.includes("applyPreferences(merged,data.updatedAt,'sync')"));
    // Encrypted phone save duplicates subset up; sync apply does not loop.
    assert.ok(app.includes("if(source!=='sync')pushSyncPreferences()"));
    // Subset builder never sends favourites/groups/titles.
    const subset = app.slice(app.indexOf('function syncPrefsSubset'),
      app.indexOf('function hasSyncPrefs'));
    assert.ok(!subset.includes('favourites'));
    assert.ok(!subset.includes('hiddenGroups'));
  }
  assert.equal(read('apps/webos/js/app.js'), read('apps/tizen/js/app.js'));
});

test('PWA pushes/pulls subset, local duplicate, restore on sign-in/re-pair', () => {
  const html = read('apps/pwa/index.html');
  assert.ok(html.includes('"/auth/me/sync-preferences"'));
  assert.ok(html.includes('syncPrefsSubset'));
  assert.ok(html.includes('pushSyncPreferences(customPrefs)'));
  assert.ok(html.includes('pullSyncPreferences()'));
  assert.ok(html.includes('preferences:syncMeta'));
  const subset = html.slice(html.indexOf('function syncPrefsSubset'),
    html.indexOf('async function pushSyncPreferences'));
  assert.ok(!subset.includes('favourites'));
  assert.ok(!subset.includes('hiddenGroups'));
  // Privacy copy names the stored subset honestly.
  assert.ok(html.includes('country/topic/order sync choices'));
  assert.ok(read('web/landing/index.html')
    .includes('country/topic/order sync choices'));
  assert.ok(read('PRIVACY.md').includes('sync preferences (country/topic/order only)'));
});
