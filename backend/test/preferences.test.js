'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Country = require('../src/country');
const { Catalogue } = require('../src/catalogue');
const { PreferencesService, sanitize } = require('../src/services/preferences-service');
const { InMemoryPreferencesRepository } = require('../src/repositories/in-memory-preferences-repository');
const { buildServer } = require('../server');

test('country detection: prefixes, brackets, names, flags, count order', () => {
  assert.equal(Country.detect({ group: 'FI: Yle' }), 'FI');
  assert.equal(Country.detect({ group: '|UK| Sports' }), 'GB');
  assert.equal(Country.detect({ name: '[PT] RTP' }), 'PT');
  assert.equal(Country.detect({ group: 'Suomi' }), 'FI');
  assert.equal(Country.detect({ group: 'USA News' }), 'US');
  assert.equal(Country.detect({ group: 'Movies' }), null);
  assert.equal(Country.flag('FI'), '🇫🇮');
  const summary = Country.summarize([
    { group: 'UK: a' }, { group: 'UK: b' }, { group: 'FI: c' }, { group: 'Movies' },
  ]);
  assert.equal(summary[0].code, 'GB'); // count order, no FI-first override
  assert.equal(summary[summary.length - 1].code, 'OTHER');
});

test('catalogue annotates country, summary + country search filter', () => {
  const cat = Catalogue.fromMetadata('c1', 'Mine', [
    { name: 'Yle One', group: 'FI: General', streamUrlTemplate: '/live/{username}/{password}/1.ts' },
    { name: 'BBC One', group: 'UK: General', streamUrlTemplate: '/live/{username}/{password}/2.ts' },
  ], 'a'.repeat(64), 'user1');
  assert.equal(cat.channels[0].country, 'FI');
  assert.equal(cat.listCountries()[0].flag, '🇫🇮');
  assert.equal(cat.search({ q: 'one', country: 'GB' })[0].name, 'BBC One');
  assert.equal(cat.listChannels({}).channels[0].countryName, 'Finland');
});

test('preferences sanitize: caps, dedupe, no credentials', () => {
  const prefs = sanitize({
    visibleCountries: ['fi', 'FI', 'uk'], countryOrder: ['fi'],
    hiddenGroups: ['FI: Adult', 'FI: Adult'], hideOtherCountries: true,
    defaultCountry: 'fi', favourites: ['abc'],
  });
  assert.deepEqual(prefs.visibleCountries, ['FI']); // hideOther = default only
  assert.deepEqual(prefs.hiddenGroups, ['FI: Adult']);
  assert.equal(prefs.defaultCountry, 'FI');
  assert.throws(() => sanitize({ password: 'x' }), /Credential field/);
  const svc = new PreferencesService({ preferencesRepository: new InMemoryPreferencesRepository() });
  assert.equal(svc.get('d1').preferences.defaultCountry, null); // no invented FI
  svc.update('d1', prefs);
  assert.equal(svc.get('d1').preferences.hideOtherCountries, true);
});

test('HTTP preferences + summary/search are owner/device scoped', async (t) => {
  const app = buildServer();
  await new Promise((r) => app.server.listen(0, r));
  t.after(() => app.server.close());
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const call = async (path, opts = {}, token) => {
    const res = await fetch(base + path, {
      ...opts,
      headers: { 'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    });
    return { status: res.status, body: await res.json().catch(() => ({})) };
  };
  const reg = await call('/auth/register', { method: 'POST',
    body: JSON.stringify({ email: 'a@example.fi', password: 'long-password-1' }) });
  const token = reg.body.token || reg.body.sessionToken;
  assert.ok(token, JSON.stringify(reg.body));
  await require('./totp-helper').enableTotp(base, token);
  const pairing = await call('/pairing', { method: 'POST',
    body: JSON.stringify({ deviceName: 'LG TV', platform: 'webos' }) });
  const claim = await call('/pairing/claim', { method: 'POST',
    body: JSON.stringify({ code: pairing.body.pairingCode }) }, token);
  assert.equal(claim.status, 200, JSON.stringify(claim.body));
  const deviceId = pairing.body.deviceId;
  const deviceToken = pairing.body.deviceToken;
  const catalogue = app.catalogueService.addFromMetadata('Mine', [
    { name: 'Yle One', group: 'FI: General', streamUrlTemplate: '/live/{username}/{password}/1.ts' },
  ], 'b'.repeat(64), reg.body.user.id);
  const device = app.deviceRepository.getDevice(deviceId);
  device.catalogueId = catalogue.id;
  app.deviceRepository.saveDevice(device);

  const summary = await call(`/devices/${deviceId}/catalogue/summary`, {}, token);
  assert.equal(summary.status, 200);
  assert.equal(summary.body.countries[0].code, 'FI');
  const search = await call(`/devices/${deviceId}/catalogue/search?q=yle&country=FI`, {}, token);
  assert.equal(search.body.results[0].name, 'Yle One');

  const put = await call(`/devices/${deviceId}/preferences`, { method: 'PUT',
    body: JSON.stringify({ preferences: { visibleCountries: ['FI'],
      hideOtherCountries: true, favourites: ['x'] } }) }, token);
  assert.equal(put.status, 200, JSON.stringify(put.body));
  const got = await call(`/devices/${deviceId}/preferences`, {}, deviceToken);
  assert.deepEqual(got.body.preferences.visibleCountries, ['FI']);
  const anon = await call(`/devices/${deviceId}/preferences`);
  assert.equal(anon.status, 401);
});

test('preferences are account-level across duplicate devices', () => {
  const svc = new PreferencesService({ preferencesRepository: new InMemoryPreferencesRepository() });
  svc.update('stale-tv', { visibleCountries: ['PT'], hideOtherCountries: true, defaultCountry: 'PT' }, ['stale-tv', 'real-tv']);
  // Real TV polling its own record sees Portugal, not defaults/FI.
  assert.equal(svc.get('real-tv', ['stale-tv']).preferences.defaultCountry, 'PT');
  // Even without propagation, newest sibling record wins on GET.
  const svc2 = new PreferencesService({ preferencesRepository: new InMemoryPreferencesRepository() });
  svc2.update('stale-tv', { visibleCountries: ['PT'], defaultCountry: 'PT' });
  assert.equal(svc2.get('real-tv', ['stale-tv']).preferences.defaultCountry, 'PT');
  assert.equal(sanitize({}).defaultCountry, null);
  assert.equal(sanitize({ hideOtherCountries: true }).hideOtherCountries, false);
});

test('preferences canonical account record: new TV inherits PT, self-heals', () => {
  const repo = new InMemoryPreferencesRepository();
  const svc = new PreferencesService({ preferencesRepository: repo });
  // Phone saves PT-only via any device: canonical account record written.
  const saved = svc.update('stale-tv',
    { visibleCountries: ['PT'], hideOtherCountries: true, defaultCountry: 'PT' },
    ['stale-tv'], 'user-1');
  assert.equal(saved.source, 'account');
  assert.ok(repo.get('account:user-1'));
  // Brand-new TV device (no device record, no siblings known) inherits.
  const got = svc.get('brand-new-tv', [], 'user-1');
  assert.equal(got.preferences.defaultCountry, 'PT');
  assert.deepEqual(got.preferences.visibleCountries, ['PT']);
  assert.equal(got.source, 'account');
  assert.ok(got.version);
  // Legacy device-only record backfills the account record on GET.
  const repo2 = new InMemoryPreferencesRepository();
  const svc2 = new PreferencesService({ preferencesRepository: repo2 });
  svc2.update('old-tv', { visibleCountries: ['PT'], defaultCountry: 'PT' });
  const healed = svc2.get('new-tv', ['old-tv'], 'user-2');
  assert.equal(healed.preferences.defaultCountry, 'PT');
  assert.equal(healed.source, 'account-backfilled');
  assert.ok(repo2.get('account:user-2'));
});
