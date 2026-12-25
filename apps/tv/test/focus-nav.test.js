'use strict';
/* TV spatial navigation: simulated D-pad key sequences against the pure
   FocusModel, plus static guards (search is a button, hero Play initial). */
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { FocusModel } = require('../../webos/js/focus-nav.js');

const repo = path.join(__dirname, '..', '..', '..');
function rows() {
  return [
    { id: 'header', items: ['nav-browse', 'nav-pair', 'nav-settings'] },
    { id: 'toolbar', items: ['searchBtn', 'chip-All', 'chip-Finland', 'chip-Sports'] },
    { id: 'hero', items: ['heroPlay', 'heroFav'] },
    { id: 'rail-0', items: ['rail-0-0', 'rail-0-1', 'rail-0-2', 'rail-0-3'] },
    { id: 'rail-1', items: ['rail-1-0', 'rail-1-1'] },
  ];
}
function press(model, keys) {
  return keys.map((k) => model.move(k));
}

// Initial focus is hero Play; down goes to cards, up returns to hero
// (the reported trap: cards down, then up landed on chips and stuck).
{
  const m = new FocusModel();
  m.setRows(rows());
  assert.equal(m.focus('heroPlay'), 'heroPlay');
  assert.deepEqual(press(m, ['down', 'right', 'right', 'down']),
    ['rail-0-0', 'rail-0-1', 'rail-0-2', 'rail-1-1']);
  // Up restores remembered card, then hero, then toolbar, then header.
  assert.deepEqual(press(m, ['up', 'up', 'up', 'up']),
    ['rail-0-2', 'heroPlay', 'searchBtn', 'nav-browse']);
  assert.equal(m.move('up'), 'nav-browse'); // clamped at top
}

// Chips reachable right from search; focus memory per row.
{
  const m = new FocusModel();
  m.setRows(rows());
  m.focus('searchBtn');
  assert.deepEqual(press(m, ['right', 'right']), ['chip-All', 'chip-Finland']);
  assert.equal(m.move('down'), 'heroFav'); // index clamped into hero row
  assert.equal(m.move('up'), 'chip-Finland'); // remembered chip, not search
  assert.deepEqual(press(m, ['left', 'left', 'left']),
    ['chip-All', 'searchBtn', 'searchBtn']); // clamped, no wrap
  assert.equal(m.move('down'), 'heroFav'); // hero memory retained
  assert.equal(m.move('left'), 'heroPlay');
  assert.deepEqual(press(m, ['right', 'right']), ['heroFav', 'heroFav']);
}

// Re-render (trending refresh / chip select) preserves focus by id;
// vanished focus falls back to remembered row item, never search input.
{
  const m = new FocusModel();
  m.setRows(rows());
  m.focus('rail-0-2');
  m.setRows(rows());
  assert.equal(m.current(), 'rail-0-2');
  const shrunk = rows();
  shrunk[3].items = ['rail-0-0', 'rail-0-1'];
  m.setRows(shrunk);
  assert.ok(m.current());
  assert.notEqual(m.current(), 'search');
}

// Results grid rows: down/up move between visual rows predictably.
{
  const m = new FocusModel();
  m.setRows([
    { id: 'toolbar', items: ['searchBtn', 'chip-All'] },
    { id: 'results-0', items: ['result-0', 'result-1', 'result-2', 'result-3', 'result-4'] },
    { id: 'results-1', items: ['result-5', 'result-6', 'result-7'] },
  ]);
  m.focus('result-3');
  assert.equal(m.move('down'), 'result-7'); // clamped to short row
  assert.equal(m.move('up'), 'result-3');   // remembered
  assert.equal(m.move('up'), 'searchBtn'); // toolbar memory
}

// Static guards for both TV apps.
for (const app of ['webos', 'tizen']) {
  const html = fs.readFileSync(path.join(repo, 'apps', app, 'index.html'), 'utf8');
  const js = fs.readFileSync(path.join(repo, 'apps', app, 'js', 'app.js'), 'utf8');
  assert.match(html, /id="searchBtn"[^>]*data-nav-row="toolbar"/, app + ' search button');
  assert.doesNotMatch(html, /<input[^>]*class="[^"]*focusable[^"]*"[^>]*placeholder="Search/,
    app + ' search input must not be focusable');
  assert.match(html, /js\/focus-nav\.js/, app + ' loads focus manager');
  assert.match(js, /heroPlay/, app + ' hero focus');
  assert.doesNotMatch(js, /querySelector\('#view-'\+name\+' \.focusable'\)/,
    app + ' no first-focusable autofocus');
  assert.match(js, /searchEditing/, app + ' explicit search editing state');
}
// Shared module stays verbatim between platforms.
assert.equal(
  fs.readFileSync(path.join(repo, 'apps/webos/js/focus-nav.js'), 'utf8'),
  fs.readFileSync(path.join(repo, 'apps/tizen/js/focus-nav.js'), 'utf8'));
assert.equal(
  fs.readFileSync(path.join(repo, 'apps/webos/js/poster.js'), 'utf8'),
  fs.readFileSync(path.join(repo, 'apps/tizen/js/poster.js'), 'utf8'));

console.log('focus-nav: all pass');

// Left icon rail (sidenav column): up/down inside, right into content,
// left from first content item back to rail, content up/down skips rail.
{
  const m = new FocusModel();
  m.setRows([
    { id: 'sidenav', items: ['side-home', 'side-live', 'side-movies', 'side-series', 'side-search', 'side-settings'] },
    { id: 'toolbar', items: ['countryBtn', 'searchBtn'] },
    { id: 'hero', items: ['heroPlay', 'heroFav'] },
    { id: 'rail-0', items: ['rail-0-0', 'rail-0-1'] },
  ]);
  m.focus('heroPlay');
  assert.equal(m.move('left'), 'side-home'); // first content item -> rail
  assert.deepEqual(press(m, ['down', 'down', 'up']),
    ['side-live', 'side-movies', 'side-live']);
  assert.equal(m.move('right'), 'heroPlay'); // remembered content
  assert.equal(m.move('up'), 'countryBtn');  // toolbar, rail skipped
  assert.equal(m.move('up'), 'countryBtn');  // clamped, not into rail
  assert.equal(m.move('left'), 'side-live'); // remembered rail item
  assert.equal(m.move('left'), 'side-live'); // clamped
}
// Redesign guards: icon rail, compact country selector, one group row.
{
  const html = fs.readFileSync(path.join(repo, 'apps/webos/index.html'), 'utf8');
  const css = fs.readFileSync(path.join(repo, 'apps/webos/css/style.css'), 'utf8');
  const js = fs.readFileSync(path.join(repo, 'apps/webos/js/app.js'), 'utf8');
  for (const sec of ['home', 'live', 'movies', 'series', 'search', 'settings'])
    assert.match(html, new RegExp('data-section="' + sec + '"'), sec);
  assert.match(html, /id="countryBtn"/);
  assert.match(html, /id="countryRow" class="countryRow hidden"/);
  assert.doesNotMatch(html, /id="countries"/); // chip wall gone
  assert.match(css, /\.sideNav\{position:fixed/);
  assert.match(css, /\.groups\{[^}]*flex-wrap:nowrap/);
  assert.match(css, /\.countryRow\{[^}]*flex-wrap:nowrap/);
  assert.match(js, /prepareStream/); // proxy-first playback
  assert.match(js, /getStreamDiagnostics/);
}
console.log('sidenav + redesign: all pass');
