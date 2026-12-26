'use strict';
/* 0.6.89: Pair screen stuck on "Playlist failed: Illegal
   invocation" while 365 channels were loaded. Audit of every
   detached native API (fetch / rAF / timers / atob / btoa):
   - timers stored detached in an object ({setTimeout: setTimeout})
     then called as t.setTimeout() lose the window receiver;
   - bare requestAnimationFrame()/setTimeout() in strict IIFEs;
   - bare atob()/btoa() in secure-store;
   - a detached native fetch injected as fetchImpl;
   - raw "Illegal invocation" reported to the backend and shown
     as a playlist failure even with a healthy catalogue. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..', '..', '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const Boot = require(path.join(root, 'apps/webos/js/boot.js'));
const Snapshot = require(path.join(
  root, 'apps/webos/js/catalogue-snapshot.js'));
global.KanalistoDisplay = require(path.join(
  root, 'apps/webos/js/channel-display.js'));
global.KanalistoCountry = require(path.join(
  root, 'apps/webos/js/country.js'));
const Sources = require(path.join(root, 'apps/webos/js/sources.js'));
const PlaylistFetch = require(path.join(
  root, 'apps/webos/js/playlist-fetch.js'));

/* Native timers/fetch/rAF on strict TV browsers throw when the
   receiver is not the window/global object. */
function receiverStrict(name, impl) {
  return function () {
    if (this !== globalThis) throw new TypeError('Illegal invocation');
    return impl.apply(null, arguments);
  };
}

test('boot withTimeout: detached native timers keep global receiver',
  async () => {
    const timers = {
      setTimeout: receiverStrict('setTimeout',
        (fn, ms) => setTimeout(fn, ms)),
      clearTimeout: receiverStrict('clearTimeout',
        (id) => clearTimeout(id)),
    };
    assert.equal(await Boot.withTimeout(
      Promise.resolve('ok'), 1000, 'step', timers), 'ok');
    await assert.rejects(Boot.withTimeout(
      new Promise(() => {}), 5, 'step', timers),
      (e) => e.code === 'boot_timeout');
  });

test('snapshot uploader: detached native timers keep global receiver',
  async () => {
    let uploaded = 0;
    const uploader = Snapshot.createUploader({
      debounceMs: 1,
      timers: {
        setTimeout: receiverStrict('setTimeout',
          (fn, ms) => setTimeout(fn, ms)),
        clearTimeout: receiverStrict('clearTimeout',
          (id) => clearTimeout(id)),
      },
      getPhoneKey: async () => ({ publicKeyJwk: { kty: 'RSA' } }),
      getRows: async () => [{ id: '1', name: 'Fake One',
        group: 'General', country: 'PT', kind: 'live' }],
      encrypt: async () => ({ algorithm: 'x', iv: 'i',
        ciphertext: 'abc' }),
      postChunk: async () => { uploaded++; },
    });
    uploader.schedule();
    uploader.schedule(); /* clearTimeout path too */
    for (let i = 0; i < 100 && !uploaded; i++) {
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.equal(uploaded, 1);
  });

test('detached native fetch injected into sources retries bound',
  async () => {
    const realFetch = globalThis.fetch;
    const strictFetch = receiverStrict('fetch', async () => ({
      ok: true, status: 200,
      text: async () => '#EXTM3U\n#EXTINF:-1,Fake One\n' +
        'https://example.invalid/one.m3u8\n',
      json: async () => ({}),
    }));
    globalThis.fetch = strictFetch;
    try {
      const cfg = Sources.normalizeConfig({ type: 'fast',
        url: 'https://example.invalid/list.m3u', name: 'Fake FAST' });
      /* Pass the native fetch detached, exactly like a caller
         doing fetchSource(cfg, window.fetch). */
      const rows = await Sources.fetchSource(cfg, strictFetch);
      assert.equal(rows.length, 1);
    } finally { globalThis.fetch = realFetch; }
  });

test('detached native fetch injected into playlist fetch retries bound',
  async () => {
    const realFetch = globalThis.fetch;
    const strictFetch = receiverStrict('fetch', async () => ({
      ok: true, status: 200,
      text: async () => '#EXTM3U\n#EXTINF:-1 group-title="Demo",Fake One\n' +
        'http://provider.example/live/demo-user/demo-pass/1.ts\n',
    }));
    globalThis.fetch = strictFetch;
    try {
      const out = await PlaylistFetch.fetchAndParse(
        { playlistUrl: 'http://provider.example/get.php?username=demo-user&password=demo-pass&type=m3u_plus' },
        strictFetch);
      assert.equal(out.channels.length, 1);
    } finally { globalThis.fetch = realFetch; }
  });

test('audit: no bare native calls or detached timer objects remain',
  () => {
    const files = [];
    for (const dir of ['apps/webos/js', 'apps/tizen/js']) {
      for (const f of fs.readdirSync(path.join(root, dir))) {
        if (f.endsWith('.js')) files.push(dir + '/' + f);
      }
    }
    files.push('apps/pwa/index.html', 'apps/pwa/sw.js');
    const bare = /(?<![\w$.])(fetch|requestAnimationFrame|cancelAnimationFrame|setTimeout|setInterval|clearTimeout|clearInterval|atob|btoa)\s*\(/;
    for (const f of files) {
      const src = read(f);
      let inComment = false;
      for (const [i, line] of src.split('\n').entries()) {
        const s = line.trim();
        if (inComment) {
          if (s.includes('*/')) inComment = false;
          continue;
        }
        if (s.startsWith('/*') && !s.includes('*/')) {
          inComment = true; continue;
        }
        if (s.startsWith('//') || s.startsWith('*') ||
            s.startsWith('/*') || s.startsWith('<!--')) continue;
        assert.ok(!bare.test(line),
          f + ':' + (i + 1) + ' bare native call: ' + s.slice(0, 120));
        assert.ok(!/setTimeout:\s*setTimeout|clearTimeout:\s*clearTimeout/
          .test(line), f + ':' + (i + 1) + ' detached timer object');
        assert.ok(!/\.(global|window)\.(global|window)\./.test(line),
          f + ':' + (i + 1) + ' double receiver: ' + s.slice(0, 120));
        assert.ok(!/\.fetch\.call\(/.test(line),
          f + ':' + (i + 1) + ' fetch.call on host function');
      }
    }
  });

test('raw Illegal invocation is never shown or reported by the TV',
  () => {
    const app = read('apps/webos/js/app.js');
    assert.match(app, /function safeErrorMessage\(e\)/);
    assert.match(app, /message:safeErrorMessage\(e\)/);
    assert.ok(!/message:e\.message/.test(app),
      'onboarding error report must sanitize');
    assert.ok(!/'Playlist failed: '\+st\.onboardingError\)/.test(app),
      'stale backend error must not render raw as playlist failure');
    /* Healthy catalogue: source label + stale-error self-heal. */
    assert.match(app, /'Source failed: '\+/);
    assert.match(app, /onboardingErrorSeenAt>35000/);
    const pwa = read('apps/pwa/index.html');
    assert.match(pwa, /TV could not load them: " \+\s*\n?\s*\(\/illegal invocation\/i/);
  });

test('privacy card lives inside Account view only', () => {
  const html = read('apps/pwa/index.html');
  const account = html.indexOf('id="view-account"');
  const privacy = html.indexOf('id="privacyCard"');
  const admin = html.indexOf('id="view-admin"');
  const pricing = html.indexOf('id="view-pricing"');
  assert.ok(account > -1 && privacy > account && privacy < admin,
    'privacyCard must be inside view-account section');
  assert.ok(pricing > admin);
  assert.equal((html.match(/id="privacyCard"/g) || []).length, 1);
  /* No card stranded outside a view section (always-visible bug). */
  const main = html.slice(html.indexOf('<main'),
    html.indexOf('</main>'));
  let section = null;
  for (const line of main.split('\n')) {
    const m = line.match(/<section id="(view-[^"]+)"/);
    if (m) section = m[1];
    if (line.includes('</section>')) section = null;
    if (/class="card[ "]/.test(line)) {
      assert.ok(section, 'card outside any view: ' + line.trim());
    }
  }
});

test('version bumped everywhere', () => {
  assert.equal(JSON.parse(read('apps/webos/appinfo.json')).version,
    '0.6.93');
  assert.match(read('apps/pwa/index.html'),
    /kanalisto-build" content="2026\.12\.26\.87"/);
  assert.match(read('apps/pwa/sw.js'),
    /BUILD_VERSION = "2026\.12\.26\.87"/);
});
