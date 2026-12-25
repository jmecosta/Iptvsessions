'use strict';
/* RFC 6238 Appendix B vectors (SHA-1, secret "12345678901234567890"),
   truncated to 6 digits — same params Google Authenticator uses
   (SHA1 / 6 digits / 30s, explicit in the otpauth URL). */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const totp = require('../src/totp');

const RFC_SECRET = totp.base32Encode(Buffer.from('12345678901234567890', 'ascii'));

test('base32 round-trips and RFC 6238 SHA-1 vectors match (6 digits)', () => {
  assert.equal(RFC_SECRET, 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
  assert.ok(totp.base32Decode(RFC_SECRET).equals(Buffer.from('12345678901234567890', 'ascii')));
  const vectors = [
    [59, '287082'], [1111111109, '081804'], [1111111111, '050471'],
    [1234567890, '005924'], [2000000000, '279037'], [20000000000, '353130'],
  ];
  for (const [sec, code] of vectors) assert.equal(totp.codeAt(RFC_SECRET, sec * 1000), code);
  for (let i = 0; i < 20; i++) {
    const raw = crypto.randomBytes(20);
    assert.ok(totp.base32Decode(totp.base32Encode(raw)).equals(raw));
  }
});

test('verify accepts spaces/dashes and +-2 step clock drift, rejects beyond', () => {
  const now = 1234567890 * 1000;
  const code = totp.codeAt(RFC_SECRET, now);
  assert.ok(totp.verifyCode(RFC_SECRET, `${code.slice(0, 3)} ${code.slice(3)}`, now));
  assert.ok(totp.verifyCode(RFC_SECRET, `${code.slice(0, 3)}-${code.slice(3)}`, now));
  assert.ok(totp.verifyCode(RFC_SECRET, totp.codeAt(RFC_SECRET, now - 60000), now));
  assert.ok(totp.verifyCode(RFC_SECRET, totp.codeAt(RFC_SECRET, now + 60000), now));
  assert.equal(totp.verifyCode(RFC_SECRET, totp.codeAt(RFC_SECRET, now - 90000), now), false);
  assert.equal(totp.verifyCode(RFC_SECRET, '12 34', now), false);
  assert.equal(totp.normalizeCode(' 651 452 '), '651452');
});
