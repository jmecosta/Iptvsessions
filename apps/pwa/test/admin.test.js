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
  assert.ok(html.includes('Kanalisto build 2026.12.26.46'));
});

test('account + admin are bottom-nav tabs, out of Remote', () => {
  const remote = html.slice(html.indexOf('id="view-remote"'), html.indexOf('id="view-account"'));
  assert.ok(!remote.includes('id="authCard"'), 'auth moved out of Remote');
  assert.ok(!remote.includes('id="adminPanel"'), 'admin moved out of Remote');
  assert.ok(remote.includes('data-goto-tab="account"'));
  const account = html.slice(html.indexOf('id="view-account"'), html.indexOf('id="view-admin"'));
  assert.ok(account.includes('id="authCard"'));
  const admin = html.slice(html.indexOf('id="view-admin"'), html.indexOf('id="view-pricing"'));
  assert.ok(admin.includes('id="adminPanel"'));
  assert.match(html, /data-tab="account"/);
  assert.match(html, /data-tab="admin" id="adminTabBtn" class="hidden"/);
  assert.match(html, /grid-auto-flow:column/);
  assert.doesNotMatch(html, /id="adminBtn"/);
});
