'use strict';
// Device-to-device sync bundle: build/sanitize/merge/restore shape.
// Fake data only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const sync = require('../../webos/js/device-sync.js');

const root = path.join(__dirname, '..', '..', '..');

test('bundle copies are byte-identical across webOS/Tizen/PWA', () => {
  const a = fs.readFileSync(path.join(root, 'apps/webos/js/device-sync.js'));
  const b = fs.readFileSync(path.join(root, 'apps/tizen/js/device-sync.js'));
  const c = fs.readFileSync(path.join(root, 'apps/pwa/js/device-sync.js'));
  assert.ok(a.equals(b) && a.equals(c));
});

test('build + sanitize: sources, playlist, prefs, favourites, hidden', () => {
  const bundle = sync.buildBundle({
    updatedAt: '2026-12-26T18:00:00.000Z',
    originDeviceId: 'tv-1', originName: 'Living room TV',
    playlist: { playlistUrl: 'https://example.invalid/list.m3u',
      providerBase: 'https://example.invalid', username: 'u', password: 'p' },
    sourceConfigs: [
      { type: 'youtube', name: 'Chan', url: 'https://youtube.com/channel/x' },
      { type: 'plex', name: 'Plex', url: 'https://plex.invalid', token: 't' },
      { type: 'bogus', url: 'https://example.invalid' },
      { type: 'youtube', name: 'Dup', url: 'https://youtube.com/channel/x' },
    ],
    prefs: { defaultCountry: 'PT', hiddenProviders: ['twitch'],
      hiddenAuthors: ['youtube|Chan'], hiddenItems: ['live|chan one'],
      favourites: ['live|chan two'] },
    favourites: ['live|chan two'],
  });
  assert.equal(bundle.sourceConfigs.length, 2);
  assert.equal(bundle.playlist.username, 'u');
  assert.deepEqual(bundle.favourites, ['live|chan two']);
  assert.deepEqual(bundle.prefs.favourites, ['live|chan two']);
  const sum = sync.summary(bundle);
  assert.equal(sum.hasPlaylist, true);
  assert.equal(sum.sourceCount, 2);
  assert.equal(sum.hiddenCount, 3);
  assert.ok(sync.hasSources(bundle));
});

test('merge is last-write-wins and keeps phone-captured playlist', () => {
  const older = sync.buildBundle({
    updatedAt: '2026-12-26T10:00:00.000Z', originName: 'Phone',
    playlist: { playlistUrl: 'https://example.invalid/list.m3u',
      username: 'u', password: 'p' },
    sourceConfigs: [{ type: 'twitch', name: 'a', url: 'a' }],
  });
  const newerTv = sync.buildBundle({
    updatedAt: '2026-12-26T11:00:00.000Z', originName: 'TV',
    playlist: { providerBase: 'https://example.invalid',
      username: 'u', password: 'p' },
    sourceConfigs: [{ type: 'twitch', name: 'b', url: 'b' }],
    favourites: ['live|x'],
  });
  const merged = sync.mergeBundles(older, newerTv);
  assert.equal(merged.changed, true);
  assert.equal(merged.bundle.sourceConfigs[0].url, 'b');
  // TV bundle has no M3U URL; phone-captured playlist survives.
  assert.equal(merged.bundle.playlist.playlistUrl,
    'https://example.invalid/list.m3u');
  // Older/equal remote never replaces local (no echo loop).
  assert.equal(sync.mergeBundles(newerTv, older).changed, false);
  assert.equal(sync.mergeBundles(newerTv, newerTv).changed, false);
});

test('phone update: authoritative replaceTypes + customize fold-in', () => {
  let bundle = sync.applyPhoneUpdate(null, {
    sourceConfigs: [
      { type: 'youtube', name: 'A', url: 'https://youtube.com/channel/a' },
      { type: 'youtube', name: 'B', url: 'https://youtube.com/channel/b' },
    ],
  }, '2026-12-26T12:00:00.000Z');
  assert.equal(bundle.sourceConfigs.length, 2);
  bundle = sync.applyPhoneUpdate(bundle, {
    sourceConfigs: [
      { type: 'youtube', name: 'A', url: 'https://youtube.com/channel/a' }],
    replaceTypes: ['youtube'],
    prefs: { defaultCountry: 'PT', hiddenItems: ['live|gone'],
      favourites: ['live|keep'] },
  }, '2026-12-26T12:05:00.000Z');
  assert.equal(bundle.sourceConfigs.length, 1);
  assert.equal(bundle.prefs.defaultCountry, 'PT');
  assert.deepEqual(bundle.favourites, ['live|keep']);
  assert.equal(bundle.updatedAt, '2026-12-26T12:05:00.000Z');
});

test('hostile/empty bundles sanitize to null', () => {
  assert.equal(sync.sanitizeBundle(null), null);
  assert.equal(sync.sanitizeBundle({}), null);
  assert.equal(sync.sanitizeBundle({ sourceConfigs: 'nope' }), null);
  assert.equal(sync.buildBundle({}), null);
});
