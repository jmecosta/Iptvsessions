'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..', '..', '..');
const Poster = require(path.join(root, 'apps/webos/js/poster.js'));
const playlist = require(path.join(root,
  'apps/webos-service/com.kanalisto.app.service/lib/playlist.js'));
const xtream = require(path.join(root,
  'apps/webos-service/com.kanalisto.app.service/lib/xtream.js'));
const { PlaylistJob } = require(path.join(root,
  'apps/webos-service/com.kanalisto.app.service/lib/job.js'));
const app = fs.readFileSync(path.join(root, 'apps/webos/js/app.js'), 'utf8');

test('0.6.18 logo paging: service cap aligns with 5000 request', () => {
  const job = new PlaylistJob({});
  job.localLogos = {};
  for (let i = 0; i < 12000; i++) job.localLogos['ch' + i + '|g'] = 'https://cdn.example/' + i + '.png';
  const p1 = job.localLogosPage(0, 5000);
  assert.equal(p1.limit, 5000);
  assert.equal(Object.keys(p1.entries).length, 5000);
  assert.equal(p1.hasMore, true);
  // App trusts returned page.limit, so a capped page cannot end paging.
  assert.match(app, /paging\(offset,keys\.length,page\.limit\|\|5000/);
  assert.equal(job.snapshot().logos, 12000);
});

test('0.6.18 absolutize relative/protocol-relative logos', () => {
  const base = 'http://provider.example:8080';
  assert.equal(playlist.absolutizeLogo('//cdn.example/a.png', base),
    'http://cdn.example/a.png');
  assert.equal(playlist.absolutizeLogo('/images/a.png', base),
    base + '/images/a.png');
  assert.equal(playlist.absolutizeLogo('images/a.png', base),
    base + '/images/a.png');
  assert.equal(playlist.absolutizeLogo('https://image.example/a.jpg', base),
    'https://image.example/a.jpg');
  assert.equal(playlist.absolutizeLogo('', base), '');
});

test('0.6.18 xtream covers: relative live, TMDB movie, backdrop series', async () => {
  const rows = {
    '': { user_info: { auth: 1 } },
    get_live_categories: [{ category_id: 1, category_name: 'PT| GENERALISTAS' }],
    get_live_streams: [{ stream_id: 1, name: 'RTP 1 ', category_id: 1,
      stream_icon: 'images/rtp.png' }],
    get_vod_categories: [{ category_id: 2, category_name: 'Movies' }],
    get_vod_streams: [{ stream_id: 2, name: 'Dune (2021)', category_id: 2,
      container_extension: 'mkv', cover_big: '//image.example/dune.jpg' }],
    get_series_categories: [{ category_id: 3, category_name: 'Series' }],
    get_series: [{ series_id: 3, name: 'After Life', category_id: 3,
      backdrop_path: ['https://image.example/al.jpg'] }],
  };
  const out = await xtream.loadCatalogue(
    { providerBase: 'http://provider.example', username: 'demo-user', password: 'demo-pass' },
    { fetchJson: async (url) => {
      const action = new URL(url).searchParams.get('action') || '';
      return rows[action];
    } });
  assert.equal(out.localLogos['rtp 1|pt| generalistas'],
    'http://provider.example/images/rtp.png');
  assert.equal(out.localLogos['dune (2021)|movies'],
    'http://image.example/dune.jpg');
  assert.equal(out.localLogos['after life|series'],
    'https://image.example/al.jpg');
  assert.ok(out.channels.every((c) => c.logoPathTemplate.startsWith('/')));
  assert.doesNotMatch(JSON.stringify(out.channels), /demo-user|demo-pass|provider\.example/);
});

test('0.6.18 poster: relative logo, variant template, proxy retry hook', () => {
  assert.equal(Poster.logoUrl({ name: 'RTP 1', logo: 'images/rtp.png' },
    { providerBase: 'http://provider.example' }),
    'http://provider.example/images/rtp.png');
  assert.equal(Poster.logoUrl(
    { name: 'RTP 1', variants: [{ name: 'RTP 1 HD', logoPathTemplate: '/logos/rtp.png' }] },
    { providerBase: 'http://provider.example', username: 'u', password: 'p' }),
    'http://provider.example/logos/rtp.png');
  assert.match(Poster.artHtml({ name: 'RTP 1', logo: 'https://cdn.example/r.png' }, {}),
    /KanalistoLogoError\(this\)/);
  for (const needle of ['window.KanalistoLogoError', 'prepareImage',
    'logoDiagnostics', 'with artwork', 'proxy retries'])
    assert.ok(app.includes(needle), needle);
  // Verbatim poster copies.
  const webos = fs.readFileSync(path.join(root, 'apps/webos/js/poster.js'), 'utf8');
  assert.equal(fs.readFileSync(path.join(root, 'apps/tizen/js/poster.js'), 'utf8'), webos);
  assert.equal(fs.readFileSync(path.join(root, 'apps/pwa/js/poster.js'), 'utf8'), webos);
});
