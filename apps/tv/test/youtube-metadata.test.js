/* YouTube thumbnails/metadata + search (0.6.84): real feed shape
   puts media:content (watch page) before media:thumbnail; taking
   the first url= made every card an initials tile. Fake data only. */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const S = require('../../webos/js/sources.js');
const Poster = require('../../webos/js/poster.js');
const Snap = require('../../webos/js/catalogue-snapshot.js');

const FEED = '<feed><entry><id>yt:video:abc123XYZ</id>' +
  '<yt:videoId>abc123XYZ</yt:videoId><title>Fake Drive</title>' +
  '<link rel="alternate" href="https://www.youtube.com/watch?v=abc123XYZ"/>' +
  '<author><name>Fake Creator</name></author>' +
  '<published>2026-12-20T10:00:00+00:00</published>' +
  '<media:group><media:title>Fake Drive</media:title>' +
  '<media:content url="https://www.youtube.com/v/abc123XYZ?version=3" ' +
  'type="text/html" width="640" height="390"/>' +
  '<media:thumbnail url="https://i.ytimg.com/vi/abc123XYZ/hqdefault.jpg" ' +
  'width="480" height="360"/>' +
  '<media:description>A fake drive.</media:description>' +
  '<media:community><media:statistics views="12345"/>' +
  '</media:community></media:group></entry>' +
  '<entry><yt:videoId>def456XYZ</yt:videoId><title>Older Fake</title>' +
  '<author><name>Fake Creator</name></author>' +
  '<published>2026-12-01T10:00:00+00:00</published></entry></feed>';

test('youtube feed: thumbnail, author, date, views; newest first', () => {
  const rows = S.parseYoutubeFeed(S.normalizeConfig(
    { type: 'youtube', url: 'UCabcdefghijkl', name: 'YT' }), FEED);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].logo,
    'https://i.ytimg.com/vi/abc123XYZ/hqdefault.jpg');
  assert.equal(rows[0].author, 'Fake Creator');
  assert.equal(rows[0].group, 'Fake Creator');
  assert.equal(rows[0].views, 12345);
  assert.equal(rows[0].publishedAt, Date.parse('2026-12-20T10:00:00Z'));
  assert.equal(rows[0].description, 'A fake drive.');
  /* No thumbnail element: canonical ytimg fallback, never initials. */
  assert.equal(rows[1].logo,
    'https://i.ytimg.com/vi/def456XYZ/hqdefault.jpg');
});

test('poster repairs persisted pre-0.6.84 youtube logo', () => {
  const url = Poster.logoUrl({ name: 'Fake', kind: 'video',
    logo: 'https://www.youtube.com/v/abc123XYZ?version=3',
    embedUrl: 'https://www.youtube.com/embed/abc123XYZ?autoplay=1' }, {});
  assert.equal(url, 'https://i.ytimg.com/vi/abc123XYZ/hqdefault.jpg');
});

test('snapshot slim row carries video metadata in ciphertext', () => {
  const row = Snap.slimRow({ name: 'Fake Drive', group: 'Fake Creator',
    kind: 'video', sourceType: 'youtube', author: 'Fake Creator',
    publishedAt: 123, views: 45, duration: 67,
    logo: 'https://i.ytimg.com/vi/abc123XYZ/hqdefault.jpg' }, {});
  assert.equal(row.author, 'Fake Creator');
  assert.equal(row.publishedAt, 123);
  assert.equal(row.views, 45);
  assert.equal(row.duration, 67);
  assert.equal(row.logo.includes('ytimg'), true);
});

test('search indexes author/source, token-AND; organize prefs wired', () => {
  const root = path.join(__dirname, '..', '..', '..');
  const idx = fs.readFileSync(
    path.join(root, 'apps/webos/js/catalogue-index.js'), 'utf8');
  assert.match(idx, /c\.author/);
  assert.match(idx, /c\.sourceType/);
  assert.match(idx, /qtoks/);
  const app = fs.readFileSync(
    path.join(root, 'apps/webos/js/app.js'), 'utf8');
  assert.match(app, /hiddenItems/);
  assert.match(app, /relativeAge/);
  const pwa = fs.readFileSync(
    path.join(root, 'apps/pwa/index.html'), 'utf8');
  assert.match(pwa, /Your content/);
  assert.match(pwa, /data-org-hide/);
  assert.match(pwa, /data-fav-up/);
  assert.match(pwa, /c\.author/);
  /* Favourites/hidden titles never in backend sync subset. */
  assert.equal(/hiddenItems/.test(
    pwa.slice(pwa.indexOf('function syncPrefsSubset'),
      pwa.indexOf('function syncPrefsSubset') + 900)), false);
});
