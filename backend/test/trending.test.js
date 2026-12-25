'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { TrendingService, normalizeTitle, trendingKey } = require('../src/services/trending-service');
const { InMemoryTrendingRepository } = require('../src/repositories/in-memory-trending-repository');
const { Catalogue } = require('../src/catalogue');
const { buildServer } = require('../server');

function makeService(nowRef) {
  const repo = new InMemoryTrendingRepository();
  const svc = new TrendingService({ trendingRepository: repo, now: () => nowRef.t });
  return { repo, svc };
}

test('normalizeTitle folds quality tags and punctuation', () => {
  assert.equal(normalizeTitle('Finland One HD'), 'finland one');
  assert.equal(normalizeTitle('FINLAND ONE [FHD]'), 'finland one');
  assert.equal(normalizeTitle('Movie: Part 2 (2024) 4K'), 'movie part 2');
});

test('aggregation: variants merge, counts shared, no identity stored', () => {
  const nowRef = { t: Date.parse('2026-12-25T12:00:00Z') };
  const { repo, svc } = makeService(nowRef);
  svc.recordPlay({ title: 'Finland One HD', group: 'Finland' }, 'user:alice-secret-id');
  svc.recordPlay({ title: 'finland one', group: 'Finland' }, 'device:tv-secret-id');
  svc.recordPlay({ title: 'Sports One', group: 'Sports' }, 'user:alice-secret-id');
  const list = svc.trending(10);
  assert.equal(list.length, 2);
  assert.equal(list[0].group, 'Finland');
  assert.equal(list[0].totalPlays, 2);
  const stored = JSON.stringify(repo.snapshot());
  for (const secret of ['alice-secret-id', 'tv-secret-id', 'user:', 'device:']) {
    assert.ok(!stored.includes(secret), `aggregate leaked ${secret}`);
  }
});

test('privacy: credential fields and URL-shaped titles rejected', () => {
  const { svc } = makeService({ t: Date.now() });
  assert.throws(() => svc.recordPlay({ title: 'X', group: 'G', password: 'p' }, 'u1'), /Credential field/);
  assert.throws(() => svc.recordPlay({ title: 'https://provider.invalid/live/u/p/1.m3u8', group: 'G' }, 'u1'), /plain label/);
  assert.throws(() => svc.recordPlay({ title: 'X', group: 'www.provider.invalid' }, 'u1'), /plain label/);
  assert.throws(() => svc.recordPlay({ title: '  ', group: 'G' }, 'u1'), /needs a title/);
});

test('rate limit: same actor+title once per 10 min; hourly cap 429', () => {
  const nowRef = { t: Date.parse('2026-12-25T12:00:00Z') };
  const { svc } = makeService(nowRef);
  assert.equal(svc.recordPlay({ title: 'A', group: 'G' }, 'u1').counted, true);
  assert.equal(svc.recordPlay({ title: 'A HD', group: 'G' }, 'u1').counted, false);
  nowRef.t += 11 * 60 * 1000;
  assert.equal(svc.recordPlay({ title: 'A', group: 'G' }, 'u1').counted, true);
  for (let i = 0; i < 118; i++) svc.recordPlay({ title: `T${i}`, group: 'G' }, 'u1');
  assert.throws(() => svc.recordPlay({ title: 'overflow', group: 'G' }, 'u1'),
    (e) => e.status === 429);
});

test('decay + window: old plays expire after 7 days', () => {
  const nowRef = { t: Date.parse('2026-12-25T12:00:00Z') };
  const { svc } = makeService(nowRef);
  svc.recordPlay({ title: 'Old Hit', group: 'Movies' }, 'u1');
  nowRef.t += 3 * 24 * 3600 * 1000;
  const decayed = svc.trending(10)[0];
  assert.ok(decayed.plays < 1 && decayed.plays > 0.5, `decayed score ${decayed.plays}`);
  nowRef.t += 5 * 24 * 3600 * 1000;
  assert.equal(svc.trending(10).length, 0);
});

test('logo: only path template stored, host dropped, reconstructable', () => {
  const cat = Catalogue.fromMetadata('c1', 'Mine', [{
    name: 'Finland One', group: 'Finland', tvgId: 'fi1',
    streamUrlTemplate: '/live/{username}/{password}/1.m3u8',
    logoPathTemplate: '/logos/fi1.png',
  }], '', 'user1');
  const page = cat.listChannels({});
  assert.equal(page.channels[0].logoPathTemplate, '/logos/fi1.png');
  assert.ok(!JSON.stringify(page).includes('provider'));
  // Raw M3U ingest: full logo URL reduced to path template, host gone.
  const raw = Catalogue.fromM3U('c2', 'Raw',
    '#EXTM3U\n#EXTINF:-1 tvg-logo="https://provider.invalid/logos/a.png" group-title="Finland",Finland One\nhttps://provider.invalid/live/fake-user/fake-pass/1.m3u8\n');
  const stored = JSON.stringify(raw.listChannels({}));
  assert.ok(stored.includes('/logos/a.png'));
  for (const secret of ['provider.invalid', 'fake-user', 'fake-pass']) {
    assert.ok(!stored.includes(secret), `catalogue leaked ${secret}`);
  }
  // Host-bearing logo template rejected.
  assert.throws(() => Catalogue.fromMetadata('c3', 'Bad', [{
    name: 'X', group: 'G', streamUrlTemplate: '/live/{username}/{password}/1.m3u8',
    logoPathTemplate: 'https://provider.invalid/logo.png',
  }], '', 'user1'), /path template/);
});

test('HTTP: trending write needs auth, read is aggregate-only', async (t) => {
  const { server, trendingRepository } = buildServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, path, body, token) => {
    const res = await fetch(base + path, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, json: await res.json().catch(() => ({})) };
  };
  assert.equal((await call('POST', '/trending/play', { title: 'A', group: 'G' })).status, 401);
  const reg = await call('POST', '/auth/register', { email: 'trend@example.fi', password: 'long-password-1' });
  await require('./totp-helper').enableTotp(base, reg.json.token);
  const play = await call('POST', '/trending/play', { title: 'Finland One HD', group: 'Finland' }, reg.json.token);
  assert.equal(play.status, 201);
  assert.equal(play.json.counted, true);
  const pair = await call('POST', '/pairing', { deviceName: 'LG TV', platform: 'webos' });
  const tvPlay = await call('POST', `/devices/${pair.json.deviceId}/trending/play`,
    { title: 'finland one', group: 'Finland' }, pair.json.deviceToken);
  assert.equal(tvPlay.status, 201);
  const list = await call('GET', '/trending?limit=5');
  assert.equal(list.status, 200);
  assert.equal(list.json.trending[0].totalPlays, 2);
  const stored = JSON.stringify(trendingRepository.snapshot());
  assert.ok(!stored.includes('trend@example.fi') && !stored.includes(pair.json.deviceId));
});

test('RTP 1 HD + RTP1 across groups combine into one trending entry', () => {
  assert.equal(trendingKey('RTP 1 HD'), trendingKey('RTP1'));
  assert.equal(trendingKey('PT: RTP 1 FHD'), 'rtp1');
  assert.equal(trendingKey('DAZN HD 1'), trendingKey('DAZN 1'));
  assert.equal(trendingKey('DAZN RAW 1'), trendingKey('DAZN 1'));
  const nowRef = { t: Date.parse('2026-12-25T12:00:00Z') };
  const { svc } = makeService(nowRef);
  svc.recordPlay({ title: 'RTP 1 HD', group: 'PT Portugal' }, 'u1');
  svc.recordPlay({ title: 'RTP1', group: 'Vodafone' }, 'u2');
  svc.recordPlay({ title: 'RTP 1', group: 'Generalistas' }, 'u3');
  const list = svc.trending(10);
  assert.equal(list.length, 1);
  assert.equal(list[0].totalPlays, 3);
  assert.equal(list[0].title, 'RTP 1');
});
