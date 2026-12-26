'use strict';
/* Encrypted-at-rest vault (apps/webos/js/secure-store.js, identical
   copy in apps/tizen/js/): injected fakes only, fake credentials/host.
   Credential-free assertions: no localStorage value may contain the
   fake username, password or provider hostname in plaintext. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..', '..', '..');

const SecureStore = require('../../webos/js/secure-store.js');
const { createSecureStore } = SecureStore;

const SECRETS = {
  providerBase: 'http://provider.example:8080',
  username: 'demo-user',
  password: 'demo-pass',
  deviceToken: 'demo-device-token',
  tvKeyJwk: '{"kty":"EC","d":"demo-private"}',
};

function fakeLocalStorage(seed) {
  const map = new Map(Object.entries(seed || {}));
  return {
    map,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
  };
}

/* Minimal IndexedDB fake: just enough of open/upgrade/transaction/
   get/put for secure-store.js. Values are kept by reference, so a
   stored CryptoKey behaves like the real structured-clone copy for
   encrypt/decrypt purposes. Shared across store instances to model
   persistence across app launches. */
function fakeIndexedDB() {
  const stores = new Map(); // storeName -> Map
  function request(run) {
    const req = {};
    queueMicrotask(() => {
      try {
        req.result = run();
        if (req.onsuccess) req.onsuccess();
      } catch (e) {
        req.error = e;
        if (req.onerror) req.onerror();
      }
    });
    return req;
  }
  return {
    stores,
    open() {
      const req = {};
      queueMicrotask(() => {
        const fresh = stores.size === 0;
        req.result = {
          objectStoreNames: { contains: (n) => stores.has(n) },
          createObjectStore: (n) => { stores.set(n, new Map()); },
          transaction: (name) => ({
            objectStore: () => ({
              get: (k) => request(() => stores.get(name).get(k)),
              put: (v, k) => request(() => { stores.get(name).set(k, v); }),
            }),
          }),
          close: () => {},
        };
        if (fresh && req.onupgradeneeded) req.onupgradeneeded();
        if (req.onsuccess) req.onsuccess();
      });
      return req;
    },
  };
}

function assertNoPlaintextSecrets(storage, label) {
  for (const [k, v] of storage.map) {
    for (const secret of Object.values(SECRETS)) {
      assert.ok(!v.includes(secret),
        `${label}: ${k} leaks plaintext secret`);
    }
    assert.ok(!v.includes('provider.example'),
      `${label}: ${k} leaks provider hostname`);
  }
}

function legacySeed() {
  return {
    'kanalisto.providerBase': SECRETS.providerBase,
    'kanalisto.username': SECRETS.username,
    'kanalisto.password': SECRETS.password,
    'kanalisto.deviceToken': SECRETS.deviceToken,
    'kanalisto.tvKeyJwk': SECRETS.tvKeyJwk,
  };
}

test('webos and tizen secure-store copies are identical', () => {
  const webos = fs.readFileSync(
    path.join(root, 'apps/webos/js/secure-store.js'), 'utf8');
  const tizen = fs.readFileSync(
    path.join(root, 'apps/tizen/js/secure-store.js'), 'utf8');
  assert.equal(tizen, webos);
  assert.equal(globalThis.KanalistoSecureStore, SecureStore);
  assert.equal(typeof createSecureStore, 'function');
});

test('fallback-key mode: set/get roundtrip, no plaintext at rest', async () => {
  const storage = fakeLocalStorage();
  const store = createSecureStore(
    { localStorage: storage, crypto, indexedDB: undefined });
  assert.equal(store.ready, false);
  const snapshot = await store.init();
  assert.equal(store.ready, true);
  assert.equal(store.mode, 'localstorage-key');
  assert.equal(store.persistent, true);
  assert.deepEqual(snapshot, {});

  assert.equal(await store.set('username', SECRETS.username), true);
  assert.equal(await store.set('password', SECRETS.password), true);
  assert.equal(await store.set('providerBase', SECRETS.providerBase), true);
  assert.equal(await store.get('username'), SECRETS.username);
  assert.equal(await store.get('missing'), null);
  assert.deepEqual(await store.all(), {
    username: SECRETS.username,
    password: SECRETS.password,
    providerBase: SECRETS.providerBase,
  });

  const envelope = JSON.parse(storage.map.get('kanalisto.vault.v1'));
  assert.equal(envelope.v, 1);
  assert.equal(envelope.alg, 'AES-GCM');
  assert.ok(envelope.iv && envelope.data);
  const rawKey = Buffer.from(
    storage.map.get('kanalisto.vaultKey.v1'), 'base64');
  assert.equal(rawKey.length, 32);
  assertNoPlaintextSecrets(storage, 'fallback vault');

  /* Survives a "relaunch": new instance, same storage. */
  const relaunched = createSecureStore(
    { localStorage: storage, crypto, indexedDB: undefined });
  await relaunched.init();
  assert.equal(await relaunched.get('password'), SECRETS.password);

  await relaunched.remove('password');
  assert.equal(await relaunched.get('password'), null);
  await relaunched.set('username', null); // null removes
  assert.equal(await relaunched.get('username'), null);
});

test('legacy plaintext keys migrate into vault and are removed', async () => {
  const storage = fakeLocalStorage(legacySeed());
  const store = createSecureStore(
    { localStorage: storage, crypto, indexedDB: undefined });
  const snapshot = await store.init();
  assert.deepEqual(snapshot, SECRETS);
  for (const legacyKey of Object.values(SecureStore.LEGACY_KEYS))
    assert.equal(storage.map.has(legacyKey), false,
      legacyKey + ' plaintext key still present');
  assert.ok(storage.map.has('kanalisto.vault.v1'));
  assertNoPlaintextSecrets(storage, 'migrated vault');
  assert.equal(await store.get('tvKeyJwk'), SECRETS.tvKeyJwk);
});

test('IndexedDB mode: non-extractable key, no key in localStorage', async () => {
  const storage = fakeLocalStorage(legacySeed());
  const idb = fakeIndexedDB();
  const store = createSecureStore(
    { localStorage: storage, crypto, indexedDB: idb });
  await store.init();
  assert.equal(store.mode, 'indexeddb');
  assert.equal(storage.map.has('kanalisto.vaultKey.v1'), false);
  assertNoPlaintextSecrets(storage, 'idb vault');

  const storedKey = idb.stores.get('keys').get('vaultKey.v1');
  assert.ok(storedKey, 'CryptoKey stored in IndexedDB');
  assert.equal(storedKey.extractable, false);
  await assert.rejects(
    crypto.subtle.exportKey('raw', storedKey));

  const relaunched = createSecureStore(
    { localStorage: storage, crypto, indexedDB: idb });
  await relaunched.init();
  assert.equal(relaunched.mode, 'indexeddb');
  assert.deepEqual(await relaunched.all(), SECRETS);
});

test('tampered vault reads empty, locked, ciphertext preserved', async () => {
  const storage = fakeLocalStorage();
  const store = createSecureStore(
    { localStorage: storage, crypto, indexedDB: undefined });
  await store.init();
  await store.set('password', SECRETS.password);

  const envelope = JSON.parse(storage.map.get('kanalisto.vault.v1'));
  const data = Buffer.from(envelope.data, 'base64');
  data[0] ^= 0xff;
  envelope.data = data.toString('base64');
  storage.map.set('kanalisto.vault.v1', JSON.stringify(envelope));

  const relaunched = createSecureStore(
    { localStorage: storage, crypto, indexedDB: undefined });
  assert.deepEqual(await relaunched.init(), {});
  assert.equal(relaunched.locked, true);
  assert.equal(await relaunched.get('password'), null);
  const preserved = storage.map.get('kanalisto.vault.v1');
  assert.equal(await relaunched.set('username', SECRETS.username), false);
  assert.equal(storage.map.get('kanalisto.vault.v1'), preserved,
    'locked write must not overwrite existing ciphertext');
  await relaunched.clear(); /* explicit reset only */
  assert.equal(relaunched.locked, false);
});

test('garbage vault entry reads as empty, never throws', async () => {
  const storage = fakeLocalStorage(
    { 'kanalisto.vault.v1': 'not json at all' });
  const store = createSecureStore(
    { localStorage: storage, crypto, indexedDB: undefined });
  assert.deepEqual(await store.init(), {});
});

test('blob roundtrip and legacy plaintext blob migration', async () => {
  const catalogue = JSON.stringify({
    rows: [{ name: 'Demo Channel', logo: 'http://provider.example/l.png' }],
    user: SECRETS.username,
  });
  const storage = fakeLocalStorage(
    { 'kanalisto.catalogue': catalogue });
  const store = createSecureStore(
    { localStorage: storage, crypto, indexedDB: undefined });
  await store.init();

  const migrated = await store.migratePlain(
    'catalogue', 'kanalisto.catalogue');
  assert.equal(migrated, catalogue);
  assert.equal(storage.map.has('kanalisto.catalogue'), false);
  assert.ok(storage.map.has('kanalisto.enc.catalogue'));
  assertNoPlaintextSecrets(storage, 'encrypted blob');
  assert.equal(await store.decryptBlob('catalogue'), catalogue);
  /* Second migratePlain returns the encrypted copy, no legacy needed. */
  assert.equal(await store.migratePlain(
    'catalogue', 'kanalisto.catalogue'), catalogue);

  assert.equal(await store.encryptBlob('startCache', '{"rows":[]}'), true);
  assert.equal(await store.decryptBlob('startCache'), '{"rows":[]}');
  assert.equal(await store.decryptBlob('nope'), null);
  assert.equal(await store.migratePlain('nope', 'kanalisto.nope'), null);

  /* Tampered blob -> null, no throw. */
  const envelope = JSON.parse(storage.map.get('kanalisto.enc.startCache'));
  envelope.data = Buffer.from('tampered!!').toString('base64');
  storage.map.set('kanalisto.enc.startCache', JSON.stringify(envelope));
  assert.equal(await store.decryptBlob('startCache'), null);

  await store.removeBlob('catalogue');
  assert.equal(await store.decryptBlob('catalogue'), null);
  assert.equal(storage.map.has('kanalisto.enc.catalogue'), false);
});

test('clear wipes vault + legacy plaintext, keeps blobs readable', async () => {
  const storage = fakeLocalStorage(legacySeed());
  const store = createSecureStore(
    { localStorage: storage, crypto, indexedDB: undefined });
  await store.init();
  await store.encryptBlob('catalogue', '{"rows":[]}');
  /* Legacy plaintext reappears (not-yet-migrated code path). */
  storage.map.set('kanalisto.password', SECRETS.password);

  await store.clear();
  assert.deepEqual(await store.all(), {});
  assert.equal(storage.map.has('kanalisto.vault.v1'), false);
  for (const legacyKey of Object.values(SecureStore.LEGACY_KEYS))
    assert.equal(storage.map.has(legacyKey), false);
  assert.equal(await store.decryptBlob('catalogue'), '{"rows":[]}');
  assertNoPlaintextSecrets(storage, 'after clear');
});

test('no SubtleCrypto: memory-only, plaintext still removed', async () => {
  const storage = fakeLocalStorage({
    ...legacySeed(),
    'kanalisto.catalogue': '{"rows":[{"user":"demo-user"}]}',
  });
  const noSubtle = { getRandomValues: crypto.getRandomValues.bind(crypto) };
  const store = createSecureStore(
    { localStorage: storage, crypto: noSubtle, indexedDB: undefined });
  const snapshot = await store.init();
  assert.equal(store.mode, 'memory');
  assert.equal(store.persistent, false);
  assert.deepEqual(snapshot, SECRETS);
  for (const legacyKey of Object.values(SecureStore.LEGACY_KEYS))
    assert.equal(storage.map.has(legacyKey), false,
      legacyKey + ' plaintext key still present');
  /* Nothing secret is written back in plaintext or otherwise. */
  assert.equal(storage.map.has('kanalisto.vault.v1'), false);
  assert.equal(storage.map.has('kanalisto.vaultKey.v1'), false);

  /* Session still works in memory. */
  assert.equal(await store.set('password', 'demo-pass-2'), false);
  assert.equal(await store.get('password'), 'demo-pass-2');
  const plain = await store.migratePlain(
    'catalogue', 'kanalisto.catalogue');
  assert.equal(plain, '{"rows":[{"user":"demo-user"}]}');
  assert.equal(storage.map.has('kanalisto.catalogue'), false);
  assert.equal(await store.decryptBlob('catalogue'), plain);
  assert.equal(storage.map.has('kanalisto.enc.catalogue'), false);

  /* Restart loses it (documented trade-off: re-pair, never plaintext). */
  const relaunched = createSecureStore(
    { localStorage: storage, crypto: noSubtle, indexedDB: undefined });
  assert.deepEqual(await relaunched.init(), {});
});

test('write failure (quota) keeps legacy plaintext for next launch', async () => {
  const storage = fakeLocalStorage(legacySeed());
  const realSet = storage.setItem;
  storage.setItem = (k, v) => {
    if (k === 'kanalisto.vault.v1') throw new Error('quota');
    realSet(k, v);
  };
  const store = createSecureStore(
    { localStorage: storage, crypto, indexedDB: undefined });
  const snapshot = await store.init();
  assert.deepEqual(snapshot, SECRETS); // usable this session
  assert.equal(storage.map.get('kanalisto.password'), SECRETS.password,
    'plaintext kept when encrypted copy could not be persisted');
});

test('IDB unavailable with existing ciphertext: no fallback key minted', async () => {
  const storage = fakeLocalStorage();
  const idb = fakeIndexedDB();
  const first = createSecureStore(
    { localStorage: storage, crypto, indexedDB: idb });
  await first.init();
  await first.set('deviceToken', SECRETS.deviceToken);
  await first.set('prefs', { prefs: { defaultCountry: 'PT' } });
  const vaultBefore = storage.map.get('kanalisto.vault.v1');
  const brokenIdb = { open() { throw new Error('idb down'); } };
  const relaunched = createSecureStore(
    { localStorage: storage, crypto, indexedDB: brokenIdb });
  await relaunched.init();
  assert.equal(relaunched.locked, true);
  assert.equal(storage.map.has('kanalisto.vaultKey.v1'), false,
    'must not mint a fallback key that strands the IDB vault');
  assert.equal(await relaunched.set('username', SECRETS.username), false);
  assert.equal(storage.map.get('kanalisto.vault.v1'), vaultBefore);
  /* IDB back next launch: pairing + Portugal prefs intact. */
  const recovered = createSecureStore(
    { localStorage: storage, crypto, indexedDB: idb });
  await recovered.init();
  assert.equal(await recovered.get('deviceToken'), SECRETS.deviceToken);
  assert.deepEqual(await recovered.get('prefs'),
    { prefs: { defaultCountry: 'PT' } });
});
