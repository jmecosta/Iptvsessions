'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'); const path = require('node:path');
const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
const view = (name, next) => html.slice(html.indexOf('id="view-' + name + '"'),
  next ? html.indexOf('id="view-' + next + '"') : html.indexOf('<footer'));

test('each tab owns one job, no duplicated cards', () => {
  const playlist = view('playlist', 'remote'), remote = view('remote', 'account');
  const account = view('account', 'admin'), admin = view('admin', 'pricing');
  assert.ok(playlist.includes('id="addPlaylistCard"'));
  assert.ok(!remote.includes('id="addPlaylistCard"'), 'playlist adding out of Remote');
  for (const id of ['pairCard', 'customizeCard', 'remoteCard'])
    assert.ok(remote.includes('id="' + id + '"'), id + ' in Remote');
  assert.ok(!remote.includes('id="authCard"') && !remote.includes('id="adminPanel"'));
  assert.ok(account.includes('id="profileInfo"') && account.includes('id="myDevices"'));
  assert.ok(admin.includes('id="adminSummary"') && admin.includes('id="adminUsers"'));
  assert.ok(!html.includes('id="setupSteps"') && !html.includes('id="sourceBanner"'));
  assert.ok(!html.includes('id="m3uUrl"') && !html.includes('id="importBtn"'),
    'single playlist-add path');
  const ids = [...html.matchAll(/ id="([^"]+)"/g)].map(m => m[1]);
  assert.equal(new Set(ids).size, ids.length, 'no duplicate ids');
});

test('account profile + admin populate with loading/error states', () => {
  for (const needle of ['renderProfile', 'refreshProfile', '"/auth/me"',
    'Loading profile', 'Could not load TVs', 'renderAdminSummary',
    'Loading accounts', 'Could not load accounts', 'adminRetryBtn',
    'Kanalisto build 2026.12.25.22'])
    assert.ok(html.includes(needle), needle);
  assert.ok(!html.includes('session.totpSetupRequired){ btn.classList.add'),
    'admin probe not gated on stale local flag');
});
