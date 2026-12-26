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
  for (const id of ['connectedTvsCard', 'pairCard', 'customizeCard', 'remoteCard'])
    assert.ok(remote.includes('id="' + id + '"'), id + ' in Remote');
  // App is the only browse/play surface; Remote is pair + customize +
  // transport controls, with no duplicated Watch-on-TV channel list.
  const app = view('app', 'playlist');
  assert.ok(app.includes('id="search"') && app.includes('id="list"'),
    'browse/search stays in App');
  assert.ok(html.includes('sendCommand("play",c)'), 'App tap plays on TV');
  for (const gone of ['Watch on TV', 'id="remoteSearch"', 'id="remoteMeta"',
    'id="remoteList"', 'remoteChannels', 'renderRemote'])
    assert.ok(!html.includes(gone), gone + ' removed');
  assert.ok(remote.includes('<h2 id="remoteTitle">TV controls</h2>'));
  for (const cmd of ['channel_down', 'pause', 'resume', 'stop', 'channel_up'])
    assert.ok(remote.includes('data-cmd="' + cmd + '"'), cmd + ' control kept');
  assert.ok(remote.includes('id="nowPlaying"') && remote.includes('id="tvState"') &&
    remote.includes('id="unpairBtn"'), 'TV status + unpair kept');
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
    'Kanalisto build 2026.12.26.85'])
    assert.ok(html.includes(needle), needle);
  assert.ok(!html.includes('session.totpSetupRequired){ btn.classList.add'),
    'admin probe not gated on stale local flag');
});

test('pricing is €7.99/year annual-only multi-device', () => {
  const pricing = view('pricing');
  assert.ok(!pricing.includes('€1<small>/mo</small>'));
  assert.ok(pricing.includes('€7.99<small>/year</small>'));
  assert.ok(pricing.includes('annual-only, all your screens (multi-device)'));
  assert.ok(!pricing.includes('data-checkout="monthly"'));
  // Premium minimal layout: hero + one licence card + clean FAQ,
  // billing status + checkout wiring preserved inside the card.
  for (const needle of ['pricingWrap', 'pricingHero', 'All your screens.',
    'One licence.', '7-day free trial · No card', 'planCard', 'planFeatures',
    '≈ €0.67', 'Subscribe — €7.99/year', 'Secure checkout by Paddle',
    'Cancel anytime', 'pricingFaq', 'What happens after the trial?'])
    assert.ok(pricing.includes(needle), needle);
  assert.ok(pricing.indexOf('id="billingStatus"') > pricing.indexOf('planCard'),
    'billing status inside plan card');
  assert.ok(!pricing.includes('Simple pricing'), 'old wall-of-text heading gone');
  assert.equal((pricing.match(/data-checkout=/g) || []).length, 1,
    'exactly one checkout CTA');
  assert.ok(html.includes('err.providerCode = data.providerCode'),
    'safe Paddle diagnostic code preserved for checkout errors');
  assert.ok(html.includes('err.providerDetail = data.providerDetail'),
    'redacted Paddle diagnostic detail preserved for checkout errors');
});

test('account session survives corrupt storage and background 401s', () => {
  assert.ok(html.includes('function safeStored(key)'), 'guarded storage parse');
  assert.ok(html.includes('path === "/auth/me"'), 'only auth/me 401 clears session');
  assert.ok(html.includes('sessionExpiredReason'), 'signed-out reason shown');
  assert.ok(html.includes('id="adminInfo"'), 'admin status visible on Account');
  assert.ok(html.includes('Admin: yes — use the Admin tab.'));
  const sw = fs.readFileSync(path.join(__dirname, '../sw.js'), 'utf8');
  assert.ok(sw.includes('kanalisto-shell-v8-') && sw.includes('2026.12.26.85'), 'cache bust v8 build 23');
});
