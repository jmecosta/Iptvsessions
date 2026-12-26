'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const History = require('../js/history-nav');

function fake() {
  const stack = [], applied = [];
  const history = {
    replaceState: (s) => { stack.length = 0; stack.push(s); },
    pushState: (s) => stack.push(s),
    back: () => { stack.pop(); nav.handlePop(stack[stack.length - 1]); },
  };
  const nav = History.create({ history,
    isSheetLocked: (s) => s === 'totpGate',
    apply: (s) => applied.push({ ...s }) });
  return { stack, applied, history, nav };
}

test('back: sheet -> tab -> App root, exit only at root', () => {
  const { stack, nav } = fake();
  nav.init('app');
  nav.goTab('remote');
  nav.openSheet('scan');
  assert.equal(stack.length, 3);
  nav.closeSheet('scan'); // Android back equivalent
  assert.deepEqual(nav.current(), { tab: 'remote', sheet: null });
  nav.handlePop(stack[0]); // back from Remote
  assert.deepEqual(nav.current(), { tab: 'app', sheet: null });
  assert.equal(stack.length, 2); // root entry remains: next back exits
});

test('deep link Remote stacks above App; locked 2FA sheet survives back', () => {
  const { stack, nav } = fake();
  nav.init('remote');
  assert.equal(stack.length, 2);
  nav.openSheet('totpGate');
  nav.handlePop(stack[stack.length - 2]); // back attempt
  assert.deepEqual(nav.current(), { tab: 'remote', sheet: 'totpGate' });
});

test('PWA wiring: history module, Remote open loads Customize', () => {
  const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
  const sw = fs.readFileSync(path.join(__dirname, '../sw.js'), 'utf8');
  for (const needle of ['js/history-nav.js', 'popstate', 'historyNav.goTab',
    'historyNav.openSheet("scan")', 'historyNav.openSheet("player")',
    'customizeRetryBtn', 'customizeLoadStatus', 'bestAccountDevice',
    'Loading countries & topics', 'Kanalisto build 2026.12.26.83'])
    assert.ok(html.includes(needle), needle);
  assert.ok(sw.includes('history-nav.js'));
  assert.ok(html.includes('if(tab==="remote"'));
});

test('Account/Admin tabs are real tabs (build 25 regression)', () => {
  const { nav, applied } = fake();
  nav.init('app');
  nav.goTab('account');
  assert.deepEqual(nav.current(), { tab: 'account', sheet: null });
  nav.goTab('admin');
  assert.deepEqual(nav.current(), { tab: 'admin', sheet: null });
  assert.equal(applied[applied.length - 1].tab, 'admin');
  const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
  for (const needle of ['data-tab="account"', 'id="view-account"',
    'id="logoutBtn"', 'Sign out', 'if(tab==="account"'])
    assert.ok(html.includes(needle), needle);
});

test('init preserves callback URL fragment (Twitch token)', () => {
  const calls = [];
  const history = {
    replaceState: (st, t, url) => calls.push(url),
    pushState: () => {}, back: () => {},
  };
  const nav = History.create({ history, apply: () => {} });
  nav.init('playlist', '/app?tab=playlist#access_token=x&state=y');
  assert.equal(calls[0], '/app?tab=playlist#access_token=x&state=y');
});
