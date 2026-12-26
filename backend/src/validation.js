'use strict';
// Single responsibility: credential-free / zero-metadata payload validation.
// The backend must never receive/store playlist credentials, provider
// hosts, or catalogue metadata (titles, groups, favourites, ...).

function badRequest(message) {
  return Object.assign(new Error(message), { status: 400 });
}

// Reject anything that looks like a credential anywhere in a payload, so a
// buggy/malicious client cannot smuggle secrets into backend storage.
function assertNoCredentials(value, path = '') {
  if (!value || typeof value !== 'object') return;
  for (const [key, v] of Object.entries(value)) {
    if (/^(username|password|passwd|pass|user|credentials?|token|api[-_]?key|playlistUrl|m3uUrl|providerBase|providerHost|hostname)$/i.test(key)) {
      throw badRequest(`Credential field not accepted by backend: ${path}${key}`);
    }
    assertNoCredentials(v, `${path}${key}.`);
  }
}

/* Payments rule (docs/PAYMENTS.md): card data must NEVER reach Kanalisto.
   Billing is hosted checkout only (Stripe/Paddle); we store only
   processor customer/subscription IDs. Reject card-shaped fields in any
   user payload so a buggy client cannot send them to our storage. */
function assertNoCardData(value, path = '') {
  if (!value || typeof value !== 'object') return;
  for (const [key, v] of Object.entries(value)) {
    if (/^(card|cardNumber|card_number|pan|cvc|cvv|expiry|expMonth|expYear|iban|bankAccount)$/i.test(key)) {
      throw badRequest(`Payment card field not accepted by Kanalisto: ${path}${key} (hosted checkout only)`);
    }
    assertNoCardData(v, `${path}${key}.`);
  }
}

// Safe diagnostic codes a TV may report for a tv-fetch failure: a closed
// whitelist shape only, never a URL/host/credential.
const SAFE_CODE = /^(dns|tls|timeout|too_large|bad_content|redirect_blocked|blocked|invalid_url|network|http_status_\d{3}|source_unreachable|source_empty|source_http_\d{3})$/;
function isSafeDiagnosticCode(code) {
  return typeof code === 'string' && SAFE_CODE.test(code);
}

module.exports = { assertNoCredentials, assertNoCardData, badRequest, isSafeDiagnosticCode };
