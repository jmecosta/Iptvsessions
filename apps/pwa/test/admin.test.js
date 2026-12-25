'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'); const path = require('node:path');
const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
test('admin area: search/detail/actions/audit, confirm dialogs, build .20', () => {
  for (const id of ['adminPanel','adminSearch','adminUsers','adminDetail','adminAuditBtn','adminAudit'])
    assert.ok(html.includes('id="'+id+'"'), id);
  for (const needle of ['/admin/users','/reveal-email','reset-2fa','mark-verified',
    'resend-confirmation','/admin/audit','emailMasked','confirm('])
    assert.ok(html.includes(needle), needle);
  assert.ok(html.includes('Kanalisto build 2026.12.25.20'));
});
