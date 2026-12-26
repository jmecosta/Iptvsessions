'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

test('account login: professional provider buttons with icons, magic link secondary', () => {
  for (const [id, label, cls] of [
    ['googleLoginBtn', 'Continue with Google', 'authGoogle'],
    ['appleLoginBtn', 'Continue with Apple', 'authApple'],
    ['microsoftLoginBtn', 'Continue with Microsoft', 'authMicrosoft'],
    ['githubLoginBtn', 'Continue with GitHub', 'authGithub'],
  ]) {
    assert.ok(html.includes(`class="authBtn ${cls}" id="${id}"`), id);
    assert.ok(html.includes(`<span>${label}</span>`), label);
  }
  // Each provider button carries an inline SVG brand icon.
  const providers = html.split('class="authProviders"')[1].split('id="socialStatus"')[0];
  assert.equal((providers.match(/<svg /g) || []).length, 4);
  assert.ok(providers.includes('#FFC107')); // Google colours
  assert.ok(providers.includes('#f25022')); // Microsoft squares
  // Magic link is secondary: after the divider, below the providers.
  assert.ok(html.indexOf('id="githubLoginBtn"') < html.indexOf('class="authOr"'));
  assert.ok(html.indexOf('class="authOr"') < html.indexOf('id="magicLinkBtn"'));
  assert.ok(html.includes('Email me a sign-in link instead'));
  // Wiring: enabled state + start handler + link button for GitHub.
  assert.ok(html.includes('$("githubLoginBtn").disabled = !enabled("github")'));
  assert.ok(html.includes('$("githubLoginBtn").onclick = () => startSocialLogin("github")'));
  assert.ok(html.includes('id="linkGithubBtn"'));
  assert.ok(html.includes('Kanalisto build 2026.12.26.82'));
});
