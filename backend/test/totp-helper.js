'use strict';
/* Test helper: complete mandatory TOTP setup over HTTP so pair/playlist
   routes unblock. Fake account only; secret never asserted/logged. */
const assert = require('node:assert/strict');
const totp = require('../src/totp');

async function enableTotp(base, token) {
  const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };
  const setupRes = await fetch(`${base}/auth/totp/setup`, {
    method: 'POST', headers, body: '{}',
  });
  const setup = await setupRes.json();
  assert.equal(setupRes.status, 200, JSON.stringify(setup));
  const confirmRes = await fetch(`${base}/auth/totp/confirm`, {
    method: 'POST', headers,
    body: JSON.stringify({ code: totp.codeAt(setup.secret, Date.now()) }),
  });
  const confirm = await confirmRes.json();
  assert.equal(confirmRes.status, 200, JSON.stringify(confirm));
  assert.equal(confirm.totpSetupRequired, false);
  return { secret: setup.secret, recoveryCodes: confirm.recoveryCodes };
}

module.exports = { enableTotp };
