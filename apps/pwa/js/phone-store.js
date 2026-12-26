/* Kanalisto phone-local encrypted storage (single responsibility).
   The phone's private key JWK, the slim TV snapshot, preferences,
   favourites and recents live here — encrypted at rest with an
   AES-256-GCM key that is generated non-extractable and kept as a
   CryptoKey in IndexedDB, so page scripts (and a copied database)
   cannot export the wrapping key. Values are AES-GCM ciphertext
   records {v, iv, ciphertext}; plaintext exists only in memory.

   Fallback (documented limitation): when IndexedDB, WebCrypto, or
   CryptoKey structured-clone storage is unavailable (old Safari),
   values fall back to localStorage as plain JSON under the
   "kanalisto.phoneStore." prefix. That fallback is NOT encrypted;
   it exists only so the app still works on such browsers. */
(function (global) {
  'use strict';
  var DB_NAME = 'kanalisto-phone';
  var KEY_ID = 'aes-gcm-v1';
  var LS_PREFIX = 'kanalisto.phoneStore.';

  function b64url(buf) {
    var bytes = new Uint8Array(buf), bin = '';
    for (var i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return global.btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  function fromB64url(text) {
    var b64 = String(text).replace(/-/g, '+').replace(/_/g, '/');
    while (b64.length % 4) b64 += '=';
    var bin = global.atob(b64), bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  }
  function encodeText(text) { return new global.TextEncoder().encode(text); }
  function decodeText(buf) { return new global.TextDecoder().decode(buf); }

  function createAesKey(cryptoObj) {
    /* extractable:false — the key can be used in this origin but
       never exported, even by scripts running on the page. */
    return cryptoObj.subtle.generateKey(
      { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  }
  function encryptValue(cryptoObj, aesKey, value) {
    var iv = cryptoObj.getRandomValues(new Uint8Array(12));
    return cryptoObj.subtle.encrypt({ name: 'AES-GCM', iv: iv }, aesKey,
      encodeText(JSON.stringify(value))).then(function (ciphertext) {
      return { v: 1, iv: b64url(iv), ciphertext: b64url(ciphertext) };
    });
  }
  function decryptValue(cryptoObj, aesKey, record) {
    if (!record || record.v !== 1 || !record.ciphertext) {
      return Promise.resolve(record == null ? null : record);
    }
    return cryptoObj.subtle.decrypt(
      { name: 'AES-GCM', iv: fromB64url(record.iv) }, aesKey,
      fromB64url(record.ciphertext)).then(function (plain) {
      return JSON.parse(decodeText(plain));
    });
  }

  function idbRequest(req) {
    return new Promise(function (resolve, reject) {
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error || new Error('IndexedDB error')); };
    });
  }
  function openDb(indexedDB) {
    return new Promise(function (resolve, reject) {
      var req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = function () {
        var db = req.result;
        if (!db.objectStoreNames.contains('keys')) db.createObjectStore('keys');
        if (!db.objectStoreNames.contains('values')) db.createObjectStore('values');
      };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error || new Error('IndexedDB open failed')); };
      req.onblocked = function () { reject(new Error('IndexedDB blocked')); };
    });
  }
  function idbOp(db, storeName, mode, run) {
    return new Promise(function (resolve, reject) {
      var tx = db.transaction(storeName, mode);
      var req = run(tx.objectStore(storeName));
      var result;
      if (req) {
        req.onsuccess = function () { result = req.result; };
        req.onerror = function () { reject(req.error || new Error('IndexedDB error')); };
      }
      tx.oncomplete = function () { resolve(result); };
      tx.onerror = function () { reject(tx.error || new Error('IndexedDB error')); };
      tx.onabort = function () { reject(tx.error || new Error('IndexedDB aborted')); };
    });
  }

  /* deps injectable for tests: {indexedDB, localStorage, crypto}. */
  function createStore(deps) {
    deps = deps || {};
    var indexedDB = deps.indexedDB !== undefined ? deps.indexedDB : global.indexedDB;
    var localStorage = deps.localStorage !== undefined ? deps.localStorage : global.localStorage;
    var cryptoObj = deps.crypto !== undefined ? deps.crypto : global.crypto;
    var dbPromise = null, keyPromise = null, fallback = false;

    function useFallback() { fallback = true; }
    function canEncrypt() {
      return !fallback && !!indexedDB && !!(cryptoObj && cryptoObj.subtle);
    }
    function db() {
      if (!dbPromise) dbPromise = openDb(indexedDB);
      return dbPromise;
    }
    function aesKey() {
      if (!keyPromise) {
        keyPromise = db().then(function (database) {
          return idbOp(database, 'keys', 'readonly', function (store) {
            return store.get(KEY_ID);
          }).then(function (saved) {
            if (saved) return saved;
            return createAesKey(cryptoObj).then(function (key) {
              /* Storing the CryptoKey itself: structured clone keeps
                 it non-extractable. Browsers that cannot clone
                 CryptoKeys throw here and we fall back. */
              return idbOp(database, 'keys', 'readwrite', function (store) {
                return store.put(key, KEY_ID);
              }).then(function () { return key; });
            });
          });
        });
        keyPromise.catch(function () { keyPromise = null; });
      }
      return keyPromise;
    }
    function lsGet(key) {
      try {
        var raw = localStorage && localStorage.getItem(LS_PREFIX + key);
        return raw ? JSON.parse(raw) : null;
      } catch (e) { return null; }
    }
    function lsSet(key, value) {
      if (!localStorage) return;
      try { localStorage.setItem(LS_PREFIX + key, JSON.stringify(value)); } catch (e) {}
    }
    function lsRemove(key) {
      try { if (localStorage) localStorage.removeItem(LS_PREFIX + key); } catch (e) {}
    }

    function get(key) {
      if (!canEncrypt()) return Promise.resolve(lsGet(key));
      return Promise.all([db(), aesKey()]).then(function (parts) {
        return idbOp(parts[0], 'values', 'readonly', function (store) {
          return store.get(key);
        }).then(function (record) {
          if (record == null) return lsGet(key); // pre-fallback value, if any
          return decryptValue(cryptoObj, parts[1], record);
        });
      }).catch(function () { useFallback(); return lsGet(key); });
    }
    function set(key, value) {
      if (!canEncrypt()) { lsSet(key, value); return Promise.resolve(); }
      return Promise.all([db(), aesKey()]).then(function (parts) {
        return encryptValue(cryptoObj, parts[1], value).then(function (record) {
          return idbOp(parts[0], 'values', 'readwrite', function (store) {
            return store.put(record, key);
          });
        });
      }).then(function () { lsRemove(key); })
        .catch(function () { useFallback(); lsSet(key, value); });
    }
    function remove(key) {
      lsRemove(key);
      if (!canEncrypt()) return Promise.resolve();
      return db().then(function (database) {
        return idbOp(database, 'values', 'readwrite', function (store) {
          return store.delete(key);
        });
      }).catch(function () { useFallback(); });
    }
    return {
      get: get, set: set, remove: remove,
      backend: function () { return canEncrypt() ? 'indexeddb-aes-gcm' : 'localstorage-fallback'; }
    };
  }

  var shared = null;
  function store() {
    if (!shared) shared = createStore();
    return shared;
  }

  var api = {
    createStore: createStore, store: store,
    createAesKey: createAesKey,
    encryptValue: encryptValue, decryptValue: decryptValue
  };
  global.KanalistoPhoneStore = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
