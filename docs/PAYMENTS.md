# Payments — no card data, ever

Rule: **Kanalisto never receives, processes, or stores payment card
data** (PAN, CVC, expiry, IBAN). This keeps PCI scope at SAQ-A level
and means a Kanalisto breach cannot leak payment instruments.

- Future billing uses **hosted checkout only**: Stripe Checkout /
  Billing Portal or Paddle (merchant of record handles VAT). Card
  entry happens on the processor's page, never in our UI/API.
- We store only: processor name, customer ID, subscription ID, plan,
  status, current period end. Webhooks verify processor signatures.
- Backend validation rejects card-shaped fields in user payloads
  (`assertNoCardData` in `backend/src/validation.js`).
- Refunds/cancellation via processor portal + support; consumer
  withdrawal rights per TERMS.md [TODO legal].
- Admin dashboard shows plan/status only — no payment instruments.
