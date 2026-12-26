'use strict';
/* Zero backend catalogue metadata (TV side): blinded trending tokens,
   encrypted prefs/commands/snapshot, local-only catalogue. Generic
   fictional titles only; no real brands/providers. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const root = path.join(__dirname, '..', '..', '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const Trending = require(path.join(root, 'apps/webos/js/trending.js'));
const Snapshot = require(path.join(root, 'apps/webos/js/catalogue-snapshot.js'));
require(path.join(root, 'apps/webos/js/crypto-relay.js'));
const Relay = globalThis.KanalistoCrypto;

test('trending normalize strips country/quality/punct, folds diacritics', () => {
  assert.equal(Trending.normalizeTitle('PT| Example One HD'), 'example one');
  assert.equal(Trending.normalizeTitle('[FI] Example One FHD'), 'example one');
  assert.equal(Trending.normalizeTitle('UK - Example-One! 4K'), 'example one');
  assert.equal(Trending.normalizeTitle('Example One PT'), 'example one');
  assert.equal(Trending.normalizeTitle('Café Example (2024) [MULTI SUB]'),
    'cafe example');
  assert.equal(Trending.normalizeTitle('Example Film 2024'), 'example film 2024');
  /* Lowercase title words that look like codes survive. */
  assert.equal(Trending.normalizeTitle('It Example'), 'it example');
});

test('trending token is SHA256 hex(epochKey:normalizedNoSpaces)', async () => {
  const expected = crypto.createHash('sha256')
    .update('epoch-key-1:exampleone').digest('hex');
  assert.equal(await Trending.tokenForTitle('epoch-key-1', 'PT| Example One HD'),
    expected);
  assert.equal(await Trending.tokenForTitle('', 'Example One'), '');
});

test('computeTokens chunks/yields, dedupes, maps aggregates to local rows', async () => {
  const rows = [
    { displayName: 'Example One', displayKey: 'pt|live|exampleone', group: 'General' },
    { displayName: 'Example Two', displayKey: 'pt|live|exampletwo', group: 'Sports' },
    { displayName: 'Example One', displayKey: 'other|live|exampleone', group: 'General' },
  ];
  let yields = 0;
  const res = await Trending.computeTokens(rows, 'epoch-key-1', {
    chunkSize: 1,
    yieldFn: async () => { yields++; },
  });
  assert.equal(res.stale, false);
  assert.equal(res.count, 2);
  assert.ok(yields >= 1, 'chunked compute yields to the UI thread');
  const token = await Trending.tokenForTitle('epoch-key-1', 'Example One');
  assert.equal(res.tokenToRow[token], rows[0]);
  assert.equal(res.rowKeyToToken['other|live|exampleone'], token);
  const mapped = Trending.mapTrending([
    { token: 'f'.repeat(64), plays: 99, totalPlays: 99 },
    { token, plays: 7, totalPlays: 12 },
    { token: await Trending.tokenForTitle('epoch-key-1', 'Example Two'),
      plays: 3, totalPlays: 3 },
  ], res.tokenToRow, { threshold: 5, limit: 20 });
  assert.deepEqual(mapped.map((m) => [m.channel.displayName, m.plays]),
    [['Example One', 7]]);
  const stale = await Trending.computeTokens(rows, 'epoch-key-1', {
    isStale: () => true,
  });
  assert.equal(stale.stale, true);
});

test('snapshot slim rows carry logo for thumbnails, no templates/credentials', () => {
  const rows = Snapshot.slimRows([{
    id: '101', displayName: 'Example One', name: 'PT| Example One HD',
    group: 'General', country: 'PT', kind: 'live',
    streamUrlTemplate: '/live/{username}/{password}/101.ts',
    logoPathTemplate: '/logos/example.png',
    logo: 'http://provider.example/logos/example.png',
    variants: [{ name: 'Example One HD', group: 'General' }],
  }, {
    refId: '202', displayName: 'Example Film', name: 'Example Film (2024)',
    group: 'Drama', kind: 'movie',
    streamUrlTemplate: '/movie/{username}/{password}/202.mkv',
  }], { yearOf: () => 2024 });
  /* Logo URL rides inside the E2E ciphertext only (phone thumbnails);
     stream templates/credentials never do. */
  assert.deepEqual(rows[0], {
    id: '101', name: 'Example One', group: 'General', country: 'PT',
    kind: 'live', logo: 'http://provider.example/logos/example.png',
  });
  assert.equal(rows[1].year, 2024);
  assert.equal(rows[1].logo, null);
  const json = JSON.stringify(rows);
  for (const leak of ['{username}', '{password}',
    'streamUrlTemplate', 'logoPathTemplate', 'variants'])
    assert.ok(!json.includes(leak), leak);
});

test('snapshot payload gzips with encoding inside, identity fallback plain', async () => {
  const rows = Snapshot.slimRows(
    [{ displayName: 'Example One', group: 'General', country: 'PT' }]);
  const gz = await Snapshot.buildPayload(rows,
    { generatedAt: '2026-12-26T00:00:00.000Z' });
  if (typeof CompressionStream !== 'undefined') {
    assert.equal(gz.encoding, 'gzip');
    const plain = zlib.gunzipSync(
      Buffer.from(gz.data.replace(/-/g, '+').replace(/_/g, '/'), 'base64'));
    assert.deepEqual(JSON.parse(plain.toString('utf8')).rows, rows);
  }
  const plainPayload = await Snapshot.buildPayload(rows, {
    CompressionStream: function () { throw new Error('no gzip'); },
    prefs: { defaultCountry: 'pt', hideOtherCountries: true,
      visibleCountries: ['pt'], favourites: ['Secret Title'] },
  });
  assert.equal(plainPayload.encoding, 'identity');
  assert.deepEqual(plainPayload.rows, rows);
  /* Country prefs only — favourites/titles never ride the snapshot. */
  assert.deepEqual(plainPayload.prefs, { defaultCountry: 'PT',
    visibleCountries: ['PT'], hideOtherCountries: true });
  assert.equal(Snapshot.logoOf({ logo: 'https://example.com/x.png' }), null);
  assert.equal(Snapshot.logoOf(
    { logo: 'http://cdn.example.org/{username}/x.png' }), null);
  assert.equal(Snapshot.logoOf({ poster: 'https://cdn.example.org/p.jpg' }),
    'https://cdn.example.org/p.jpg');
});

test('snapshot uploader chunks ciphertext 300k, posts sequentially, skips no-key', async () => {
  const posted = [];
  let active = 0, maxActive = 0;
  const uploader = Snapshot.createUploader({
    getPhoneKey: async () => ({ publicKeyJwk: { kty: 'RSA' } }),
    encrypt: async () => ({
      algorithm: 'RSA-OAEP-256+A256GCM', wrappedKey: 'wrapped',
      iv: 'iv', ciphertext: 'a'.repeat(700001),
    }),
    postChunk: async (body) => {
      active++; maxActive = Math.max(maxActive, active);
      await new Promise((r) => setTimeout(r, 1));
      posted.push(body); active--;
    },
    getRows: () => [{ id: '1', name: 'Example One', group: 'General',
      country: 'PT', kind: 'live', logo: null }],
    idGen: () => 'snapshot-1',
  });
  assert.equal(await uploader.uploadNow(), true);
  assert.equal(maxActive, 1, 'chunks post sequentially');
  assert.deepEqual(posted.map((b) => [b.chunkIndex, b.totalChunks,
    b.ciphertext.length]),
    [[0, 3, 300000], [1, 3, 300000], [2, 3, 100001]]);
  for (const body of posted) {
    assert.equal(body.snapshotId, 'snapshot-1');
    assert.equal(body.algorithm, 'RSA-OAEP-256+A256GCM');
    assert.equal(body.wrappedKey, 'wrapped');
    assert.ok(!JSON.stringify(body).includes('Example One'));
  }
  const noKey = Snapshot.createUploader({
    getPhoneKey: async () => null,
    encrypt: async () => { throw new Error('must not encrypt'); },
    postChunk: async () => { throw new Error('must not post'); },
    getRows: () => [{ id: '1', name: 'Example One' }],
  });
  assert.equal(await noKey.uploadNow(), false);
  assert.deepEqual(Snapshot.chunkCiphertext('abcdef', 2), ['ab', 'cd', 'ef']);
  assert.equal(Snapshot.CHUNK_SIZE, 300000);
});

test('crypto relay encryptForPublicKey generalized, encryptForTv alias', async () => {
  assert.equal(Relay.encryptForTv, Relay.encryptForPublicKey);
  const pair = await crypto.subtle.generateKey(
    { name: 'RSA-OAEP', modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true, ['wrapKey', 'unwrapKey']);
  const publicJwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
  const envelope = await Relay.encryptForPublicKey(publicJwk,
    { rows: [{ name: 'Example One' }] });
  assert.equal(envelope.algorithm, 'RSA-OAEP-256+A256GCM');
  assert.ok(envelope.wrappedKey && envelope.iv && envelope.ciphertext);
  assert.ok(!JSON.stringify(envelope).includes('Example One'));
});

test('TV app: no backend catalogue, encrypted prefs/commands, token-only trending', () => {
  const app = read('apps/webos/js/app.js');
  assert.doesNotMatch(app, /\/devices\/'\+deviceId\+'\/catalogue/);
  assert.doesNotMatch(app, /fetchCataloguePages|backendOrPair/);
  assert.doesNotMatch(app, /title:c\.name,group:c\.group/);
  assert.doesNotMatch(app, /nowPlaying:current|favourites:favourites/);
  assert.match(app, /body:JSON\.stringify\(\{status:status\}\)/);
  /* Relay purposes: tv-fetch / credentials / encrypted-import. */
  assert.match(app, /purpose==='encrypted-import'/);
  assert.match(app, /Array\.isArray\(payload\.channels\)/);
  assert.match(app, /function loadPlaylistLocally\(payload\)/);
  assert.match(app, /function localCatalogueRows\(\)/);
  assert.match(app, /onboarding\/ready/);
  /* Full preferences encrypted only; country/topic/order sync
     subset is the sole plaintext record. */
  assert.match(app, /data\.encryptedPreferences/);
  assert.match(app, /decryptRelay\(data\.encryptedPreferences\)/);
  assert.match(app, /sync-preferences/);
  assert.match(app, /SYNC_PREF_FIELDS/);
  /* Encrypted commands + plaintext request_snapshot. */
  assert.match(app, /cmd\.encryptedCommand/);
  assert.match(app, /decryptRelay\(cmd\.encryptedCommand\)/);
  assert.match(app, /cmd\.type==='request_snapshot'/);
  /* Blinded trending: epoch fetch, consent PUT, token-only POST. */
  assert.match(app, /api\('\/trending'\)/);
  assert.match(app, /trending-consent/);
  assert.match(app, /method:'PUT',body:JSON\.stringify\(\{enabled:!!enabled\}\)/);
  assert.match(app, /ensureTrendingConsent\(true\)/);
  assert.match(app, /ensureTrendingConsent\(shareTrending\)/);
  assert.match(app, /\{epochId:epoch\.epochId,token:tok\}/);
  assert.match(app, /computeTokens\(catalogue/);
  assert.match(app, /catalogueIndex\.version\(\)/);
  /* Snapshot: phone key, encrypted chunks, load/refresh triggers. */
  assert.match(app, /\/phone-key/);
  assert.match(app, /\/snapshot\/chunks/);
  assert.match(app, /encryptForPublicKey\(publicKeyJwk,payload\)/);
  assert.ok((app.match(/scheduleSnapshotUpload\(\)/g) || []).length >= 3);
  assert.match(app, /uploadSnapshotNow\(\)/);
  /* Service load carries no backend ids/token anymore. */
  assert.doesNotMatch(app, /apiBase:apiBase\(\),deviceId:deviceId,deviceToken:deviceToken/);
  const html = read('apps/webos/index.html');
  assert.ok(html.includes('js/trending.js'));
  assert.ok(html.includes('js/catalogue-snapshot.js'));
});

test('webOS service: sync module gone, job stores local only', () => {
  assert.ok(!fs.existsSync(path.join(root,
    'apps/webos-service/com.kanalisto.app.service/lib/sync.js')));
  const job = read('apps/webos-service/com.kanalisto.app.service/lib/job.js');
  assert.doesNotMatch(job, /syncCatalogue|require\('\.\/sync'\)|stage: 'syncing'/);
  assert.doesNotMatch(job, /apiBase|deviceToken/);
  assert.match(job, /zero metadata leaves/);
});
