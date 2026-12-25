'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..', '..', '..');
const D = require(path.join(root, 'apps/webos/js/channel-display.js'));
global.KanalistoDisplay = D;
const Poster = require(path.join(root, 'apps/webos/js/poster.js'));

test('clean names strip country/hash/quality clutter', () => {
  assert.equal(D.cleanName('FI| YLE TV1'), 'YLE TV1');
  assert.equal(D.cleanName('FIN| YLE TV1 FHD'), 'YLE TV1');
  assert.equal(D.cleanName('[UK] BBC One HD'), 'BBC One');
  assert.equal(D.cleanName('|PT| RTP1 HEVC'), 'RTP1');
});

test('separator and PPV placeholder rows hidden', () => {
  assert.equal(D.isSeparator({ name: '##### FINLAND #####' }), true);
  assert.equal(D.isSeparator({ name: '##### PPV #####' }), true);
  assert.equal(D.isSeparator({ name: 'FI| YLE TV1' }), false);
});

test('YLE variants dedupe to one card, best quality plays', () => {
  const list = [
    { name: '##### FINLAND #####', group: 'FI| FINLAND', country: 'FI' },
    { name: 'FI| YLE TV1', group: 'FI| FINLAND', country: 'FI', url: 'sd' },
    { name: 'FIN| YLE TV1 HD', group: 'FI| FINLAND', country: 'FI', url: 'hd' },
    { name: 'FI| YLE TV1 FHD', group: 'FI| FINLAND', country: 'FI', url: 'fhd' },
    { name: 'FIN| YLE TV1 HEVC', group: 'FI| FINLAND', country: 'FI', url: 'hevc' },
    { name: 'FI| YLE TV2', group: 'FI| FINLAND', country: 'FI', url: 'tv2' }
  ];
  const out = D.dedupe(list);
  assert.equal(out.length, 2);
  assert.equal(out[0].displayName, 'YLE TV1');
  assert.equal(out[0].variants.length, 4);
  assert.equal(out[0].qualityLabel, 'FHD');
  assert.equal(out[0].url, 'fhd');
  D.cycleVariant(out[0]);
  assert.equal(out[0].qualityLabel, 'HEVC');
  assert.equal(out[0].url, 'hevc');
  /* Idempotent: re-dedupe does not duplicate variants. */
  assert.equal(D.dedupe(out)[0].variants.length, 4);
});

test('poster card: clean title, quality badge, contained logo CSS', () => {
  const [c] = D.dedupe([
    { name: 'FI| YLE TV1 HD', group: 'Finland', country: 'FI',
      logo: 'https://cdn.example.org/yle.png' },
    { name: 'FI| YLE TV1 FHD', group: 'Finland', country: 'FI' }]);
  const html = Poster.cardHtml(c, {});
  assert.ok(html.includes('>YLE TV1<'));
  assert.ok(html.includes('qualityBadge'));
  assert.ok(html.includes('2 qualities'));
  assert.ok(!html.includes('FI|'));
  const tvCss = fs.readFileSync(path.join(root, 'apps/webos/css/style.css'), 'utf8');
  const pwa = fs.readFileSync(path.join(root, 'apps/pwa/index.html'), 'utf8');
  for (const css of [tvCss, pwa]) {
    assert.ok(css.includes('aspect-ratio:16/9'));
    assert.ok(css.includes('object-fit:contain'));
    assert.ok(!/\.posterImg\{[^}]*object-fit:cover/.test(css));
  }
  assert.ok(tvCss.includes('flex:0 0 242px')); /* 6-7 visible on TV */
  assert.ok(pwa.includes('channel-display.js?v=2026.12.25.10'));
  const appinfo = JSON.parse(fs.readFileSync(
    path.join(root, 'apps/webos/appinfo.json'), 'utf8'));
  assert.equal(appinfo.version, '0.5.5');
  /* Shared modules verbatim across clients. */
  for (const f of ['channel-display.js', 'poster.js']) {
    const webos = fs.readFileSync(path.join(root, 'apps/webos/js', f), 'utf8');
    assert.equal(fs.readFileSync(path.join(root, 'apps/pwa/js', f), 'utf8'), webos);
    assert.equal(fs.readFileSync(path.join(root, 'apps/tizen/js', f), 'utf8'), webos);
  }
});
