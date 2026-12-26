/* Kanalisto TV encrypted-at-rest vault (single responsibility: storage
 * of TV-only secrets + sensitive snapshots, encrypted before they touch
 * localStorage). Identical copy in apps/tizen/js/secure-store.js.
 *
 * What lives here: providerBase / username / password / deviceToken /
 * tvKeyJwk (migrated out of their legacy plaintext localStorage keys on
 * init) and, via encryptBlob(), catalogue / start-cache snapshots that
 * may embed logo URLs or other provider-derived data. Credentials stay
 * on this TV only — nothing here talks to the network or the backend.
 *
 * Storage format (localStorage):
 *   'kanalisto.vault.v1'      JSON {v:1, alg:'AES-GCM', iv, data}
 *                             iv/data base64; plaintext is the JSON
 *                             object of vault key -> value.
 *   'kanalisto.enc.' + name   same envelope, plaintext is a string.
 *   'kanalisto.vaultKey.v1'   fallback key only (see below).
 * The storage key name is bound as AES-GCM additional data, so a vault
 * envelope cannot be swapped with a blob envelope (or vice versa).
 *
 * Key management, in order:
 *   1. If a fallback key already exists in localStorage, use it. (Once
 *      created it must stay authoritative: switching key sources between
 *      launches would make the existing vault undecryptable.)
 *   2. Else prefer a non-extractable AES-GCM-256 CryptoKey kept in
 *      IndexedDB ('kanalisto-secure' db, 'keys' store, key
 *      'vaultKey.v1'). The key material never enters localStorage and
 *      cannot be exported through the WebCrypto API.
 *   3. Else (no IndexedDB, open fails or times out) generate a random
 *      32-byte key, base64 in localStorage 'kanalisto.vaultKey.v1'.
 *
 * Honest security model — read before overselling this:
 *   - IndexedDB mode protects against plaintext grep, screenshots/logs
 *     leaking values, and extraction of localStorage alone (backup,
 *     profile copy): without the IDB key the ciphertext is useless.
 *   - Fallback mode stores the key next to the ciphertext, so anyone
 *     with a full localStorage dump CAN decrypt. It only stops casual
 *     plaintext exposure (grep, logs, accidental sync/backup of values
 *     in the clear). It is obfuscation-grade, not real key separation.
 *   - Neither mode protects against full device access or compromised
 *     same-origin JS: code running in this app can ask WebCrypto to
 *     decrypt. There is no PIN/biometric gate. This is encryption at
 *     rest against extraction, not a safe against the device owner.
 *
 * No SubtleCrypto (very old TV / insecure context): NEVER fall back to
 * plaintext persistence. The store runs in-memory only for the session:
 * legacy plaintext keys are still migrated into memory and REMOVED from
 * localStorage, get/set/blob calls work until the app closes, and
 * nothing secret is written back. Trade-off, chosen deliberately:
 * after a restart the user must re-pair / re-enter the playlist rather
 * than credentials sitting in plaintext indefinitely. An existing
 * encrypted vault entry is left untouched in this mode (a later launch
 * with SubtleCrypto can still read it); sets do not overwrite it.
 *
 * Failure behaviour: a tampered/corrupt/wrong-key vault or blob reads
 * as empty/null, never throws, and the stored entry is PRESERVED
 * (locked mode): later writes stay in memory and never overwrite the
 * ciphertext, so a transient IndexedDB/key failure on one launch
 * cannot destroy pairing/credentials/prefs for every later launch.
 * Only an explicit clear()/removeBlob() (user reset) discards it.
 * Likewise, when ciphertext already exists but IndexedDB cannot be
 * opened, no fresh fallback key is minted (that key could never read
 * the existing vault and would strand it permanently). Writes that fail (e.g.
 * localStorage quota) keep the value in memory and resolve false
 * instead of throwing into the TV UI; legacy plaintext is only removed
 * after the encrypted copy is actually persisted (memory mode excepted,
 * per above), so a quota failure cannot silently lose credentials.
 *
 * Dependencies are injected (AGENTS.md: dependency inversion):
 * createSecureStore({localStorage, crypto, indexedDB}); omitted fields
 * default to the globals, an explicitly-undefined field means
 * "unavailable". The exported object also delegates to a lazily created
 * default instance for app code that does not need injection. */
(function (global) {
  'use strict';

  var VAULT_KEY = 'kanalisto.vault.v1';
  var FALLBACK_KEY_KEY = 'kanalisto.vaultKey.v1';
  var BLOB_PREFIX = 'kanalisto.enc.';
  var IDB_NAME = 'kanalisto-secure';
  var IDB_STORE = 'keys';
  var IDB_KEY_ID = 'vaultKey.v1';
  var IDB_TIMEOUT_MS = 2500;
  var LEGACY_KEYS = {
    providerBase: 'kanalisto.providerBase',
    username: 'kanalisto.username',
    password: 'kanalisto.password',
    deviceToken: 'kanalisto.deviceToken',
    tvKeyJwk: 'kanalisto.tvKeyJwk'
  };

  /* --- byte helpers (no TextEncoder/btoa assumption on old TVs) --- */
  function utf8Encode(str) {
    if (typeof global.TextEncoder !== 'undefined')
      return new global.TextEncoder().encode(str);
    var bin = unescape(encodeURIComponent(str));
    var out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  function utf8Decode(bytes) {
    if (typeof global.TextDecoder !== 'undefined')
      return new global.TextDecoder().decode(bytes);
    var bin = '';
    for (var i = 0; i < bytes.length; i += 8192)
      bin += String.fromCharCode.apply(null,
        bytes.subarray(i, i + 8192));
    return decodeURIComponent(escape(bin));
  }
  function bytesToBase64(bytes) {
    if (typeof Buffer !== 'undefined')
      return Buffer.from(bytes).toString('base64');
    var bin = '';
    for (var i = 0; i < bytes.length; i += 8192)
      bin += String.fromCharCode.apply(null,
        bytes.subarray(i, i + 8192));
    return global.btoa(bin);
  }
  function base64ToBytes(b64) {
    if (typeof Buffer !== 'undefined')
      return new Uint8Array(Buffer.from(String(b64), 'base64'));
    var bin = global.atob(String(b64));
    var out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  function cloneJson(value) {
    if (value === undefined) return undefined;
    return JSON.parse(JSON.stringify(value));
  }

  function createSecureStore(env) {
    env = env || {};
    var storage = ('localStorage' in env) ? env.localStorage
      : (typeof global.localStorage !== 'undefined'
          ? global.localStorage : null);
    var cryptoObj = ('crypto' in env) ? env.crypto
      : (typeof global.crypto !== 'undefined' ? global.crypto : null);
    var idb = ('indexedDB' in env) ? env.indexedDB
      : (typeof global.indexedDB !== 'undefined'
          ? global.indexedDB : null);
    var subtle = (cryptoObj && cryptoObj.subtle
      && typeof cryptoObj.getRandomValues === 'function')
      ? cryptoObj.subtle : null;

    var data = {};          /* decrypted vault, memory only */
    var memoryBlobs = {};   /* blobs when not persisted (memory mode) */
    var key = null;         /* CryptoKey once resolved */
    var initPromise = null;
    var lockedBlobs = {};   /* existing blob undecryptable: preserve */

    var store = {
      ready: false,
      /* 'indexeddb' | 'localstorage-key' | 'memory' after init */
      mode: null,
      locked: false,
      persistent: false,
      init: init,
      get: get,
      set: set,
      remove: remove,
      clear: clear,
      all: all,
      encryptBlob: encryptBlob,
      decryptBlob: decryptBlob,
      removeBlob: removeBlob,
      migratePlain: migratePlain
    };

    /* localStorage can throw on access/write on some TVs; never let
       storage plumbing crash the caller. */
    function lsGet(k) {
      if (!storage) return null;
      try {
        var v = storage.getItem(k);
        return (v === undefined) ? null : v;
      } catch (e) { return null; }
    }
    function lsSet(k, v) {
      if (!storage) return false;
      try { storage.setItem(k, v); return true; }
      catch (e) { return false; }
    }
    function lsRemove(k) {
      if (!storage) return;
      try { storage.removeItem(k); } catch (e) { /* keep going */ }
    }

    /* --- key resolution --- */
    function importRawKey(bytes) {
      return subtle.importKey('raw', bytes,
        { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
    }
    function fallbackKey(createIfMissing) {
      var existing = lsGet(FALLBACK_KEY_KEY);
      if (existing) {
        var bytes;
        try { bytes = base64ToBytes(existing); } catch (e) { bytes = null; }
        if (bytes && bytes.length === 32)
          return importRawKey(bytes).then(function (k) {
            return { key: k, mode: 'localstorage-key' };
          }, function () { return null; });
        if (!createIfMissing) return Promise.resolve(null);
        /* Corrupt stored key: replace it. Any vault encrypted under the
           old key will read as empty (tamper path), not throw. */
      } else if (!createIfMissing) {
        return Promise.resolve(null);
      }
      var raw = new Uint8Array(32);
      cryptoObj.getRandomValues(raw);
      if (!lsSet(FALLBACK_KEY_KEY, bytesToBase64(raw)))
        return Promise.resolve(null); /* cannot persist key: memory mode */
      return importRawKey(raw).then(function (k) {
        return { key: k, mode: 'localstorage-key' };
      }, function () { return null; });
    }
    function idbRequest(makeRequest) {
      return new Promise(function (resolve, reject) {
        var req;
        try { req = makeRequest(); } catch (e) { reject(e); return; }
        req.onsuccess = function () { resolve(req.result); };
        req.onerror = function () { reject(req.error || new Error('idb')); };
      });
    }
    function idbKey() {
      if (!idb || typeof idb.open !== 'function')
        return Promise.resolve(null);
      var open = new Promise(function (resolve, reject) {
        var req;
        try { req = idb.open(IDB_NAME, 1); }
        catch (e) { reject(e); return; }
        req.onupgradeneeded = function () {
          var db = req.result;
          if (!db.objectStoreNames
              || !db.objectStoreNames.contains(IDB_STORE))
            db.createObjectStore(IDB_STORE);
        };
        req.onsuccess = function () { resolve(req.result); };
        req.onerror = function () { reject(req.error || new Error('idb')); };
        req.onblocked = function () { reject(new Error('idb blocked')); };
      });
      /* Some TVs hang IDB open forever; a hung open must not hang boot.
         On timeout we fall through to the fallback key, which then
         stays authoritative (see header) so launches stay consistent. */
      var timeout = new Promise(function (resolve) {
        var timer = global.setTimeout(function () { resolve(null); },
          IDB_TIMEOUT_MS);
        if (timer && typeof timer.unref === 'function') timer.unref();
      });
      return Promise.race([open, timeout]).then(function (db) {
        if (!db) return null;
        function storeRO() {
          return db.transaction(IDB_STORE, 'readonly')
            .objectStore(IDB_STORE);
        }
        function storeRW() {
          return db.transaction(IDB_STORE, 'readwrite')
            .objectStore(IDB_STORE);
        }
        return idbRequest(function () {
          return storeRO().get(IDB_KEY_ID);
        }).then(function (existing) {
          if (existing && existing.type === 'secret'
              && existing.algorithm
              && existing.algorithm.name === 'AES-GCM')
            return { key: existing, mode: 'indexeddb' };
          return subtle.generateKey(
            { name: 'AES-GCM', length: 256 }, false,
            ['encrypt', 'decrypt']
          ).then(function (generated) {
            return idbRequest(function () {
              return storeRW().put(generated, IDB_KEY_ID);
            }).then(function () {
              /* Re-read and adopt whatever is stored, so a concurrent
                 first launch cannot leave us encrypting under a key
                 that was overwritten by the other instance. */
              return idbRequest(function () {
                return storeRO().get(IDB_KEY_ID);
              }).then(function (stored) {
                return { key: stored || generated, mode: 'indexeddb' };
              }, function () {
                return { key: generated, mode: 'indexeddb' };
              });
            });
          });
        }).then(function (result) {
          if (db.close) try { db.close(); } catch (e) { /* ignore */ }
          return result;
        }, function () {
          if (db.close) try { db.close(); } catch (e) { /* ignore */ }
          return null;
        });
      }, function () { return null; });
    }
    function hasCiphertext() {
      return !!(lsGet(VAULT_KEY) || lsGet(BLOB_PREFIX + 'startCache')
        || lsGet(BLOB_PREFIX + 'catalogue'));
    }
    function resolveKey() {
      if (!subtle || !storage) return Promise.resolve(null);
      /* Existing fallback key wins over IDB (stability, see header). */
      return fallbackKey(false).then(function (fb) {
        if (fb) return fb;
        /* Retry IDB when ciphertext exists: one slow/hung open on an
           upgrade launch must not flip the key source. */
        var attempts = hasCiphertext() ? 3 : 1;
        function tryIdb(n) {
          return idbKey().then(function (fromIdb) {
            if (fromIdb || n >= attempts) return fromIdb;
            return tryIdb(n + 1);
          });
        }
        return tryIdb(1).then(function (fromIdb) {
          if (fromIdb) return fromIdb;
          /* Ciphertext exists but its IDB key is unreachable: locked
             memory mode, preserve ciphertext. Minting a fallback key
             here permanently strands the existing vault (0.6.64:
             pairing + Portugal prefs lost, catalogue still local). */
          if (hasCiphertext()) return null;
          return fallbackKey(true);
        });
      });
    }

    /* --- envelope encrypt/decrypt --- */
    function encryptText(aad, plaintext) {
      var iv = new Uint8Array(12);
      cryptoObj.getRandomValues(iv);
      return subtle.encrypt(
        { name: 'AES-GCM', iv: iv, additionalData: utf8Encode(aad) },
        key, utf8Encode(plaintext)
      ).then(function (cipher) {
        return JSON.stringify({
          v: 1, alg: 'AES-GCM',
          iv: bytesToBase64(iv),
          data: bytesToBase64(new Uint8Array(cipher))
        });
      });
    }
    /* Resolves plaintext string, or null for missing/tampered/corrupt/
       wrong-key. Never rejects. */
    function decryptText(aad, envelopeJson) {
      if (!key || !envelopeJson) return Promise.resolve(null);
      var envObj;
      try { envObj = JSON.parse(envelopeJson); }
      catch (e) { return Promise.resolve(null); }
      if (!envObj || envObj.v !== 1 || envObj.alg !== 'AES-GCM'
          || typeof envObj.iv !== 'string'
          || typeof envObj.data !== 'string')
        return Promise.resolve(null);
      var iv, cipher;
      try {
        iv = base64ToBytes(envObj.iv);
        cipher = base64ToBytes(envObj.data);
      } catch (e) { return Promise.resolve(null); }
      return subtle.decrypt(
        { name: 'AES-GCM', iv: iv, additionalData: utf8Encode(aad) },
        key, cipher
      ).then(function (plain) {
        try { return utf8Decode(new Uint8Array(plain)); }
        catch (e) { return null; }
      }, function () { return null; });
    }

    function persistVault() {
      if (!key || store.locked) return Promise.resolve(false);
      return encryptText(VAULT_KEY, JSON.stringify(data))
        .then(function (envelope) {
          return lsSet(VAULT_KEY, envelope);
        }, function () { return false; });
    }

    /* Move legacy plaintext keys into the vault. Plaintext is removed
       only once the encrypted vault is persisted — except memory mode,
       where removal is the whole point (see header). */
    function migrateLegacy() {
      var found = {};
      var any = false;
      Object.keys(LEGACY_KEYS).forEach(function (name) {
        var v = lsGet(LEGACY_KEYS[name]);
        if (v !== null && v !== '') { found[name] = v; any = true; }
        else if (v === '') lsRemove(LEGACY_KEYS[name]);
      });
      if (!any) return Promise.resolve();
      Object.keys(found).forEach(function (name) {
        /* Legacy plaintext is what the old app last wrote, so it wins
           over a stale vault copy of the same field. */
        data[name] = found[name];
      });
      return persistVault().then(function (persisted) {
        if (persisted || (!key && !store.locked)) {
          Object.keys(found).forEach(function (name) {
            lsRemove(LEGACY_KEYS[name]);
          });
        }
        /* else: quota/write failure — keep plaintext for next launch
           rather than losing the credentials outright. */
      });
    }

    function doInit() {
      return resolveKey().then(function (resolved) {
        if (resolved) {
          key = resolved.key;
          store.mode = resolved.mode;
          store.persistent = true;
        } else {
          key = null;
          store.locked = hasCiphertext();
          store.mode = store.locked ? 'locked' : 'memory';
          store.persistent = false;
        }
        if (!key) {
          /* Memory mode: keep any in-session data, migrate+remove
             plaintext, leave an existing encrypted vault untouched. */
          return migrateLegacy();
        }
        return decryptText(VAULT_KEY, lsGet(VAULT_KEY))
          .then(function (plain) {
            var parsed = null;
            if (plain !== null) {
              try { parsed = JSON.parse(plain); } catch (e) { /* empty */ }
            }
            data = (parsed && typeof parsed === 'object'
              && !Array.isArray(parsed)) ? parsed : {};
            if (lsGet(VAULT_KEY) && plain === null) {
              /* Wrong key / corrupt vault: preserve, never overwrite. */
              store.locked = true;
              store.mode = 'locked';
              store.persistent = false;
            }
            return migrateLegacy();
          });
      }).then(function () {
        store.ready = true;
        return cloneJson(data);
      });
    }

    function init() {
      if (store.ready) {
        /* Re-check for legacy plaintext written by not-yet-migrated
           code paths during the transition; cheap and idempotent. */
        return migrateLegacy().then(function () {
          return cloneJson(data);
        });
      }
      if (!initPromise) {
        initPromise = doInit().then(function (snapshot) {
          return snapshot;
        }, function () {
          /* init must not brick boot: degrade to memory mode. */
          key = null;
          store.mode = 'memory';
          store.persistent = false;
          store.ready = true;
          return cloneJson(data);
        });
      }
      return initPromise;
    }
    function ensureInit() {
      return store.ready ? Promise.resolve() : init();
    }

    /* Values are normally strings (credentials, tokens, JWK JSON);
       any JSON-serializable value round-trips. get resolves null for
       a missing key. set(key, null|undefined) removes the key.
       set/remove/clear resolve true when persisted, false when the
       value is held in memory only (memory mode or write failure). */
    function get(name) {
      return ensureInit().then(function () {
        return Object.prototype.hasOwnProperty.call(data, name)
          ? cloneJson(data[name]) : null;
      });
    }
    function set(name, value) {
      return ensureInit().then(function () {
        if (value === null || value === undefined) delete data[name];
        else data[name] = cloneJson(value);
        return persistVault();
      });
    }
    function remove(name) {
      return ensureInit().then(function () {
        delete data[name];
        return persistVault();
      });
    }
    /* Wipes vault contents, the vault entry and any legacy plaintext
       keys. Keeps the encryption key and encrypted blobs (catalogue
       snapshots are the app's own wipe list to clear via removeBlob);
       keeping the key means blobs stay readable after a re-pair. */
    function clear() {
      return ensureInit().then(function () {
        data = {};
        store.locked = false; /* explicit user reset only */
        lsRemove(VAULT_KEY);
        Object.keys(LEGACY_KEYS).forEach(function (name) {
          lsRemove(LEGACY_KEYS[name]);
        });
        return store.persistent;
      });
    }
    function all() {
      return ensureInit().then(function () { return cloneJson(data); });
    }

    /* --- encrypted blobs (catalogue / start-cache snapshots) --- */
    function blobStorageKey(name) { return BLOB_PREFIX + name; }
    function encryptBlob(name, plaintext) {
      return ensureInit().then(function () {
        var text = String(plaintext);
        if (!key || lockedBlobs[name]
            || (store.locked && lsGet(blobStorageKey(name)))) {
          memoryBlobs[name] = text; return false;
        }
        return encryptText(blobStorageKey(name), text)
          .then(function (envelope) {
            var ok = lsSet(blobStorageKey(name), envelope);
            if (!ok) memoryBlobs[name] = text;
            else delete memoryBlobs[name];
            return ok;
          }, function () {
            memoryBlobs[name] = text;
            return false;
          });
      });
    }
    function decryptBlob(name) {
      return ensureInit().then(function () {
        if (Object.prototype.hasOwnProperty.call(memoryBlobs, name))
          return memoryBlobs[name];
        var existing = lsGet(blobStorageKey(name));
        return decryptText(blobStorageKey(name), existing)
          .then(function (plain) {
            if (plain === null && existing) lockedBlobs[name] = true;
            return plain;
          });
      });
    }
    function removeBlob(name) {
      return ensureInit().then(function () {
        delete memoryBlobs[name];
        delete lockedBlobs[name];
        lsRemove(blobStorageKey(name));
        return store.persistent;
      });
    }
    /* Legacy plaintext snapshot -> encrypted blob. Resolves the
       plaintext string (so the caller can use it immediately) or null
       when neither an encrypted blob nor the legacy key exists.
       Legacy plaintext is removed once the encrypted copy is
       persisted, or immediately in memory mode (held in memory only;
       gone after restart, caller re-fetches). On a write failure the
       legacy key is kept so the snapshot is not lost. */
    function migratePlain(name, legacyKey) {
      return ensureInit().then(function () {
        return decryptBlob(name).then(function (existing) {
          if (existing !== null) {
            if (legacyKey) lsRemove(legacyKey);
            return existing;
          }
          var plain = legacyKey ? lsGet(legacyKey) : null;
          if (plain === null) return null;
          return encryptBlob(name, plain).then(function (persisted) {
            if (persisted || (!key && !store.locked)) lsRemove(legacyKey);
            return plain;
          });
        });
      });
    }

    return store;
  }

  /* Default instance for app code; tests and DI callers use the
     factory. Created lazily so importing in Node (no localStorage)
     has no side effects. */
  var defaultStore = null;
  function defaults() {
    if (!defaultStore) defaultStore = createSecureStore();
    return defaultStore;
  }
  var api = {
    createSecureStore: createSecureStore,
    init: function () { return defaults().init(); },
    get: function (k) { return defaults().get(k); },
    set: function (k, v) { return defaults().set(k, v); },
    remove: function (k) { return defaults().remove(k); },
    clear: function () { return defaults().clear(); },
    all: function () { return defaults().all(); },
    encryptBlob: function (n, s) { return defaults().encryptBlob(n, s); },
    decryptBlob: function (n) { return defaults().decryptBlob(n); },
    removeBlob: function (n) { return defaults().removeBlob(n); },
    migratePlain: function (n, l) { return defaults().migratePlain(n, l); },
    VAULT_KEY: VAULT_KEY,
    FALLBACK_KEY_KEY: FALLBACK_KEY_KEY,
    BLOB_PREFIX: BLOB_PREFIX,
    LEGACY_KEYS: LEGACY_KEYS
  };
  Object.defineProperty(api, 'ready', {
    enumerable: true,
    get: function () { return !!defaultStore && defaultStore.ready; }
  });
  Object.defineProperty(api, 'locked', {
    enumerable: true,
    get: function () { return !!defaultStore && defaultStore.locked; }
  });
  Object.defineProperty(api, 'mode', {
    enumerable: true,
    get: function () { return defaultStore ? defaultStore.mode : null; }
  });

  global.KanalistoSecureStore = api;
  if (typeof module !== 'undefined' && module.exports)
    module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
