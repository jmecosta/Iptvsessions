'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

test('admin 2FA gate: forced overlay, QR, copy secret, otpauth, recovery', () => {
  assert.ok(html.includes('id="totpGate"'));
  assert.ok(html.includes('Two-factor is required for admin accounts'));
  assert.ok(html.includes('Continue with Google'));
  assert.ok(html.includes('Continue with Apple'));
  assert.ok(html.includes('Continue with Microsoft'));
  assert.ok(html.includes('id="magicLinkBtn"'));
  assert.ok(!html.includes('id="authPassword"'));
  assert.ok(html.includes('id="totpGateQr"'));
  assert.ok(html.includes('KanalistoQr.svg(totpSetupData.otpauthUrl'));
  assert.ok(html.includes('id="totpCopySecretBtn">Copy secret</button>'));
  assert.ok(html.includes('id="totpOpenAuthBtn"'));
  assert.ok(html.includes('Open in authenticator app'));
  assert.ok(html.includes('$("totpOpenAuthBtn").href = totpSetupData.otpauthUrl'));
  assert.ok(html.includes('user-select:all')); // manual secret selectable
  assert.ok(html.includes('id="totpRecoveryCodes"'));
  assert.ok(html.includes('id="totpSavedCheck"'));
  assert.ok(html.includes('checkTotpGate()')); // existing sessions prompted on load
  assert.ok(html.includes('totp_setup_required'));
  assert.ok(html.includes('Kanalisto build 2026.12.26.85'));
  // Invalid-code fixes: spaced codes stripped, restart rotates secret.
  assert.ok(html.includes('id="totpGateRestartBtn">Start again — new secret</button>'));
  assert.ok(html.includes('$("totpGateRestartBtn").onclick = startTotpSetup'));
  assert.ok(html.includes('e.target.value.replace(/[^0-9]/g, "").slice(0, 6)'));
  assert.ok(html.includes('code: $("totpGateCode").value.replace(/[^0-9]/g, "")'));
  assert.ok(html.includes('maxlength="9"'));
  assert.ok(html.includes('Delete any older Kanalisto entry'));
});

test('reset 2FA: Account panel with recovery/Google reauth (no password)', () => {
  assert.ok(html.includes('id="totpResetBtn">Reset 2FA</button>'));
  assert.ok(html.includes('id="totpResetPanel"'));
  assert.ok(html.includes('Lost or deleted your authenticator entry?'));
  assert.ok(!html.includes('totpResetPassword'));
  assert.ok(html.includes('id="totpResetRecoveryBtn">Reset with recovery code</button>'));
  assert.ok(html.includes('id="totpResetGoogleBtn">Reset with Google reauthentication</button>'));
  assert.ok(html.includes('apiCall("/auth/totp/reset"'));
  assert.ok(html.includes('apiCall("/auth/totp/reset/google/start"'));
  assert.ok(html.includes('params.get("totp_reset_code")'));
  assert.ok(html.includes('apiCall("/auth/totp/reset/google"'));
  assert.ok(html.includes('applyTotpReset'));
  assert.ok(html.includes('if(noteTotpState(data.user)) startTotpSetup();'));
});

test('reset 2FA by email: send button + landing confirm (open does not reset)', () => {
  assert.ok(html.includes('id="totpResetEmailBtn">Send reset email</button>'));
  assert.ok(html.includes('apiCall("/auth/totp/reset/email"'));
  assert.ok(html.includes('id="totpEmailResetLanding"'));
  assert.ok(html.includes('id="totpEmailResetConfirmBtn">Confirm reset'));
  assert.ok(html.includes('params.get("totp_reset")'));
  assert.ok(html.includes('handleTotpResetEmailCallback()'));
  assert.ok(html.includes('apiCall("/auth/totp/reset/email/confirm"'));
  assert.ok(html.includes('applyTotpReset(data);'));
});

test('sign-in 2FA step is in-page (no prompt) and Remote prompt follows session', () => {
  assert.ok(html.includes('id="loginTotpStep"'));
  assert.ok(html.includes('id="loginTotpCode"'));
  assert.ok(html.includes('id="loginTotpBtn">Verify &amp; sign in</button>'));
  assert.ok(html.includes('showLoginTotpStep({kind:"magic", token:pendingMagicToken})'));
  assert.ok(html.includes('showLoginTotpStep({kind:"oauth",code})'));
  assert.ok(!html.includes('prompt("Enter your 6-digit two-factor code'));
  assert.ok(html.includes('async function finishSignIn(data)'));
  // Remote "Sign in first" card is toggled by showRemote (every auth
  // change), not only on tab switch, so it cannot go stale after login.
  assert.ok(html.includes('promptCard.classList.toggle("hidden", !!session)'));
  assert.ok(html.includes('sign in on the Account tab and pairing finishes automatically'));
});

test('login 2FA step hides providers/email, only code verify reset back', () => {
  assert.ok(html.includes('id="authSignInOptions"'));
  assert.ok(html.indexOf('id="authSignInOptions"') < html.indexOf('id="googleLoginBtn"'));
  assert.ok(html.indexOf('id="magicLinkBtn"') < html.indexOf('id="loginTotpStep"'));
  assert.ok(html.includes('$("authSignInOptions").classList.add("hidden")'));
  assert.ok(html.includes('$("authSignInOptions").classList.remove("hidden")'));
  assert.ok(html.includes('id="loginTotpBackBtn">Back</button>'));
  assert.ok(html.includes('$("loginTotpBackBtn").onclick'));
  assert.ok(html.includes('id="loginTotpResetEmailBox" class="hidden"'));
});
