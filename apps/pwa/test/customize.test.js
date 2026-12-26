'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Country = require('../js/country');

const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const sw = fs.readFileSync(path.join(root, 'sw.js'), 'utf8');

test('country module: FI/UK/PT prefixes, flags, count order no FI override', () => {
  assert.equal(Country.detect({ group: 'FI: Yle' }), 'FI');
  assert.equal(Country.detect({ group: '|UK| Sport' }), 'GB');
  assert.equal(Country.detect({ name: '[PT] RTP' }), 'PT');
  assert.equal(Country.summarize([{ group: 'UK: a' }, { group: 'UK: b' }, { group: 'FI: c' }])[0].code, 'GB');
});

test('customize card: countries/groups/favourites sync to TV preferences', () => {
  for (const id of ['customizeCard', 'customCountries', 'customGroups',
    'customFavSearch', 'hideOtherCountries', 'saveCustomizeBtn', 'countryChips']) {
    assert.ok(html.includes(`id="${id}"`), id);
  }
  // Summary/favourite search derive from the local snapshot; prefs
  // travel encrypted to the TV (no backend catalogue metadata).
  assert.ok(!html.includes('/catalogue'));
  assert.ok(html.includes('customSummary={countries:snapshotCountries'));
  assert.ok(html.includes('qtoks.every(t=>(c._search||"").includes(t))'),
    'App search filters the local snapshot');
  assert.ok(html.includes('/preferences'));
  assert.ok(html.includes('encryptedPreferences'));
  assert.ok(html.includes('js/country.js?v=2026.12.26.85'));
  assert.ok(sw.includes('country.js'));
  assert.ok(html.includes('Kanalisto build 2026.12.26.85'));
});

test('TV restore + country + overscan guards (webOS 0.6.5)', () => {
  const tvRoot = path.join(root, '..', 'webos');
  const app = fs.readFileSync(path.join(tvRoot, 'js/app.js'), 'utf8');
  const css = fs.readFileSync(path.join(tvRoot, 'css/style.css'), 'utf8');
  const index = fs.readFileSync(path.join(tvRoot, 'index.html'), 'utf8');
  const appinfo = JSON.parse(fs.readFileSync(path.join(tvRoot, 'appinfo.json'), 'utf8'));
  assert.equal(appinfo.version, '0.6.91');
  assert.ok(index.includes('id="countryBtn"'));
  assert.ok(index.includes('js/country.js'));
  // Restore from service store before pairing; backend restart keeps browse.
  assert.ok(app.includes('fetchServiceCataloguePages'));
  assert.ok(app.includes('getCredentials'));
  assert.ok(app.includes('lostDeviceFailures'));
  assert.ok(app.includes('list.length<=2000')); // no 40k stringify freeze
  assert.ok(app.includes('pollPreferences'));
  assert.ok(app.includes('renderCountries'));
  assert.ok(css.includes('padding:2.2vh 3.6vw'));
  assert.ok(css.includes('width:78vw'));
});

test('0.6.5 customize topics + kind chips guards', () => {
  const fs = require('node:fs'); const path = require('node:path');
  const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
  for (const needle of ['kindChips', 'topicChips', 'customTopics',
    'defaultCountry', 'hiddenTopics', 'topicOrder', 'countryBadge',
    'js/topics.js']) assert.ok(html.includes(needle), needle);
  // Clean rows: checkbox left (not global width:100%), name, count
  // pill, segmented chevron reorder, dimmed when hidden
  assert.ok(html.includes('.customMain input[type="checkbox"]{width:22px'));
  assert.ok(html.includes('class="customMain"'));
  assert.ok(html.includes('customCount'));
  assert.ok(html.includes('customMoveButtons("topic"'));
  assert.ok(html.includes('customMoveButtons("country"'));
  assert.ok(!html.includes('aria-label="Move up">↑'));
});

test('0.6.7 customize select all/none, search, sticky save, icon', () => {
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  for (const id of ['customCountrySearch', 'customTopicSearch',
    'countrySelectAll', 'countrySelectNone', 'topicSelectAll',
    'topicSelectNone', 'groupSelectAll', 'groupSelectNone']) {
    assert.ok(html.includes('id="' + id + '"'), id);
  }
  assert.match(html, /customSaveBar\{position:sticky/);
  assert.match(html, /favicon-32\.png/);
  assert.match(html, /apple-touch-icon\.png/);
  const man = JSON.parse(fs.readFileSync(
    path.join(root, 'manifest.webmanifest'), 'utf8'));
  assert.ok(man.icons.some((i) => i.purpose === 'maskable' &&
    i.src.includes('icon-maskable-512')));
  const gen = fs.readFileSync(path.join(root, '..', '..', 'backend/scripts/generate-icons.js'), 'utf8');
  assert.match(gen, /supersampl/);
  assert.doesNotMatch(gen, /require\('\.\/icon-source'\)/);
  assert.match(gen, /largeIcon/);
  assert.match(gen, /mipmap-xxxhdpi/);
});

test('customize providers/authors bulk hide, select all/none filtered', () => {
  for (const id of ['customProviders', 'customAuthors',
    'customProviderSearch', 'customAuthorSearch',
    'providerSelectAll', 'providerSelectNone',
    'authorSelectAll', 'authorSelectNone',
    'topicSelectAll', 'topicSelectNone']) {
    assert.ok(html.includes(`id="${id}"`), id);
  }
  assert.ok(html.includes('hiddenProviders'));
  assert.ok(html.includes('hiddenAuthors'));
  assert.ok(html.includes('function deriveProviders()'));
  assert.ok(html.includes('function deriveAuthors()'));
  assert.ok(html.includes('filteredAuthors().forEach(a=>hidden.add(a.key))'));
  /* Author/provider names are catalogue metadata: encrypted prefs
     relay only, never the backend sync subset. */
  const subset = html.slice(html.indexOf('function syncPrefsSubset'),
    html.indexOf('async function pushSyncPreferences'));
  assert.ok(!subset.includes('hiddenAuthors'));
  assert.ok(!subset.includes('hiddenProviders'));
  assert.ok(!subset.includes('hiddenItems'));
  /* TV honours the same bulk-hide prefs. */
  const tv = fs.readFileSync(path.join(root, '..', 'webos', 'js', 'app.js'), 'utf8');
  assert.ok(tv.includes('prefs.hiddenProviders'));
  assert.ok(tv.includes('prefs.hiddenAuthors'));
  /* All feeds, reachable: Sources tab (renamed from Playlist),
     Customize button there, providers/authors derived from the
     full snapshot rows, author metadata preserved, every
     non-playlist provider in Channels/authors/groups. */
  assert.ok(html.includes('data-tab="playlist"><span>☰</span>Sources'));
  assert.ok(html.includes('id="gotoCustomizeBtn"'));
  assert.ok(html.includes('Customize what shows — all providers'));
  assert.ok(html.includes('function customizeRows()'));
  assert.ok(html.includes('out.author=String(c.author)'));
  assert.ok(html.includes('providerOf(c)!=="playlist"'));
  assert.ok(tv.includes("providerOf(c)!=='playlist'"));
  assert.ok(html.includes('t0==="sources"?"playlist":t0'));
});
