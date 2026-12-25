'use strict';
// Single responsibility: Paddle Billing API + webhook signature.
// Hosted checkout only — card data never reaches Kanalisto
// (docs/PAYMENTS.md). Zero-dependency: injected fetch for tests.
const crypto = require('node:crypto');

function httpError(status, message, code, extra = {}) {
  return Object.assign(new Error(message), { status, code, ...extra });
}

/* Paddle errors are useful setup diagnostics (missing default payment
   link, API-key permission, invalid price/tax category), but provider
   text is untrusted: surface only a whitelisted code plus redacted,
   length-capped detail/field messages. Never echo keys, tokens, price
   or transaction ids, URLs, emails, or long opaque values. */
const SAFE_PROVIDER_CODE = /^[a-z][a-z0-9_]{2,80}$/;
const SAFE_FIELD = /^[a-z][a-z0-9_.\[\]]{0,80}$/i;
function safeProviderText(value, max = 240) {
  return String(value || '')
    .replace(/https?:\/\/\S+/gi, '[url]')
    .replace(/\b[^\s@]+@[^\s@]+\.[^\s@]+\b/g, '[email]')
    .replace(/\b(?:pdl|test|live|pri|pro|txn|ctm|sub|evt)_[A-Za-z0-9_-]+\b/g, '[redacted]')
    .replace(/\b[A-Za-z0-9_-]{32,}\b/g, '[redacted]')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}
function providerHint(code) {
  if (code === 'transaction_default_checkout_url_not_set') {
    return 'Set + save the default payment link in Paddle Checkout settings (sandbox and live are separate).';
  }
  if (code === 'forbidden' || code === 'invalid_token' || code === 'authentication_error') {
    return 'Check the Render Paddle API key is from this environment and has transaction write permission.';
  }
  if (/tax/.test(code || '')) {
    return 'Check the Kanalisto product tax category in Paddle Catalog.';
  }
  if (/price|product/.test(code || '')) {
    return 'Check the Render price IDs match active prices in this Paddle environment.';
  }
  return '';
}
function paddleRejection(res, body) {
  const providerError = body && typeof body.error === 'object' ? body.error : {};
  const providerCode = SAFE_PROVIDER_CODE.test(providerError.code || '')
    ? providerError.code : 'unknown_provider_error';
  const detail = safeProviderText(providerError.detail);
  const fields = (Array.isArray(providerError.errors) ? providerError.errors : [])
    .slice(0, 3)
    .map((entry) => {
      const field = SAFE_FIELD.test(entry && entry.field || '') ? entry.field : '';
      const message = safeProviderText(entry && entry.message, 160);
      return [field, message].filter(Boolean).join(': ');
    })
    .filter(Boolean);
  const parts = [
    `Payment provider rejected checkout (${providerCode})`,
    detail,
    fields.length ? fields.join('; ') : '',
    providerHint(providerCode),
  ].filter(Boolean);
  return httpError(502, parts.join(' — '), 'billing_unavailable', {
    providerCode,
    providerDetail: [detail, ...fields].filter(Boolean).join(' — '),
    providerStatus: Number(res && res.status) || null,
  });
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
    if (!res.ok || !body.data || !body.data.id) throw paddleRejection(res, body);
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
