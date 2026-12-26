'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..', '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

// Advertising/demo surfaces must never show real channels, movies, series,
// logos/artwork, playlist providers, or competing player apps. Functional
// sign-in provider names in the PWA are not advertising and are not scanned
// for here; channel/content/provider brands are.
const BANNED = [
  'DAZN', 'Sport TV', 'RTP', 'SIC', 'TVI', 'Benfica', 'CANAL 11', 'Yle',
  'Netflix', 'HBO', 'Disney', 'Prime Video', 'Sky Sports', 'BBC', 'CNN',
  'ESPN', 'Eurosport', 'Vodafone', 'SmartOne', 'Smart IPTV', 'SS IPTV',
  'IBO Player', 'IPTV Smarters', 'TiviMate', 'Dune: Part', 'After Life',
];

function assertNoBanned(label, text) {
  for (const brand of BANNED) {
    assert.equal(text.includes(brand), false, `${label} must not mention ${brand}`);
  }
}

test('landing and PWA advertising use fake generic data only', () => {
  const landing = read('web/landing/index.html');
  const pwa = read('apps/pwa/index.html');
  assertNoBanned('landing', landing);
  assertNoBanned('PWA', pwa);
  assert.match(landing, /No channels included/);
  assert.match(landing, /invented generic channels/i);
  assert.match(landing, /class="demo-poster"/);
  assert.match(landing, /no real channels, logos, posters, faces/);
  assert.match(landing, /rights to use/i);
  assert.match(pwa, /32 invented examples/);
  assert.match(pwa, /YouTube · example|sample-data\.js/);
  assert.match(pwa, /invented generic placeholders/);
  assert.doesNotMatch(landing, /shared between users|stored encrypted|guide data are loaded/i);
});

test('tester advertising drafts contain no real brands or provider claims', () => {
  const doc = read('docs/tester-recruitment.md');
  const drafts = doc.slice(doc.indexOf('## Draft 1'), doc.indexOf('## 7-day plan'));
  assertNoBanned('tester drafts', drafts);
  assert.match(doc, /all sample\/advertising channel, movie, and series data must be invented and generic/i);
  assert.match(drafts, /invented generic placeholders/);
  assert.match(drafts, /rights to use|oikeus käyttää/i);
});

test('all bundled sample catalogues are generic example.com data', () => {
  // Zero backend catalogue metadata: no sample catalogue on the server.
  assert.equal(fs.existsSync(path.join(root, 'backend/sample.m3u')), false);
  for (const rel of [
    'apps/webos/js/sample-data.js',
    'apps/tizen/js/sample-data.js',
    'apps/pwa/js/sample-data.js',
  ]) {
    const text = read(rel);
    assertNoBanned(rel, text);
    assert.match(text, /example\.com/);
    assert.match(text, /\.fake/);
    assert.doesNotMatch(text, /tvg-logo="https?:\/\/(?!example\.com)/);
  }
  const legal = read('docs/LEGAL.md');
  assert.match(legal, /All sample\/advertising channel, movie, and series data must be fake and\s+generic/);
  assert.match(legal, /never capture a real catalogue for marketing/i);
});

test('privacy wording: local-only, ephemeral relay, opt-in, account inventory', () => {
  const privacy = read('PRIVACY.md');
  const landing = read('web/landing/index.html');
  const pwa = read('apps/pwa/index.html');
  for (const text of [privacy, landing]) {
    assert.match(text, /Local-only media processing|Local-only media processing, by design/);
    assert.match(text, /Ephemeral QR pairing/);
    assert.match(text, /opt-in/i);
    assert.match(text, /blinded weekly token|blinded rotating tokens/i);
    assert.match(text, /Paddle/);
    assert.match(text, /privacy@yourdomain\.com/);
  }
  // Accurate account-data inventory, not a blanket "we store nothing".
  assert.match(privacy, /Account data we do keep/);
  assert.match(privacy, /email lookup HMAC hash/);
  assert.match(privacy, /paired TV name/);
  assert.match(privacy, /Paddle customer\/subscription IDs/);
  assert.match(privacy, /identity is not stored with\s+the aggregate/);
  assert.doesNotMatch(privacy, /future billing is hosted checkout/);
  assert.match(landing, /Account data we do keep/);
  assert.match(pwa, /id="privacyCard"/);
});
