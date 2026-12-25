'use strict';
// Single responsibility: Paddle Billing API + webhook signature.
// Hosted checkout only — card data never reaches Kanalisto
// (docs/PAYMENTS.md). Zero-dependency: injected fetch for tests.
const crypto = require('node:crypto');

function httpError(status, message, code) {
  return Object.assign(new Error(message), { status, code });
}

class PaddleClient {
  constructor({
    environment = 'sandbox', apiKey = '', webhookSecret = '',
    clientToken = '', priceIds = {}, fetchImpl = null,
  } = {}) {
    this.environment = environment === 'production' ? 'production' : 'sandbox';
    this.apiKey = apiKey || '';
    this.webhookSecret = webhookSecret || '';
    this.clientToken = clientToken || '';
    this.priceIds = priceIds || {};
    this.fetchImpl = fetchImpl || ((...a) => fetch(...a));
    this.baseUrl = this.environment === 'production'
      ? 'https://api.paddle.com' : 'https://sandbox-api.paddle.com';
  }

  static fromEnv(env = process.env) {
    return new PaddleClient({
      environment: env.PADDLE_ENVIRONMENT || 'sandbox',
      apiKey: env.PADDLE_API_KEY || '',
      webhookSecret: env.PADDLE_WEBHOOK_SECRET || '',
      clientToken: env.PADDLE_CLIENT_TOKEN || '',
      priceIds: {
        monthly: env.PADDLE_PRICE_MONTHLY || '',
        yearly: env.PADDLE_PRICE_YEARLY || '',
      },
    });
  }

  get configured() {
    return !!(this.apiKey && this.clientToken
      && (this.priceIds.monthly || this.priceIds.yearly));
  }
  get webhookConfigured() { return !!this.webhookSecret; }

  /* Create a draft transaction for hosted checkout. Returns the
     transaction id; the PWA opens it with Paddle.js overlay — Paddle
     collects payment, we never see card fields. custom_data ties the
     webhook back to the Kanalisto account (id only, no PII). */
  async createCheckout({ userId, plan }) {
    const priceId = this.priceIds[plan];
    if (!this.configured || !priceId) {
      throw httpError(503, 'Billing is not configured yet', 'billing_not_configured');
    }
    let res;
    try {
      res = await this.fetchImpl(`${this.baseUrl}/transactions`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          'Content-Type': 'application/json',
          'Paddle-Version': '1',
        },
        body: JSON.stringify({
          items: [{ price_id: priceId, quantity: 1 }],
          collection_mode: 'automatic',
          custom_data: { user_id: userId, plan },
        }),
      });
    } catch {
      throw httpError(502, 'Payment provider unreachable', 'billing_unavailable');
    }
    const body = await res.json().catch(() => ({}));
    if (!res.ok || !body.data || !body.data.id) {
      throw httpError(502, 'Payment provider rejected checkout', 'billing_unavailable');
    }
    return {
      transactionId: body.data.id,
      clientToken: this.clientToken,
      environment: this.environment,
      plan,
    };
  }

  /* Paddle-Signature: ts=<unix>;h1=<hex>[;h1=<hex>…]
     HMAC-SHA256(secret, "<ts>:<rawBody>"), timing-safe, 5-min tolerance. */
  verifyWebhook(rawBody, signatureHeader, nowMs = Date.now()) {
    if (!this.webhookSecret) {
      throw httpError(503, 'Billing webhook is not configured', 'billing_not_configured');
    }
    const parts = String(signatureHeader || '').split(';')
      .map((p) => p.trim().split('=')).filter((p) => p.length === 2);
    const ts = (parts.find(([k]) => k === 'ts') || [])[1];
    const sigs = parts.filter(([k]) => k === 'h1').map(([, v]) => v);
    if (!ts || !sigs.length || Math.abs(nowMs / 1000 - Number(ts)) > 300) return false;
    const expected = crypto.createHmac('sha256', this.webhookSecret)
      .update(`${ts}:${rawBody}`).digest('hex');
    return sigs.some((sig) => sig.length === expected.length
      && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected)));
  }
}

module.exports = { PaddleClient };
