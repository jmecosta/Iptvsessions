'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..', '..', '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

test('factory reset: Settings button + confirm dialog on both TVs', () => {
  for (const plat of ['webos', 'tizen']) {
    const html = read(`apps/${plat}/index.html`);
    assert.match(html, /id="factoryResetBtn"[^>]*>Factory reset this TV</);
    assert.match(html, /id="factoryResetConfirm" class="qualityPicker hidden"/);
    assert.match(html, /id="factoryResetCancelBtn"[^>]*>Cancel</);
    assert.match(html, /id="factoryResetConfirmBtn"[^>]*>Erase everything</);
    assert.match(html, /catalogue, playlist login, sources, favourites, preferences and pairing/);
  }
});

test('factory reset: full local wipe then reload to fresh pairing', () => {
  const app = read('apps/webos/js/app.js');
  assert.equal(app, read('apps/tizen/js/app.js'), 'TV app.js parity');
  // confirm is safe-default: Cancel focused, Back closes dialog
  assert.match(app, /refreshNav\('factoryResetCancelBtn'\)/);
  assert.match(app, /factoryResetConfirm'\)\.classList\.contains\('hidden'\)\)\{\s*\n\s*hideFactoryReset\(\);return;\}/);
  // native service + vault + every encrypted blob
  assert.match(app, /KanalistoTvService\.clear\(\)/);
  assert.match(app, /KanalistoSecureStore\.clear\(\)/);
  assert.match(app, /\['catalogue','startCache','sourceRows'\]/);
  // secure-store key db, all web storage, caches, reload
  assert.match(app, /indexedDB\.deleteDatabase\('kanalisto-secure'\)/);
  assert.match(app, /localStorage\.clear\(\)/);
  assert.match(app, /sessionStorage\.clear\(\)/);
  assert.match(app, /caches\.delete\(k\)/);
  assert.match(app, /location\.reload\(\)/);
  // double-tap guard
  assert.match(app, /if\(factoryResetting\)return;factoryResetting=true;/);
  assert.equal(JSON.parse(read('apps/webos/appinfo.json')).version, '0.6.84');
});
