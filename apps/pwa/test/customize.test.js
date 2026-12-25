'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Country = require('../js/country');

const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const sw = fs.readFileSync(path.join(root, 'sw.js'), 'utf8');

test('country module: FI/UK/PT prefixes, flags, Finland first', () => {
  assert.equal(Country.detect({ group: 'FI: Yle' }), 'FI');
  assert.equal(Country.detect({ group: '|UK| Sport' }), 'GB');
  assert.equal(Country.detect({ name: '[PT] RTP' }), 'PT');
  assert.equal(Country.summarize([{ group: 'UK: a' }, { group: 'FI: b' }])[0].code, 'FI');
});

test('customize card: countries/groups/favourites sync to TV preferences', () => {
  for (const id of ['customizeCard', 'customCountries', 'customGroups',
    'customFavSearch', 'hideOtherCountries', 'saveCustomizeBtn', 'countryChips']) {
    assert.ok(html.includes(`id="${id}"`), id);
  }
  assert.ok(html.includes('/catalogue/summary'));
  assert.ok(html.includes('/catalogue/search?q='));
  assert.ok(html.includes('/preferences'));
  assert.ok(html.includes('js/country.js?v=2026.12.25.18'));
  assert.ok(sw.includes('country.js'));
  assert.ok(html.includes('Kanalisto build 2026.12.25.18'));
});

test('TV restore + country + overscan guards (webOS 0.6.5)', () => {
  const tvRoot = path.join(root, '..', 'webos');
  const app = fs.readFileSync(path.join(tvRoot, 'js/app.js'), 'utf8');
  const css = fs.readFileSync(path.join(tvRoot, 'css/style.css'), 'utf8');
  const index = fs.readFileSync(path.join(tvRoot, 'index.html'), 'utf8');
  const appinfo = JSON.parse(fs.readFileSync(path.join(tvRoot, 'appinfo.json'), 'utf8'));
  assert.equal(appinfo.version, '0.6.6');
  assert.ok(index.includes('id="countryBtn"'));
  assert.ok(index.includes('js/country.js'));
  // Restore from service store before pairing; backend restart keeps browse.
  assert.ok(app.includes('fetchServiceCataloguePages'));
  assert.ok(app.includes('getCredentials'));
  assert.ok(app.includes('keepBrowsing'));
  assert.ok(app.includes('json.length<1500000'));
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
});
