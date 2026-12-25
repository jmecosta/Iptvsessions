'use strict';
// Single responsibility: credential-free payload validation.
// The backend must never receive/store playlist credentials or provider hosts.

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

// A stream template must be a path (no scheme/host) with placeholders only.
function assertPathTemplate(template) {
  if (typeof template !== 'string' || !template.startsWith('/') || template.startsWith('//')) {
    throw badRequest('URL template must be a path template like /live/{username}/{password}/123.m3u8 (no host, no credentials)');
  }
  const xtream = /\/(?:live|movie|series)\/([^/]+)\/([^/]+)\//i.exec(template);
  if (/[?&](username|user|password|pass)=(?!{)/i.test(template)
      || (xtream && (xtream[1] !== '{username}' || xtream[2] !== '{password}'))) {
    throw badRequest('URL template contains non-placeholder credentials');
  }
  return template;
}

function sanitizeChannel(channel) {
  if (!channel || typeof channel !== 'object') return null;
  assertNoCredentials(channel);
  const out = {
    id: String(channel.id || '').slice(0, 128),
    name: String(channel.name || '').slice(0, 200),
    group: String(channel.group || '').slice(0, 200),
  };
  if (channel.streamUrlTemplate) {
    out.streamUrlTemplate = assertPathTemplate(String(channel.streamUrlTemplate).slice(0, 2000));
  }
  if (channel.logoPathTemplate) {
    out.logoPathTemplate = assertPathTemplate(String(channel.logoPathTemplate).slice(0, 2000));
  }
  if (!out.id && !out.name && !out.streamUrlTemplate) {
    throw badRequest('play/favourite command needs a channel id, name or streamUrlTemplate');
  }
  return out;
}

/* Payments rule (docs/PAYMENTS.md): card data must NEVER reach Kanalisto.
   Future billing is hosted checkout only (Stripe/Paddle); we store only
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

module.exports = { assertNoCredentials, assertNoCardData, assertPathTemplate, sanitizeChannel, badRequest };
