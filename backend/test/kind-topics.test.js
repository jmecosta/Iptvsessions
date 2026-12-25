const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Catalogue } = require('../src/catalogue');
const Topics = require('../src/topics');
const { sanitize } = require('../src/services/preferences-service');

test('0.6.5 catalogue kind/topic: FI country does not hide movies/series', () => {
  const cat = Catalogue.fromMetadata('c1', 'Mine', [
    { name: 'Finland One', group: 'FI: YLE', streamUrlTemplate: '/live/{username}/{password}/1.m3u8', logoPathTemplate: '' },
    { name: 'Movie One (2024)', group: 'Action', kind: 'movie', streamUrlTemplate: '/movie/{username}/{password}/9.mkv', logoPathTemplate: '' },
    { name: 'Series One', group: 'Drama', kind: 'series', streamUrlTemplate: '/series/{username}/{password}/7.mp4', logoPathTemplate: '' },
    { name: 'Sports One', group: 'FI: URHEILU', streamUrlTemplate: '/live/{username}/{password}/2.m3u8', logoPathTemplate: '' },
  ], '', 'user1');
  assert.deepEqual(cat.summary().kindCounts, { live: 2, movie: 1, series: 1 });
  assert.equal(cat.searchPage({ country: 'FI', kind: 'movie' }).total, 1);
  assert.equal(cat.searchPage({ country: 'FI' }).total, 4);
  assert.equal(cat.searchPage({ topic: 'Sports' }).total, 1);
  assert.ok(cat.listTopics().some((t) => t.name === 'Movies' && t.count === 1));
  assert.equal(Topics.topicOf({ group: 'Lasten', name: 'x' }), 'Kids');
  const prefs = sanitize({ hiddenTopics: ['News', 'Bogus'], topicOrder: ['Sports', 'News'] });
  assert.deepEqual(prefs.hiddenTopics, ['News']);
  assert.deepEqual(prefs.topicOrder, ['Sports', 'News']);
});
