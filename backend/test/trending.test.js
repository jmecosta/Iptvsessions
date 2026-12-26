'use strict';
// Blinded trending: server stores {epochId, token, days, total} only.
// Titles/groups never reach the backend; consent is server-enforced.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { TrendingService, EPOCH_MS } = require('../src/services/trending-service');
const { InMemoryTrendingRepository } = require('../src/repositories/in-memory-trending-repository');
const { buildServer } = require('../server');
const { mintSession, sessionFor } = require('./passwordless-helper');

const SECRET = 'test-trending-secret';
function makeService(nowRef) {
  const repo = new InMemoryTrendingRepository();
  const svc = new TrendingService({
    trendingRepository: repo, now: () => nowRef.t, secret: SECRET,
  });
  return { repo, svc };
}
// Client-side tokenization (mirrors the client protocol).
function tokenFor(svc, normalizedTitle) {
  return crypto.createHash('sha256')
    .update(svc.epochKey() + normalizedTitle).digest('hex');
}

test('epoch + epochKey: weekly epoch, HMAC of secret', () => {
  const nowRef = { t: Date.parse('2026-12-25T12:00:00Z') };
  const { svc } = makeService(nowRef);
  assert.equal(svc.epochId(), Math.floor(nowRef.t / EPOCH_MS));
  const expected = crypto.createHmac('sha256', SECRET)
    .update(`kanalisto-trending:${svc.epochId()}`).digest('hex');
  assert.equal(svc.epochKey(), expected);
  const out = svc.trending(10);
  assert.deepEqual(Object.keys(out).sort(),
    ['epochId', 'epochKey', 'threshold', 'trending']);
  assert.equal(out.threshold, 5);
  assert.deepEqual(out.trending, []);
});

test('consent required: default off is 403, title/group rejected', () => {
  const nowRef = { t: Date.parse('2026-12-25T12:00:00Z') };
  const { svc } = makeService(nowRef);
  const token = tokenFor(svc, 'finland one');
  assert.throws(() => svc.recordPlay({ epochId: svc.epochId(), token }, 'u1'),
    (e) => e.status === 403 && e.code === 'trending_consent_required');
  assert.throws(() => svc.recordPlay(
    { epochId: svc.epochId(), token, title: 'Finland One' }, 'u1', { consent: true }),
    /blinded token only/);
  assert.throws(() => svc.recordPlay(
    { epochId: svc.epochId(), token, group: 'Finland' }, 'u1', { consent: true }),
    /blinded token only/);
  assert.throws(() => svc.recordPlay(
    { epochId: svc.epochId(), token: 'not-hex' }, 'u1', { consent: true }),
    /64 hex/);
  assert.throws(() => svc.recordPlay(
    { epochId: svc.epochId() - 1, token }, 'u1', { consent: true }),
    /current trending epoch/);
  assert.throws(() => svc.recordPlay(
    { epochId: svc.epochId(), token, password: 'x' }, 'u1', { consent: true }),
    /blinded token only/);
});

test('threshold: only total>=5 published, no title/group/lastPlayedAt', () => {
  const nowRef = { t: Date.parse('2026-12-25T12:00:00Z') };
  const { repo, svc } = makeService(nowRef);
  const hit = tokenFor(svc, 'finland one');
  const miss = tokenFor(svc, 'sports one');
  for (let i = 0; i < 5; i++) {
    assert.equal(svc.recordPlay({ epochId: svc.epochId(), token: hit },
      `user:actor-${i}`, { consent: true }).counted, true);
  }
  for (let i = 0; i < 4; i++) {
    svc.recordPlay({ epochId: svc.epochId(), token: miss },
      `user:actor-${i}`, { consent: true });
  }
  const out = svc.trending(10);
  assert.equal(out.trending.length, 1);
  assert.deepEqual(out.trending[0], { token: hit, plays: 5, totalPlays: 5 });
  const stored = JSON.stringify(repo.snapshot());
  for (const banned of ['finland', 'sports', 'title', 'group', 'lastPlayedAt',
    'actor-', 'user:']) {
    assert.ok(!stored.includes(banned), `aggregate leaked ${banned}`);
  }
  for (const entry of repo.snapshot()) {
    assert.deepEqual(Object.keys(entry).sort(), ['days', 'epochId', 'token', 'total']);
  }
});

test('rate limit: same actor+token once per 10 min; hourly cap 429', () => {
  const nowRef = { t: Date.parse('2026-12-25T12:00:00Z') };
  const { svc } = makeService(nowRef);
  const token = tokenFor(svc, 'a');
  const play = (tok, actor = 'u1') => svc.recordPlay(
    { epochId: svc.epochId(), token: tok }, actor, { consent: true });
  assert.equal(play(token).counted, true);
  assert.equal(play(token).counted, false);
  nowRef.t += 11 * 60 * 1000;
  assert.equal(play(token).counted, true);
  for (let i = 0; i < 118; i++) play(tokenFor(svc, `t${i}`));
  assert.throws(() => play(tokenFor(svc, 'overflow')), (e) => e.status === 429);
});

test('decay within epoch + prune other epochs', () => {
  // Start at an epoch boundary so day indexes are deterministic.
  const epochStart = Math.floor(Date.parse('2026-12-25T12:00:00Z') / EPOCH_MS) * EPOCH_MS;
  const nowRef = { t: epochStart + 3600 * 1000 };
  const { repo, svc } = makeService(nowRef);
  const token = tokenFor(svc, 'old hit');
  for (let i = 0; i < 5; i++) {
    svc.recordPlay({ epochId: svc.epochId(), token }, `u${i}`, { consent: true });
  }
  nowRef.t += 3 * 24 * 3600 * 1000; // 3 days later, same epoch
  const decayed = svc.trending(10).trending[0];
  assert.equal(decayed.totalPlays, 5);
  assert.ok(Math.abs(decayed.plays - 5 * Math.pow(0.85, 3)) < 0.01,
    `decayed score ${decayed.plays}`);
  nowRef.t = epochStart + EPOCH_MS + 3600 * 1000; // next epoch
  assert.deepEqual(svc.trending(10).trending, []);
  assert.equal(repo.snapshot().length, 0); // other epoch pruned
});

test('HTTP: trending read needs session/device token; consent gates writes', async (t) => {
  const app = buildServer({ trendingSecret: SECRET });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  t.after(() => app.server.close());
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const call = async (method, path, body, token) => {
    const res = await fetch(base + path, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, json: await res.json().catch(() => ({})) };
  };
  assert.equal((await call('GET', '/trending')).status, 401);
  assert.equal((await call('GET', '/trending', null, 'bogus')).status, 401);
  const reg = mintSession(app, 'trend@example.fi');
  await require('./totp-helper').enableTotp(base, reg.json.token);
  const read = await call('GET', '/trending?limit=5', null, reg.json.token);
  assert.equal(read.status, 200);
  assert.equal(read.json.threshold, 5);
  assert.match(read.json.epochKey, /^[0-9a-f]{64}$/);
  const token = crypto.createHash('sha256')
    .update(read.json.epochKey + 'finland one').digest('hex');
  const body = { epochId: read.json.epochId, token };
  // Consent default off: session play is 403 until opted in.
  const denied = await call('POST', '/trending/play', body, reg.json.token);
  assert.equal(denied.status, 403);
  assert.equal(denied.json.errorCode, 'trending_consent_required');
  assert.equal((await call('PUT', '/auth/me/trending-consent',
    { enabled: true }, reg.json.token)).json.shareTrending, true);
  const play = await call('POST', '/trending/play', body, reg.json.token);
  assert.equal(play.status, 201);
  assert.equal(play.json.counted, true);
  // Title-shaped play is rejected even with consent.
  assert.equal((await call('POST', '/trending/play',
    { ...body, title: 'Finland One' }, reg.json.token)).status, 400);

  // Device token: read works for any device; play needs device consent.
  const pair = await call('POST', '/pairing', { deviceName: 'LG TV', platform: 'webos' });
  assert.equal((await call('GET', '/trending', null, pair.json.deviceToken)).status, 200);
  const tvDenied = await call('POST', `/devices/${pair.json.deviceId}/trending/play`,
    body, pair.json.deviceToken);
  assert.equal(tvDenied.status, 403);
  assert.equal((await call('PUT', `/devices/${pair.json.deviceId}/trending-consent`,
    { enabled: true }, pair.json.deviceToken)).json.shareTrending, true);
  const tvPlay = await call('POST', `/devices/${pair.json.deviceId}/trending/play`,
    body, pair.json.deviceToken);
  assert.equal(tvPlay.status, 201);
  // Below threshold: nothing published yet.
  const list = await call('GET', '/trending', null, reg.json.token);
  assert.deepEqual(list.json.trending, []);
  const stored = JSON.stringify(app.trendingRepository.snapshot());
  assert.ok(!stored.includes('trend@example.fi') && !stored.includes(pair.json.deviceId)
    && !stored.includes('finland'));
  // Export includes consent.
  const exp = await call('GET', '/auth/me/export', null, reg.json.token);
  assert.equal(exp.json.account.shareTrending, true);
  assert.equal(exp.json.catalogues, undefined);
});
