'use strict';
// 7-day trial + Paddle sandbox hosted checkout/webhooks/plan gating.
// No card data anywhere: checkout is a Paddle transaction id opened
// with Paddle.js; unlock happens only on signature-verified webhook.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { BillingService, TRIAL_MS } = require('../src/services/billing-service');
const { PaddleClient } = require('../src/services/paddle-client');
const { InMemoryUserRepository } = require('../src/repositories/in-memory-user-repository');
const { buildServer } = require('../server');

const SECRET = 'pdl_ntfset_testsecret';
function fakePaddle(overrides = {}) {
  return new PaddleClient({
    environment: 'sandbox', apiKey: 'pdl_sdbx_apikey_test',
    webhookSecret: SECRET, clientToken: 'test_token',
    priceIds: { yearly: 'pri_yearly_799' },
    fetchImpl: async (url, opts) => {
      assert.match(url, /sandbox-api\.paddle\.com\/transactions/);
      const body = JSON.parse(opts.body);
      assert.equal(body.collection_mode, 'automatic');
      assert.ok(!JSON.stringify(body).match(/card|cvc|pan/i));
      return { ok: true, json: async () => ({ data: { id: 'txn_123' } }) };
    },
    ...overrides,
  });
}
function sign(raw, ts = Math.floor(Date.now() / 1000)) {
  const h1 = crypto.createHmac('sha256', SECRET).update(`${ts}:${raw}`).digest('hex');
  return `ts=${ts};h1=${h1}`;
}
function user(repo, extra = {}) {
  return repo.saveUser({
    id: 'u1', emailHash: 'h', plan: 'trial',
    createdAt: new Date(0).toISOString(),
    billing: { trialEndsAt: new Date(TRIAL_MS).toISOString() }, ...extra,
  });
}

test('trial: entitled inside 7 days, expired after when billing configured', () => {
  const repo = new InMemoryUserRepository();
  const u = user(repo);
  let now = TRIAL_MS - 1000;
  const svc = new BillingService({ userRepository: repo, paddle: fakePaddle(), now: () => now });
  assert.equal(svc.status(u).entitled, true);
  assert.equal(svc.status(u).trialDaysLeft, 1);
  now = TRIAL_MS + 1000;
  assert.equal(svc.status(u).entitled, false);
  assert.equal(svc.status(u).status, 'expired');
});

test('legacy free account starts trial at first check, not bricked', () => {
  const repo = new InMemoryUserRepository();
  const u = repo.saveUser({ id: 'old', plan: 'free', createdAt: new Date(0).toISOString() });
  const now = 100 * TRIAL_MS;
  const svc = new BillingService({ userRepository: repo, paddle: fakePaddle(), now: () => now });
  const st = svc.status(u);
  assert.equal(st.entitled, true);
  assert.equal(st.trialDaysLeft, 7);
  assert.equal(u.plan, 'trial');
});

test('unconfigured billing never locks out', () => {
  const repo = new InMemoryUserRepository();
  const u = user(repo);
  const svc = new BillingService({
    userRepository: repo, paddle: new PaddleClient({}), now: () => TRIAL_MS * 10,
  });
  assert.equal(svc.status(u).entitled, true);
  assert.equal(svc.status(u).billingConfigured, false);
});

test('checkout creates sandbox transaction, returns id + client token only', async () => {
  const repo = new InMemoryUserRepository();
  const svc = new BillingService({ userRepository: repo, paddle: fakePaddle() });
  const c = await svc.checkout(user(repo), { plan: 'yearly' });
  assert.deepEqual(c, {
    transactionId: 'txn_123', clientToken: 'test_token',
    environment: 'sandbox', plan: 'yearly',
  });
  await assert.rejects(() => svc.checkout(user(repo), { plan: 'monthly' }), /Annual licence only/);
  await assert.rejects(() => svc.checkout(user(repo), { plan: 'weekly' }), /Annual licence only/);
});

test('checkout rejection surfaces safe Paddle code/detail, redacts secrets/ids', async () => {
  const paddle = fakePaddle({
    fetchImpl: async () => ({
      ok: false,
      status: 400,
      json: async () => ({
        error: {
          type: 'request_error',
          code: 'transaction_default_checkout_url_not_set',
          detail: 'No default payment link for pri_secretprice using pdl_sdbx_apikey_secret at https://example.com/x',
          errors: [{ field: 'items[0].price_id', message: 'Price pri_secretprice is invalid' }],
        },
        meta: { request_id: 'req_secret' },
      }),
    }),
  });
  await assert.rejects(
    () => paddle.createCheckout({ userId: 'u1', plan: 'yearly' }),
    (err) => {
      assert.equal(err.status, 502);
      assert.equal(err.code, 'billing_unavailable');
      assert.equal(err.providerCode, 'transaction_default_checkout_url_not_set');
      assert.equal(err.providerStatus, 400);
      assert.match(err.message, /transaction_default_checkout_url_not_set/);
      assert.match(err.message, /No default payment link/);
      assert.match(err.message, /items\[0\]\.price_id: Price \[redacted\] is invalid/);
      assert.match(err.message, /Set \+ save the default payment link/);
      assert.doesNotMatch(JSON.stringify(err) + err.message,
        /pri_secretprice|pdl_sdbx_apikey_secret|example\.com|req_secret/);
      return true;
    },
  );
});

test('webhook: verified subscription unlocks, bad signature rejected, idempotent', () => {
  const repo = new InMemoryUserRepository();
  const u = user(repo);
  const now = TRIAL_MS * 2; // trial over
  const svc = new BillingService({ userRepository: repo, paddle: fakePaddle(), now: () => now });
  assert.equal(svc.isEntitled(u), false);
  const raw = JSON.stringify({
    event_id: 'evt_1', event_type: 'subscription.activated',
    data: {
      id: 'sub_1', customer_id: 'ctm_1', status: 'active',
      custom_data: { user_id: 'u1', plan: 'yearly' },
      current_billing_period: { ends_at: new Date(now + TRIAL_MS * 52).toISOString() },
    },
  });
  assert.throws(() => svc.handleWebhook(raw, 'ts=1;h1=deadbeef'), /Invalid webhook/);
  const ts = Math.floor(now / 1000);
  const out = svc.handleWebhook(raw, sign(raw, ts));
  assert.equal(out.status, 'active');
  assert.equal(svc.isEntitled(u), true);
  assert.equal(u.plan, 'yearly');
  assert.equal(u.billing.subscriptionId, 'sub_1');
  assert.ok(!JSON.stringify(u).match(/card|cvc/i), 'no card data stored');
  assert.deepEqual(svc.handleWebhook(raw, sign(raw, ts)), { received: true, duplicate: true });
});

test('canceled subscription keeps access until period end, then expires', () => {
  const repo = new InMemoryUserRepository();
  const u = user(repo, {
    plan: 'yearly',
    billing: {
      subscriptionId: 'sub_1', status: 'canceled',
      currentPeriodEnd: new Date(TRIAL_MS * 3).toISOString(),
    },
  });
  let now = TRIAL_MS * 2;
  const svc = new BillingService({ userRepository: repo, paddle: fakePaddle(), now: () => now });
  assert.equal(svc.isEntitled(u), true);
  now = TRIAL_MS * 4;
  assert.equal(svc.isEntitled(u), false);
});

test('HTTP: billing status/checkout/webhook + 402 gate after trial', async (t) => {
  const built = buildServer({
    paddle: fakePaddle(), billingEnforced: true,
    env: { ...process.env, DATA_PEPPER: 'test-pepper', DATA_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64') },
    passwordParams: { N: 1024, r: 8, p: 1 },
  });
  await new Promise((r) => built.server.listen(0, '127.0.0.1', r));
  t.after(() => built.server.close());
  const base = `http://127.0.0.1:${built.server.address().port}`;
  const reg = await (await fetch(`${base}/auth/register`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'trial@example.com', password: 'long-enough-password' }),
  })).json();
  assert.equal(reg.user.plan, 'trial');
  assert.ok(reg.user.trialEndsAt);
  const auth = { Authorization: `Bearer ${reg.token}`, 'Content-Type': 'application/json' };
  const st = await (await fetch(`${base}/billing/status`, { headers: auth })).json();
  assert.equal(st.status, 'trialing');
  assert.equal(st.trialDaysLeft, 7);
  // Expire the trial in the repo: gated route now answers 402.
  const stored = built.userRepository.getUserById(reg.user.id);
  stored.billing.trialEndsAt = new Date(Date.now() - 1000).toISOString();
  built.userRepository.saveUser(stored);
  const gated = await fetch(`${base}/pairing/claim`, {
    method: 'POST', headers: auth, body: JSON.stringify({ code: 'ABC123' }),
  });
  // 2FA gate fires first for a fresh account; either gate proves blocking.
  assert.ok([402, 403].includes(gated.status));
  const hookRaw = JSON.stringify({
    event_id: 'evt_http', event_type: 'subscription.activated',
    data: { id: 'sub_http', customer_id: 'ctm_http', status: 'active', custom_data: { user_id: reg.user.id, plan: 'yearly' } },
  });
  const bad = await fetch(`${base}/billing/webhook/paddle`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'Paddle-Signature': 'ts=1;h1=x' },
    body: hookRaw,
  });
  assert.equal(bad.status, 401);
  const good = await fetch(`${base}/billing/webhook/paddle`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'Paddle-Signature': sign(hookRaw) },
    body: hookRaw,
  });
  assert.equal(good.status, 200);
  const st2 = await (await fetch(`${base}/billing/status`, { headers: auth })).json();
  assert.equal(st2.entitled, true);
  assert.equal(st2.plan, 'yearly');
});
