'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..', '..', '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const Display = require('../../webos/js/channel-display.js');
const Index = require('../../webos/js/catalogue-index.js');

function indexWith(rows) {
  const idx = Index.create({ display: Display });
  idx.addRaw(rows);
  return idx;
}
const movie = (name, group) => ({
  name, kind: 'movie', group: group || 'Drama',
  streamUrlTemplate: '/movie/{username}/{password}/1.mkv',
});
const series = (name) => ({
  name, kind: 'series', group: 'Drama',
  streamUrlTemplate: '/series/{username}/{password}/1.mkv',
});
const names = (list) => list.map((c) => c.displayName);

test('0.6.39 Movies default: latest year first, then title A-Z', () => {
  const idx = indexWith([
    movie('Old Harbour (1998)'),
    movie('Zebra Crossing (2026)'),
    movie('Alpha Tide (2026)'),
    movie('Middle Road (2024)'),
    movie('Undated Reel'),
    movie('Beta Tide (2026)'),
  ]);
  const out = idx.query('movies|All|All|', '', () => true, { kind: 'movies' });
  assert.deepEqual(names(out), [
    'Alpha Tide (2026)', 'Beta Tide (2026)', 'Zebra Crossing (2026)',
    'Middle Road (2024)', 'Old Harbour (1998)', 'Undated Reel',
  ]);
});

test('0.6.39 Series default: latest year first, genre filter keeps it', () => {
  const idx = indexWith([
    series('Harbour Lights (2019)'),
    series('New Shore (2026)'),
    series('Last Ferry (2025)'),
  ]);
  const out = idx.query('series|All|Drama|', '',
    (c) => c.group === 'Drama', { kind: 'series' });
  assert.deepEqual(names(out), [
    'New Shore (2026)', 'Last Ferry (2025)', 'Harbour Lights (2019)',
  ]);
});

test('0.6.39 typed search keeps relevance, not latest-first', () => {
  const idx = indexWith([
    movie('Tide (2026)'),
    movie('Tide Runner (1990)'),
    movie('The Tide (2025)'),
  ]);
  const out = idx.query('movies|All|All|tide', 'tide', () => true, null);
  /* Exact title beats prefix beats substring, whatever the year. */
  assert.equal(out[0].displayName, 'Tide (2026)');
  assert.equal(out[1].displayName, 'Tide Runner (1990)');
  assert.equal(out[2].displayName, 'The Tide (2025)');
});

test('0.6.39 yearOf: parenthesised year beats year inside title', () => {
  assert.equal(Index.yearOf({ name: '1917 (2019)' }), 2019);
  assert.equal(Index.yearOf({ displayName: 'New Shore (2026)' }), 2026);
  assert.equal(Index.yearOf({ name: 'EN - Harbour 2024 HD' }), 2024);
  assert.equal(Index.yearOf({ name: 'Undated Reel' }), 0);
  /* Provider date fields are ignored: title year only. */
  assert.equal(Index.yearOf({ name: 'Reel', year: 2023 }), 0);
  assert.equal(Index.yearOf({ name: 'Reel (2024)', year: 2046,
    releaseYear: 2046 }), 2024);
});

test('0.6.39 Live default order untouched by latest sort', () => {
  const idx = indexWith([
    { name: 'PT: News One', kind: 'live', country: 'PT', group: 'News',
      streamUrlTemplate: '/live/{username}/{password}/1.m3u8' },
    { name: 'PT: Sport One', kind: 'live', country: 'PT', group: 'Sports',
      streamUrlTemplate: '/live/{username}/{password}/2.m3u8' },
  ]);
  const out = idx.query('live|PT|All|', '', () => true,
    { kind: 'live', country: 'PT' });
  assert.deepEqual(names(out), ['News One', 'Sport One']);
  const app = read('apps/webos/js/app.js');
  assert.match(app, /isVodSection\(\)\|\|section==='videos'\)\?\{kind:section\}/);
  assert.match(app, /sortRecentFirst\(filtered\.slice\(\)\)/);
});

test('version 0.6.52', () => {
  assert.equal(JSON.parse(read('apps/webos/appinfo.json')).version, '0.6.75');
});

test('0.6.43 future years never categorise as latest', () => {
  const cap = new Date().getFullYear() + 1;
  assert.equal(Index.yearOf({ name: 'Future Reel (2046)' }), 0);
  assert.equal(Index.yearOf({ name: 'Future Reel 2046' }), 0);
  assert.equal(Index.yearOf({ name: `Next Reel (${cap})` }), cap);
  assert.equal(Index.yearOf({ name: `Too Soon (${cap + 1})` }), 0);
  /* Year inside the title is not the release year. */
  assert.equal(Index.yearOf({ name: 'Blade Runner 2049 (2017)' }), 2017);
  assert.equal(Index.yearOf({ name: '2046 (2004)' }), 2004);
  assert.equal(Index.yearOf({ name: 'Harbour [2025]' }), 2025);
  /* Stale cached displayName with bogus year: variant title wins. */
  assert.equal(Index.yearOf({ displayName: 'Blade Runner (2049)',
    name: 'Blade Runner 2049 (2017)',
    variants: [{ name: 'Blade Runner 2049 (2017)' }] }), 2017);
  const idx = indexWith([
    movie('Future Reel (2046)'),
    movie('New Shore (2026)'),
    movie('Blade Runner 2049 (2017)'),
    movie('Middle Road (2024)'),
  ]);
  const out = idx.query('movies|All|All|', '', () => true, { kind: 'movies' });
  assert.deepEqual(names(out), [
    'New Shore (2026)', 'Middle Road (2024)',
    'Blade Runner 2049 (2017)', 'Future Reel',
  ]);
});

test('0.6.43 display names keep title years, drop bogus release years', () => {
  const display = (name) => Display.dedupe([movie(name)])[0].displayName;
  assert.equal(display('Blade Runner 2049 (2017)'),
    'Blade Runner 2049 (2017)');
  assert.equal(display('1917 (2019)'), '1917 (2019)');
  assert.equal(display('2046 (2004)'), '2046 (2004)');
  assert.equal(display('Future Reel (2046)'), 'Future Reel');
  assert.equal(display('EN - Harbour 2024 HD'), 'Harbour (2024)');
  assert.equal(Display.vodYear('Future Reel (2046)'), 0);
  /* Remakes stay separate; bogus future year does not split/merge. */
  assert.notEqual(Display.baseKey(movie('Harbour (2024)')),
    Display.baseKey(movie('Harbour (2046)')));
  assert.notEqual(Display.baseKey(movie('Blade Runner 2049 (2017)')),
    Display.baseKey(movie('Blade Runner (2017)')));
});
