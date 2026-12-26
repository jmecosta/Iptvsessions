'use strict';
// Device-to-device sync wiring: phone canonical copy, restore
// approval for a new TV, ciphertext-only backend relay.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

test('device sync card + restore approval prompt exist', () => {
  for (const id of ['deviceSyncCard', 'deviceSyncStatus', 'restorePrompt',
    'restorePromptText', 'restoreApproveBtn', 'restoreDeclineBtn',
    'syncNowBtn']) {
    assert.ok(html.includes('id="' + id + '"'), id);
  }
  assert.ok(html.includes('js/device-sync.js?v='));
  assert.ok(html.includes('Restore to this TV'));
  assert.ok(html.includes('Nothing is stored on Kanalisto servers'));
});

test('new TV restore requires approval; set-up TVs sync automatically', () => {
  assert.ok(html.includes('async function maybeOfferRestore(device)'));
  assert.ok(html.includes('device.onboardingStatus==="ready"'));
  assert.ok(html.includes('maybeOfferRestore(claimedNow)'));
  // Auto-push skips TVs that are not set up yet.
  assert.ok(html.includes('if(device.onboardingStatus!=="ready") continue;'));
});

test('bundle travels ciphertext only and is ack-deleted', () => {
  assert.ok(html.includes('"/sync-bundle"'));
  assert.ok(html.includes('method:"DELETE"'));
  assert.ok(html.includes('purpose:"device-sync"'));
  assert.ok(html.includes('encryptForTv(key,{deviceSync:bundle})'));
  assert.ok(html.includes('decryptRelay(relay,record.privateJwk)'));
  assert.ok(html.includes('"deviceSync:bundle"'));
  assert.ok(html.includes('type:"request_sync_bundle"'));
});

test('phone changes fold into the canonical bundle', () => {
  assert.ok(html.includes('updateCanonicalFromPhone(\n    {sourceConfigs:configs'));
  assert.ok(html.includes('updateCanonicalFromPhone({playlist:{'));
  assert.ok(html.includes('{prefs,favourites:prefs.favourites||[]}'));
});
