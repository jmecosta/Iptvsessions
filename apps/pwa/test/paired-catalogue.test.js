'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');

test('paired catalogue replaces demo after login + pairing', () => {
  assert.ok(html.includes('loadPairedCatalogue'));
  assert.ok(html.includes('/catalogue/summary'));
  assert.ok(html.includes('catalogueMode="paired"'));
  assert.ok(html.includes('Your TV catalogue'));
  // showRemote (login/pair path) triggers the load; account TV adopted
  assert.ok(html.includes('if(session && paired){ loadPairedCatalogue();'));
  assert.ok(html.includes('if(!paired && data.devices.length)'));
});

test('browse/search is server-paged with country/group, load-more', () => {
  assert.ok(html.includes('/catalogue/search?"+params.toString()'));
  assert.ok(html.includes('offset:String(serverOffset)'));
  assert.ok(html.includes('params.set("country",activeCountry)'));
  assert.ok(html.includes('params.set("group",activeGroup)'));
  assert.ok(html.includes('id="loadMoreBtn"'));
  assert.ok(html.includes('serverTotal'));
});

test('demo only when no paired catalogue, clearly labelled', () => {
  assert.ok(html.includes('DEMO catalogue'));
  assert.ok(html.includes('no playlist yet'));
  assert.ok(html.includes('id="sourceBanner"'));
});

test('combined channels with quality variants in App + Remote', () => {
  assert.ok(html.includes('channels=setChannels(serverRaw)'));
  assert.ok(html.includes('remoteChannels=setChannels((data.results||[]).map(toPhoneChannel))'));
  assert.ok(html.includes('data-quality'));
  assert.ok(html.includes('KanalistoDisplay.selectVariant(c,idx)'));
  assert.ok(html.includes('qualities'));
});

test('PWA build bumped', () => {
  assert.ok(html.includes('Kanalisto build 2026.12.25.16'));
});

test('email UI hidden until mailer configured', () => {
  assert.ok(html.includes('id="resendVerifyBtn"'));
  assert.ok(html.includes('class="btn secondary hidden" id="resendVerifyBtn"'));
  assert.ok(html.includes('class="btn secondary hidden" id="totpResetEmailBtn"'));
  assert.ok(html.includes('mailerEnabled = !!data.mailerEnabled'));
  assert.ok(html.includes('$("totpResetEmailBtn").classList.toggle("hidden", !mailerEnabled)'));
});
