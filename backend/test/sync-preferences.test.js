'use strict';
/* Sync preferences: backend stores ONLY the allowlisted
   country/topic/order subset (no titles/favourites/groups/credentials),
   duplicates live on phone/TVs, last-write-wins, restore via account
   or paired-device token, export + delete cascade. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildServer } = require('../server');
const { enableTotp } = require('./totp-helper');
const {
  SyncPreferencesService, sanitizeSyncPreferences,
} = require('../src/services/sync-preferences-service');
const {
  InMemorySyncPreferencesRepository,
} = require('../src/repositories/in-memory-sync-preferences-repository');

const PT = {
  defaultCountry: 'PT', visibleCountries: ['PT'], countryOrder: ['PT', 'FI'],
  hideOtherCountries: true, hiddenTopics: ['Kids'],
  topicOrder: ['Sports', 'Movies', 'News'],
};

test('sanitizer: allowlist only, codes/topics validated, deduped', () => {
  assert.deepEqual(sanitizeSyncPreferences(PT), PT);
  assert.equal(sanitizeSyncPreferences({ defaultCountry: 'pt' }).defaultCountry, 'PT');
  assert.deepEqual(sanitizeSyncPreferences({}).visibleCountries, null);
  for (const bad of [
    { favourites: ['Fake One'] }, { hiddenGroups: ['PT: Sport'] },
    { groupOrder: [] }, { title: 'Fake One' }, { username: 'x' },
    { password: 'x' }, { playlistUrl: 'https://example.invalid/x' },
    { defaultCountry: 'Portugal' }, { visibleCountries: ['PT', 'evil'] },
    { hiddenTopics: ['PT: Sport'] }, { topicOrder: ['Fake One'] },
    { countryOrder: 'PT' },
  ]) {
    assert.throws(() => sanitizeSyncPreferences(bad), /not accepted|must be/);
  }
});

test('service: last-write-wins, stale local duplicate cannot clobber', () => {
  let now = Date.parse('2026-12-26T10:00:00Z');
  const svc = new SyncPreferencesService({
    syncPreferencesRepository: new InMemorySyncPreferencesRepository(),
    now: () => now,
  });
  assert.deepEqual(svc.get('u1'), { preferences: null, updatedAt: null });
  const first = svc.put('u1', { preferences: PT, updatedAt: '2026-12-26T09:00:00Z' });
  assert.equal(first.applied, true);
  const stale = svc.put('u1', {
    preferences: { ...PT, defaultCountry: 'FI' },
    updatedAt: '2026-12-26T08:00:00Z',
  });
  assert.equal(stale.applied, false);
  assert.equal(stale.preferences.defaultCountry, 'PT');
  now = Date.parse('2026-12-26T11:00:00Z');
  const newer = svc.put('u1', {
    preferences: { ...PT, defaultCountry: 'FI', visibleCountries: ['FI'] },
    updatedAt: '2026-12-26T10:30:00Z',
  });
  assert.equal(newer.applied, true);
  assert.equal(svc.get('u1').preferences.defaultCountry, 'FI');
  assert.throws(() => svc.put('u1', { preferences: PT, favourites: [] }),
    /not accepted/);
  assert.equal(svc.deleteForOwner('u1'), 1);
  assert.deepEqual(svc.get('u1'), { preferences: null, updatedAt: null });
});

test('routes: account + device sync, restore, export, delete cascade', async (t) => {
  const app = buildServer({ passwordParams: { N: 1024, r: 8, p: 1 } });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  t.after(() => app.server.close());
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const call = async (method, path, body, token) => {
    const res = await fetch(base + path, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, json: await res.json().catch(() => ({})) };
  };
  const reg = await call('POST', '/auth/register',
    { email: 'sync@example.fi', password: 'long-password-1' });
  const token = reg.json.token;
  await enableTotp(base, token);

  assert.deepEqual(
    (await call('GET', '/auth/me/sync-preferences', null, token)).json,
    { preferences: null, updatedAt: null });
  assert.equal((await call('GET', '/auth/me/sync-preferences')).status, 401);
  // Titles/favourites/credentials never accepted.
  for (const bad of [{ favourites: ['Fake One'] }, { hiddenGroups: ['G'] },
    { password: 'x' }]) {
    assert.equal((await call('PUT', '/auth/me/sync-preferences',
      { preferences: { ...PT, ...bad } }, token)).status, 400);
  }
  const put = await call('PUT', '/auth/me/sync-preferences',
    { preferences: PT }, token);
  assert.equal(put.status, 200);
  assert.equal(put.json.applied, true);
  assert.deepEqual(put.json.preferences, PT);

  // Paired TV reads the same record with its device token (restore
  // after reinstall/re-pair) and can push its local duplicate back.
  const pairing = await call('POST', '/pairing', {
    deviceName: 'LG TV', platform: 'webos',
    publicKeyJwk: { kty: 'EC', crv: 'P-256', x: 'TV_X', y: 'TV_Y' },
  });
  const { deviceId, deviceToken, pairingCode } = pairing.json;
  assert.equal((await call('GET', `/devices/${deviceId}/sync-preferences`,
    null, deviceToken)).status, 404, 'unpaired TV has no account prefs');
  await call('POST', '/pairing/claim', { code: pairingCode }, token);
  const tvGet = await call('GET', `/devices/${deviceId}/sync-preferences`,
    null, deviceToken);
  assert.equal(tvGet.status, 200);
  assert.deepEqual(tvGet.json.preferences, PT);
  assert.equal((await call('PUT', `/devices/${deviceId}/sync-preferences`,
    { preferences: { ...PT, hiddenTopics: ['Kids', 'Music'] } },
    deviceToken)).status, 200);
  const phoneGet = await call('GET', '/auth/me/sync-preferences', null, token);
  assert.deepEqual(phoneGet.json.preferences.hiddenTopics, ['Kids', 'Music']);

  // Stored JSON carries only the subset.
  const stored = JSON.stringify(app.syncPreferencesRepository.snapshot());
  for (const banned of ['favourites', 'hiddenGroups', 'Fake One', 'password']) {
    assert.ok(!stored.includes(banned), `stored leaked ${banned}`);
  }
  // Export includes sync preferences in full.
  const exp = await call('GET', '/auth/me/export', null, token);
  assert.deepEqual(exp.json.syncPreferences.preferences.defaultCountry, 'PT');
  // Delete cascades.
  assert.equal((await call('DELETE', '/auth/me',
    { password: 'long-password-1' }, token)).status, 200);
  assert.equal(app.syncPreferencesRepository.snapshot().length, 0);
});
