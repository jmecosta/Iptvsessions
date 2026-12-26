# Payments — 7-day trial + Paddle hosted checkout, no card data ever

Rule: **Kanalisto never receives, processes, or stores payment card
data** (PAN, CVC, expiry, IBAN). PCI scope stays SAQ-A; a Kanalisto
breach cannot leak payment instruments. Backend validation rejects
card-shaped fields (`assertNoCardData` in `backend/src/validation.js`).

## Model

- Every account gets a **7-day free trial** from signup (no card).
  Legacy accounts start their 7 days at first billing check.
- After trial: **€7.99/year, annual-only, multi-device (all your screens)** via **Paddle** as
  merchant of record (Paddle is legal seller, handles VAT/filing).
- Gated when trial ends without subscription (`402 trial_expired`):
  pairing claim, playlist add/fetch, credential relay, preferences
  save, remote commands, catalogue ingest. Account basics, export,
  delete, billing status/checkout stay open.
- **Gating enforces only when Paddle is configured** (API key +
  client token + a price id), or `BILLING_ENFORCED=1`. Until Paddle
  approval + env keys exist, nobody is locked out with no way to pay.
- Cancelled-but-paid-up keeps access until `currentPeriodEnd`.
- Stored only: processor, customer ID, subscription ID, plan, status,
  current period end, trial end, last webhook event id. Admin shows
  plan/status only.

## Flow

1. PWA Pricing → Subscribe → `POST /billing/checkout {plan: "yearly"}` (annual-only; monthly rejected) (session
   + 2FA) → backend creates a Paddle transaction
   (`POST {sandbox-}api.paddle.com/transactions`, `custom_data`
   = account id + plan, no PII) → returns transaction id.
2. PWA loads Paddle.js (`cdn.paddle.com`, CSP-allowed) and opens the
   hosted overlay. Card entry happens on Paddle, never in our UI/API.
3. **Unlock only on webhook**, never on checkout success/redirect:
   `POST /billing/webhook/paddle`, `Paddle-Signature: ts=…;h1=…`
   verified as HMAC-SHA256(secret, `ts:rawBody`), timing-safe,
   5-minute tolerance, idempotent per event id.
   Handles `subscription.*` + `transaction.completed`.
4. `GET /billing/status` → plan/status/trial days left/entitled.

## Env config (Render dashboard only, never commit values)

| Var | Value |
|---|---|
| `PADDLE_ENVIRONMENT` | `sandbox` first, `production` at launch |
| `PADDLE_API_KEY` | server API key (`pdl_sdbx_apikey_…` / `pdl_live_apikey_…`) |
| `PADDLE_CLIENT_TOKEN` | client-side token (`test_…` / `live_…`), sent to PWA |
| `PADDLE_WEBHOOK_SECRET` | notification destination secret (`pdl_ntfset_…`) |
| `PADDLE_PRICE_YEARLY` | **new** price id `pri_…` for the €7.99/year annual licence — create a new €7.99 yearly price in Paddle and replace the old price id; monthly price/env removed |
| `BILLING_ENFORCED` | optional `1` to force gating before keys exist |

## Paddle sandbox setup (Jorge, one-time)

1. Create Paddle **sandbox** account (separate from live).
2. Catalog → Products: "Kanalisto" (playlist player software, no
   channels/content) → one price: €7.99/year annual-only → copy `pri_…` into `PADDLE_PRICE_YEARLY`.
3. Developer tools → Authentication: API key + client-side token.
4. Checkout settings: set default payment link
   `https://kanalisto.onrender.com/` (required before checkout opens).
5. Developer tools → Notifications: destination
   `https://kanalisto.onrender.com/billing/webhook/paddle`, subscribe
   `subscription.created/activated/updated/canceled/past_due` +
   `transaction.completed`, copy secret.
6. Set env vars above in Render, redeploy, test with Paddle sandbox
   test card on Paddle's page (never in Kanalisto), verify webhook
   unlocks plan in Account/Pricing.

## Checkout rejected — read the provider code

`POST /billing/checkout` now surfaces Paddle's safe `error.code` +
redacted/capped `error.detail` in Pricing (keys, tokens, price/product/
transaction ids, URLs and emails are stripped). Likely setup causes:

- `transaction_default_checkout_url_not_set` — default payment link not
  set/saved in **this** environment (sandbox ≠ live): Checkout settings
  → `https://kanalisto.onrender.com/`.
- `forbidden` / `invalid_token` — Render API key is from the wrong
  environment or lacks transaction write permission.
- tax-category / price / product errors — product tax category unset, or
  Render `pri_…` ids do not match active prices in this environment.

## Before live money

- Finnish business registration (toiminimi/Oy), bank, bookkeeping.
- Paddle live account approval (describe as bring-your-own-playlist
  player software; no content, no provider recommendations).
- Final Terms/Privacy/refund + 14-day digital withdrawal wording.
- Swap env to production keys/prices; `PADDLE_ENVIRONMENT=production`.
