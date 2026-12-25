'use strict';
// Single responsibility: trial + subscription entitlement and Paddle
// webhook application. Stores ONLY processor/customer/subscription
// IDs, plan, status, period end (docs/PAYMENTS.md) — never card data.
//
// Entitlement: 7-day trial from signup (legacy accounts: 7 days from
// first check, so existing users are not bricked), then an active /
// trialing Paddle subscription, or a paid period that has not ended
// (cancelled-but-paid-up keeps access until period end).
// Gating is enforced only when billing is configured (or
// BILLING_ENFORCED=1): until Paddle approval + env keys exist, nobody
// is locked out with no way to pay.
const { assertNoCardData } = require('../validation');

const TRIAL_MS = 7 * 24 * 60 * 60 * 1000;
const ACTIVE_STATUSES = new Set(['active', 'trialing', 'past_due']);

function httpError(status, message, code) {
  return Object.assign(new Error(message), { status, code });
}

class BillingService {
  constructor({ userRepository, paddle, now = () => Date.now(), audit = null, enforced = null } = {}) {
    if (!userRepository) throw new Error('BillingService requires a userRepository');
    this.users = userRepository;
    this.paddle = paddle;
    this.now = now;
    this.audit = audit;
    this.enforcedOverride = enforced;
  }

  get enforced() {
    if (this.enforcedOverride !== null && this.enforcedOverride !== undefined) {
      return !!this.enforcedOverride;
    }
    return !!(this.paddle && this.paddle.configured);
  }

  /* Ensure trial fields exist; returns the (possibly updated) user.
     New accounts get trialEndsAt at creation (auth-service); legacy
     free accounts start their 7 days at first billing check. */
  ensureTrial(user) {
    if (!user) return user;
    if (!user.billing) user.billing = {};
    if (!user.billing.trialEndsAt && !user.billing.subscriptionId) {
      const created = Date.parse(user.createdAt || '') || this.now();
      user.billing.trialEndsAt = new Date(Math.max(created, this.now()) + TRIAL_MS).toISOString();
      if (!user.plan || user.plan === 'free') user.plan = 'trial';
      this.users.saveUser(user);
    }
    return user;
  }

  status(user) {
    this.ensureTrial(user);
    const b = user.billing || {};
    const now = this.now();
    const trialEndsAt = b.trialEndsAt || null;
    const inTrial = !!trialEndsAt && Date.parse(trialEndsAt) > now && !b.subscriptionId;
    const periodEnd = b.currentPeriodEnd ? Date.parse(b.currentPeriodEnd) : 0;
    const subscribed = ACTIVE_STATUSES.has(b.status) || periodEnd > now;
    const entitled = subscribed || inTrial || !this.enforced;
    return {
      plan: subscribed ? (user.plan || 'monthly') : (inTrial ? 'trial' : (user.plan || 'trial')),
      status: b.status || (inTrial ? 'trialing' : 'expired'),
      trialEndsAt,
      trialDaysLeft: inTrial ? Math.ceil((Date.parse(trialEndsAt) - now) / 86400000) : 0,
      currentPeriodEnd: b.currentPeriodEnd || null,
      entitled,
      billingConfigured: !!(this.paddle && this.paddle.configured),
      environment: this.paddle ? this.paddle.environment : 'sandbox',
    };
  }

  isEntitled(user) { return this.status(user).entitled; }

  async checkout(user, { plan } = {}) {
    assertNoCardData({ plan });
    if (!['monthly', 'yearly'].includes(plan)) {
      throw httpError(400, 'Choose monthly or yearly');
    }
    this.ensureTrial(user);
    return this.paddle.createCheckout({ userId: user.id, plan });
  }

  /* Apply a verified Paddle webhook. Idempotent per event id.
     Unlocks ONLY here — never on checkout redirect/success page. */
  handleWebhook(rawBody, signatureHeader) {
    if (!this.paddle.verifyWebhook(rawBody, signatureHeader, this.now())) {
      throw httpError(401, 'Invalid webhook signature');
    }
    let event;
    try { event = JSON.parse(rawBody); } catch { throw httpError(400, 'Invalid webhook body'); }
    const type = event.event_type || '';
    const data = event.data || {};
    const custom = data.custom_data || {};
    const user = custom.user_id
      ? this.users.getUserById(custom.user_id)
      : this._userBySubscription(data.id);
    if (!user) return { received: true, ignored: 'unknown_account' };
    if (!user.billing) user.billing = {};
    if (event.event_id && user.billing.lastEventId === event.event_id) {
      return { received: true, duplicate: true };
    }
    if (type.startsWith('subscription.') || type === 'transaction.completed') {
      const subId = type.startsWith('subscription.') ? data.id : data.subscription_id;
      if (subId) user.billing.subscriptionId = subId;
      if (data.customer_id) user.billing.customerId = data.customer_id;
      user.billing.processor = 'paddle';
      if (data.status) user.billing.status = data.status;
      if (type === 'transaction.completed' && !user.billing.status) user.billing.status = 'active';
      const periodEnd = data.current_billing_period && data.current_billing_period.ends_at;
      if (periodEnd) user.billing.currentPeriodEnd = periodEnd;
      if (custom.plan) user.plan = custom.plan;
      else if (user.plan === 'trial' || user.plan === 'free') user.plan = 'monthly';
      if (type === 'subscription.canceled') user.billing.status = 'canceled';
    }
    if (event.event_id) user.billing.lastEventId = event.event_id;
    this.users.saveUser(user);
    if (this.audit) this.audit.log('billing.webhook', { userId: user.id });
    return { received: true, status: this.status(user).status };
  }

  _userBySubscription(subscriptionId) {
    if (!subscriptionId || !this.users.listUsers) return null;
    return this.users.listUsers()
      .find((u) => u.billing && u.billing.subscriptionId === subscriptionId) || null;
  }
}

module.exports = { BillingService, TRIAL_MS };
