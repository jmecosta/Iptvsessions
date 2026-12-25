'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parseM3U, templatizeStreamUrl, injectCredentials } = require('../src/parser');
const { Catalogue } = require('../src/catalogue');
const { generatePlaylist } = require('../src/playlist');

const SAMPLE = `#EXTM3U
#EXTINF:-1 tvg-id="finland-one.fake" tvg-logo="https://example.com/finland-one.png" group-title="Finland",Finland One
https://example.com/live/alice/secret1/finland-one.m3u8
#EXTINF:-1 tvg-id="trans.fake" group-title="Sports",Transsport HD
https://example.com/live/alice/secret1/transsport.m3u8
#EXTINF:-1 tvg-id="trans.fake" group-title="Sports",Transsport HD duplicate
https://example.com/live/alice/secret1/transsport2.m3u8
#EXTINF:-1 group-title="Sports",Top Sports
https://example.com/get.php?username=alice&password=secret1&stream=42
`;

test('parser extracts name, group, tvg-id, logo, URL', () => {
  const channels = parseM3U(SAMPLE);
  assert.equal(channels.length, 4);
  assert.equal(channels[0].name, 'Finland One');
  assert.equal(channels[0].group, 'Finland');
  assert.equal(channels[0].tvgId, 'finland-one.fake');
  assert.equal(channels[0].logo, 'https://example.com/finland-one.png');
  assert.match(channels[0].streamUrl, /finland-one\.m3u8$/);
});

test('catalogue deduplicates by tvg-id', () => {
  const cat = Catalogue.fromM3U('t', 'Test', SAMPLE);
  assert.equal(cat.channels.length, 3);
  assert.equal(cat.stats.duplicatesRemoved, 1);
  assert.deepEqual(cat.listGroups().map((g) => g.name).sort(), ['Finland', 'Sports']);
});

test('shared catalogue never stores real credentials', () => {
  const cat = Catalogue.fromM3U('t', 'Test', SAMPLE);
  const stored = JSON.stringify(cat.channels);
  assert.ok(!stored.includes('alice'), 'username must not be stored');
  assert.ok(!stored.includes('secret1'), 'password must not be stored');
  assert.ok(!stored.includes('example.com'), 'provider hostname must not be stored');
  assert.ok(stored.includes('/live/{username}/{password}/'));
  assert.match(cat.providerHash, /^[a-f0-9]{64}$/);
});

test('templatize + inject round-trip', () => {
  const tpl = templatizeStreamUrl('https://example.com/live/bob/hunter2/ch1.m3u8');
  assert.equal(tpl, 'https://example.com/live/{username}/{password}/ch1.m3u8');
  assert.equal(
    injectCredentials(tpl, { username: 'carol', password: 'p@ss word' }),
    'https://example.com/live/carol/p%40ss%20word/ch1.m3u8'
  );
});

test('search ranks exact/prefix above substring and filters by group', () => {
  const cat = Catalogue.fromM3U('t', 'Test', SAMPLE);
  assert.equal(cat.search({ q: 'finland' })[0].name, 'Finland One');
  assert.equal(cat.search({ q: 'sport' })[0].name, 'Top Sports'); // token prefix beats substring in Sports One
  assert.equal(cat.search({ q: 'port' }).length, 2); // substring search still finds both
  assert.equal(cat.search({ group: 'Finland' }).length, 1);
  assert.equal(cat.search({ q: 'finland', group: 'Sports' }).length, 0);
});

test('searchPage pages with total/offset for phone browse', () => {
  const cat = Catalogue.fromM3U('t', 'Test', SAMPLE);
  const page1 = cat.searchPage({ limit: 2, offset: 0 });
  const page2 = cat.searchPage({ limit: 2, offset: 2 });
  assert.equal(page1.total, cat.channels.length);
  assert.equal(page1.results.length, 2);
  assert.equal(page2.offset, 2);
  assert.notEqual(page1.results[0].name, page2.results[0].name);
  assert.deepEqual(cat.search({ limit: 2 }), page1.results);
});

test('filtered playlist is small and injects per-user credentials', () => {
  const cat = Catalogue.fromM3U('t', 'Test', SAMPLE);
  const channels = cat.select({ group: 'Sports' });
  const m3u = generatePlaylist(channels, { username: 'dave', password: 'pw123' });
  assert.ok(m3u.startsWith('#EXTM3U'));
  assert.equal((m3u.match(/#EXTINF/g) || []).length, 2);
  assert.ok(m3u.includes('/live/dave/pw123/transsport.m3u8'));
  assert.ok(m3u.includes('username=dave&password=pw123'));
  // Backend path (no credentials): placeholders kept, nothing filled in.
  const bare = generatePlaylist(channels, {});
  assert.ok(bare.includes('/live/{username}/{password}/transsport.m3u8'));
  assert.ok(!bare.includes('dave'));
  assert.ok(!m3u.includes('alice'));
  assert.ok(!m3u.includes('Finland One'));
});
