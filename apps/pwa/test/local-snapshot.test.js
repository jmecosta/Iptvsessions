'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const nodeCrypto = require('node:crypto');
const KanalistoCrypto = require('../js/crypto-relay');
const PhoneStore = require('../js/phone-store');

const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const sw = fs.readFileSync(path.join(root, 'sw.js'), 'utf8');

test('no backend catalogue metadata calls anywhere in the PWA', () => {
  assert.doesNotMatch(html, /\/catalogue/);
  assert.doesNotMatch(html, /catalogues/);
  assert.doesNotMatch(html, /fetchBrowse|loadPairedCatalogue|serverRaw/);
  assert.doesNotMatch(sw, /catalogues/);
  // Admin/account show no catalogue counts or lists.
  assert.doesNotMatch(html, /u\.catalogues|d\.catalogues|info\.catalogue/);
});

test('snapshot sync: phone key, request command, poll, ack-delete', () => {
  assert.ok(html.includes('"/auth/me/phone-key"'));
  assert.ok(html.includes('body:JSON.stringify({publicKeyJwk:record.publicJwk})'));
  assert.ok(html.includes('ensurePhoneKeyPair(getPhoneStore())'));
  assert.ok(html.includes('sendCommand("request_snapshot")'));
  assert.ok(html.includes('"/devices/"+deviceId+"/snapshot"'));
  assert.ok(html.includes('{method:"DELETE"}')); // ack-delete relay
  assert.ok(html.includes('id="snapshotStatus"'));
  assert.ok(html.includes('Downloading TV snapshot'));
  assert.ok(html.includes('manifest.complete===false')); // wait for all chunks
  assert.ok(html.includes('SNAPSHOT_STALE_MS'));
  assert.ok(html.includes('getPhoneStore().set("snapshot:"+deviceId'));
  // showRemote (login/pair path) triggers the sync; account TV adopted.
  assert.ok(html.includes('ensureSnapshot({})'));
  assert.ok(html.includes('bestAccountDevice(data.devices)'));
  assert.ok(html.includes('js/phone-store.js?v=2026.12.26.56'));
  assert.ok(sw.includes('phone-store.js'));
});

test('browse/search/customize/remote are local-snapshot only', () => {
  assert.ok(html.includes('catalogueMode="snapshot"'));
  assert.ok(html.includes('Your TV snapshot'));
  assert.ok(html.includes('channels=setChannels(raw.map(c=>({...c})))'));
  assert.ok(html.includes('summarizeLocal(raw)'));
  assert.ok(html.includes('customSummary={countries:snapshotCountries'));
  assert.ok(html.includes('channels.filter(c=>(c._search||"").includes(q))'));
  assert.ok(html.includes('id="loadMoreBtn"'));
  assert.ok(html.includes('localLimit+=240'));
  // Slim rows: logo URL kept for thumbnails (ciphertext/phone only);
  // no templates/credentials are kept from a snapshot.
  const slim = html.slice(html.indexOf('function slimChannel'),
    html.indexOf('function snapshotRowsFromPayload'));
  assert.ok(slim.includes('out.logo=logo'));
  assert.doesNotMatch(slim, /streamUrlTemplate|logoPathTemplate|providerBase/);
});

test('demo only unpaired + labelled; paired waits, never fake cards', () => {
  assert.ok(html.includes('DEMO catalogue'));
  assert.ok(html.includes('sampleChannels()'));
  assert.ok(!html.includes('demoBanner'), 'no yellow demo banner');
  assert.ok(html.includes('.posterArt.demoArt::after'), 'DEMO badge on artwork');
  assert.ok(html.includes('function useWaiting(label)'));
  assert.ok(html.includes('no demo channels while a TV is paired'));
  assert.ok(html.includes('if(typeof paired!=="undefined" && paired){ useWaiting(); return; }'));
  assert.ok(html.includes('if(catalogueMode==="demo") useWaiting();'));
  assert.doesNotMatch(html, /waiting for this TV's snapshot\. Demo channels/);
  /* Portugal/default country applied before snapshot render. */
  assert.ok(html.includes('snapshotPrefsFromPayload(decrypted.payload)'));
  assert.ok(html.includes('activeCountry=snapPrefs.defaultCountry'));
  assert.ok(html.includes('channels.find(c=>activeCountry==="All"'));
  assert.ok(html.includes('legacySnapshot'));
});

test('encrypted prefs and remote commands; plaintext controls only', () => {
  assert.ok(html.includes('const encryptedPreferences=await KanalistoCrypto.encryptForTv('));
  assert.ok(html.includes('body:JSON.stringify({encryptedPreferences})'));
  assert.ok(html.includes('getPhoneStore().set("preferences:"+paired.deviceId,customPrefs)'));
  assert.doesNotMatch(html, /body:JSON\.stringify\(\{preferences:customPrefs\}\)/);
  assert.ok(html.includes('const encryptedCommand = await KanalistoCrypto.encryptForTv('));
  assert.ok(html.includes('body = { encryptedCommand }'));
  assert.ok(html.includes('kind: KanalistoTopics.kindOf(channel)'));
  assert.ok(html.includes('body = { type }')); // pause/stop/zap/request_snapshot
  assert.doesNotMatch(html, /streamUrlTemplate:channelTemplate/);
  // Favourites/recents plaintext localStorage is migrated away.
  assert.ok(html.includes('localStorage.removeItem("kanalisto_favourites")'));
  assert.ok(html.includes('store.set("favourites.v1",favourites)'));
});

test('playlist add: tv-fetch URL only, encrypted-import upload/paste', () => {
  assert.ok(html.includes('mode: "tv-fetch", encryptedCredentials'));
  assert.ok(html.includes('mode: "encrypted-import", encryptedCredentials'));
  assert.ok(html.includes('{ channels: channelsMeta, credentials: full }'));
  assert.doesNotMatch(html, /providerHash/);
  assert.doesNotMatch(html, /\/playlist\/fetch/);
  assert.ok(html.includes('Reading channels on this phone'));
  assert.ok(html.includes('Sending encrypted import to TV'));
  assert.ok(html.includes('finishAddProgress(channelsMeta.length)'));
});

test('blinded trending: consent PUT, token-only play, local matching', () => {
  assert.ok(html.includes('"/auth/me/trending-consent"'));
  assert.ok(html.includes('body:JSON.stringify({enabled:shareTrending})'));
  assert.ok(html.includes('body:JSON.stringify({epochId:trendingEpoch.epochId,token})'));
  assert.doesNotMatch(html, /trending\/play",\{method:"POST",body:JSON\.stringify\(\{title/);
  assert.ok(html.includes('matchTrendingTokens(trendingRows,trendingEpoch)'));
  assert.ok(html.includes('KanalistoCrypto.normalizeTrendingTitle(title)'));
  assert.ok(html.includes('threshold'));
});

test('trending normalization + token match the TV spec', async () => {
  assert.equal(KanalistoCrypto.normalizeTrendingTitle('PT| Example One HD'), 'example one');
  assert.equal(KanalistoCrypto.normalizeTrendingTitle('[FI] Example Two [FHD]'), 'example two');
  assert.equal(KanalistoCrypto.normalizeTrendingTitle('Example Three PT'), 'example three');
  assert.equal(KanalistoCrypto.normalizeTrendingTitle('Film (2024) 4K'), 'film');
  const expected = nodeCrypto.createHash('sha256')
    .update('epoch-key:exampleone').digest('hex');
  assert.equal(await KanalistoCrypto.trendingToken('epoch-key', 'PT| Example One HD'), expected);
  const candidates = await KanalistoCrypto.trendingTokenCandidates('epoch-key', 'Example One');
  assert.ok(candidates.includes(expected));
});

async function gzipB64url(text) {
  const stream = new Blob([new TextEncoder().encode(text)]).stream()
    .pipeThrough(new CompressionStream('gzip'));
  const buf = Buffer.from(await new Response(stream).arrayBuffer());
  return buf.toString('base64url');
}

test('phone keypair + snapshot chunks decrypt (gzip and identity)', async () => {
  const saved = new Map();
  const store = {
    get: async (k) => saved.get(k) || null,
    set: async (k, v) => { saved.set(k, v); },
  };
  const phone = await KanalistoCrypto.ensurePhoneKeyPair(store);
  assert.ok(phone.publicJwk && phone.privateJwk);
  assert.ok(saved.has('phoneKeyPair.v1'), 'private JWK kept in phone store only');

  const rows = [{ id: '1', name: 'Example One', group: 'FI: General',
    country: 'FI', kind: 'live', logo: null }];
  for (const payload of [
    { version: 1, encoding: 'gzip', rowCount: 1,
      data: await gzipB64url(JSON.stringify({ rows })) },
    { version: 1, encoding: 'identity', rowCount: 1, rows },
  ]) {
    const envelope = await KanalistoCrypto.encryptForPublicKey(phone.publicJwk, payload);
    // TV chunker splits the base64url ciphertext string at odd sizes.
    const parts = [];
    for (let i = 0; i < envelope.ciphertext.length; i += 37)
      parts.push(envelope.ciphertext.slice(i, i + 37));
    const chunks = parts.map((ciphertext, chunkIndex) => ({
      chunkIndex, totalChunks: parts.length, algorithm: envelope.algorithm,
      wrappedKey: envelope.wrappedKey, iv: envelope.iv, ciphertext,
    })).reverse(); // out of order on the wire is fine
    // Backend shape: manifest fields top-level + chunks.
    const response = { snapshotId: 'snap-1', totalChunks: parts.length,
      received: parts.length, complete: true, chunks };
    const decrypted = await KanalistoCrypto.decryptSnapshotResponse(
      response, phone.privateJwk);
    assert.equal(decrypted.snapshotId, 'snap-1');
    assert.deepEqual(decrypted.payload.rows, rows);
  }
  // {snapshot:{chunks}} wrapper is handled defensively too.
  const normalized = KanalistoCrypto.normalizeSnapshotResponse(
    { snapshot: { snapshotId: 's2', chunks: [{ chunkIndex: 0, ciphertext: 'AA' }] } });
  assert.equal(normalized.snapshotId, 's2');
  assert.equal(normalized.chunks.length, 1);
  assert.throws(() => KanalistoCrypto.reassembleChunks(
    [{ chunkIndex: 1, totalChunks: 2, ciphertext: 'AA' }], {}), /incomplete|missing/);
});

test('phone store: non-extractable AES key, ciphertext at rest', async () => {
  const key = await PhoneStore.createAesKey(globalThis.crypto);
  assert.equal(key.extractable, false);
  const record = await PhoneStore.encryptValue(globalThis.crypto, key,
    { name: 'Example One', secret: 'fake-value' });
  assert.ok(!JSON.stringify(record).includes('Example One'));
  assert.ok(!JSON.stringify(record).includes('fake-value'));
  assert.deepEqual(
    await PhoneStore.decryptValue(globalThis.crypto, key, record),
    { name: 'Example One', secret: 'fake-value' });
  // Documented fallback when IndexedDB is unavailable.
  const backing = new Map();
  const fakeLocalStorage = {
    getItem: (k) => backing.get(k) ?? null,
    setItem: (k, v) => backing.set(k, v),
    removeItem: (k) => backing.delete(k),
  };
  const store = PhoneStore.createStore(
    { indexedDB: null, localStorage: fakeLocalStorage, crypto: globalThis.crypto });
  assert.equal(store.backend(), 'localstorage-fallback');
  await store.set('k', { a: 1 });
  assert.deepEqual(await store.get('k'), { a: 1 });
  await store.remove('k');
  assert.equal(await store.get('k'), null);
});

test('PWA build bumped for demo/thumbnail fix', () => {
  assert.ok(html.includes('Kanalisto build 2026.12.26.56'));
});

test('email UI hidden until mailer configured', () => {
  assert.ok(html.includes('id="resendVerifyBtn"'));
  assert.ok(html.includes('class="btn secondary hidden" id="resendVerifyBtn"'));
  assert.ok(html.includes('class="btn secondary hidden" id="totpResetEmailBtn"'));
  assert.ok(html.includes('mailerEnabled = !!data.mailerEnabled'));
  assert.ok(html.includes('$("totpResetEmailBtn").classList.toggle("hidden", !mailerEnabled)'));
});

test('privacy card + opt-in popularity prompt in Account', () => {
  assert.ok(html.includes('id="privacyCard"'));
  assert.ok(html.includes('Help improve “Popular in your list”?'));
  assert.ok(html.includes('Optional and off by default'));
  assert.ok(html.includes('never a title, group, credentials, provider, stream address or exact play time'));
  assert.ok(html.includes('Turn it off again here any time'));
  assert.ok(html.includes('never catalogue metadata or card details (Paddle handles payment)'));
  // Toggle lives in the Account privacy card, not buried in Advanced.
  assert.ok(html.indexOf('id="privacyCard"') < html.indexOf('id="trendingToggle"'));
  assert.ok(html.indexOf('id="trendingToggle"') < html.indexOf('id="view-admin"'));
  assert.equal((html.match(/id="trendingToggle"/g) || []).length, 1);
});
