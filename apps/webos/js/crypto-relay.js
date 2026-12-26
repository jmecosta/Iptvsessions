/* Kanalisto credential relay crypto (single responsibility).
   TV: generates a keypair, registers the PUBLIC key at pairing, decrypts
   the one-time relay locally. Phone: encrypts {providerBase, username,
   password} to the TV public key. Backend only relays ciphertext.
   Hybrid: AES-256-GCM payload + RSA-OAEP-256 key wrap, or ECDH P-256
   derived AES-GCM key when RSA-OAEP is unavailable.
   NOTE: the TV private key JWK is kept in the encrypted secure-store
   vault (AES-GCM, non-extractable IndexedDB key when available) so
   pairing survives restarts without plaintext at rest; legacy
   plaintext entries migrate on boot. Never send the private key
   anywhere. */
(function (global) {
  'use strict';
  var subtle = global.crypto && global.crypto.subtle;
  var LS_KEY = 'kanalisto.tvKeyJwk';

  function available() { return !!subtle; }
  function b64url(buf) {
    /* Chunked: snapshot ciphertexts are ~1 MB, a per-byte string
       concat loop stalls the TV UI thread. */
    var bytes = new Uint8Array(buf), bin = '';
    for (var i = 0; i < bytes.length; i += 8192)
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
    return global.btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  function fromB64url(text) {
    var b64 = String(text).replace(/-/g, '+').replace(/_/g, '/');
    while (b64.length % 4) b64 += '=';
    var bin = global.atob(b64), bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  }
  function encodeText(text) {
    if (global.TextEncoder) return new global.TextEncoder().encode(text);
    return fromB64url(global.btoa(unescape(encodeURIComponent(text))).replace(/\+/g, '-').replace(/\//g, '_'));
  }
  function decodeText(buf) {
    if (global.TextDecoder) return new global.TextDecoder().decode(buf);
    var bytes = new Uint8Array(buf), bin = '';
    for (var i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return decodeURIComponent(escape(global.atob(bin)));
  }
  function unavailableError() {
    return new Error('This TV browser has no WebCrypto, so playlist credentials cannot be delivered safely. ' +
      'Update the TV firmware/app, or use a newer TV. Kanalisto never sends credentials in plaintext.');
  }

  function generateKeyPair() {
    if (!available()) return Promise.reject(unavailableError());
    return subtle.generateKey(
      { name: 'RSA-OAEP', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
      true, ['wrapKey', 'unwrapKey']
    ).catch(function () {
      return subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveKey']);
    });
  }

  /* TV side: load or create the persistent keypair. Resolves {publicJwk}. */
  function ensureTvKeyPair() {
    if (!available()) return Promise.reject(unavailableError());
    var vault = global.KanalistoSecureStore;
    var load = vault && vault.init ? vault.init().then(function () {
      /* Secure-store get() is async: awaiting it is what makes the
         same keypair survive restarts (a sync read saw a Promise,
         generated a fresh pair, and relay decrypt then failed). */
      return vault.get('tvKeyJwk');
    }).then(function (rec) {
      if (rec && rec.publicJwk && rec.privateJwk) return rec;
      var legacy = null;
      try { legacy = JSON.parse(global.localStorage.getItem(LS_KEY) || 'null'); } catch (e) { legacy = null; }
      if (legacy && legacy.publicJwk && legacy.privateJwk) {
        vault.set('tvKeyJwk', legacy);
        try { global.localStorage.removeItem(LS_KEY); } catch (e) { /* ignore */ }
        return legacy;
      }
      return null;
    }).catch(function () { return null; }) : Promise.resolve(null);
    return load.then(function (saved) {
      if (saved) return saved;
      return generateKeyPair().then(function (pair) {
        return Promise.all([
          subtle.exportKey('jwk', pair.publicKey),
          subtle.exportKey('jwk', pair.privateKey)
        ]).then(function (jwks) {
          var record = { publicJwk: jwks[0], privateJwk: jwks[1] };
          if (vault && vault.set) vault.set('tvKeyJwk', record);
          else {
            try { global.localStorage.setItem(LS_KEY, JSON.stringify(record)); } catch (e) { /* in-memory only */ }
          }
          return record;
        });
      });
    });
  }

  function importTvPrivateKey(privateJwk) {
    if (privateJwk.kty === 'RSA') {
      return subtle.importKey('jwk', privateJwk, { name: 'RSA-OAEP', hash: 'SHA-256' }, false, ['unwrapKey']);
    }
    return subtle.importKey('jwk', privateJwk, { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveKey']);
  }

  /* TV side: decrypt a relay fetched from the backend. Resolves payload. */
  function decryptRelay(relay) {
    if (!available()) return Promise.reject(unavailableError());
    return ensureTvKeyPair().then(function (record) {
      return importTvPrivateKey(record.privateJwk);
    }).then(function (privateKey) {
      var aesKeyPromise;
      if (relay.algorithm.indexOf('RSA') === 0) {
        aesKeyPromise = subtle.unwrapKey('raw', fromB64url(relay.wrappedKey), privateKey,
          { name: 'RSA-OAEP' }, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
      } else {
        aesKeyPromise = subtle.importKey('jwk', relay.ephemeralPublicKeyJwk,
          { name: 'ECDH', namedCurve: 'P-256' }, false, []).then(function (ephPub) {
          return subtle.deriveKey({ name: 'ECDH', public: ephPub }, privateKey,
            { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
        });
      }
      return aesKeyPromise.then(function (aesKey) {
        return subtle.decrypt({ name: 'AES-GCM', iv: fromB64url(relay.iv) }, aesKey, fromB64url(relay.ciphertext));
      });
    }).then(function (plain) { return JSON.parse(decodeText(plain)); });
  }

  /* Encrypt payload to any peer public key JWK (phone -> TV relay,
     TV -> phone catalogue snapshot). Backend only relays ciphertext. */
  function encryptForPublicKey(publicJwk, payload) {
    if (!available()) return Promise.reject(unavailableError());
    if (!publicJwk) return Promise.reject(new Error('Peer has no encryption key. Update the app and pair again.'));
    var iv = global.crypto.getRandomValues(new Uint8Array(12));
    var data = encodeText(JSON.stringify(payload));
    if (publicJwk.kty === 'RSA') {
      return subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt']).then(function (aesKey) {
        return subtle.encrypt({ name: 'AES-GCM', iv: iv }, aesKey, data).then(function (ciphertext) {
          return subtle.importKey('jwk', publicJwk, { name: 'RSA-OAEP', hash: 'SHA-256' }, false, ['wrapKey'])
            .then(function (pub) { return subtle.wrapKey('raw', aesKey, pub, { name: 'RSA-OAEP' }); })
            .then(function (wrappedKey) {
              return {
                algorithm: 'RSA-OAEP-256+A256GCM',
                wrappedKey: b64url(wrappedKey), iv: b64url(iv), ciphertext: b64url(ciphertext)
              };
            });
        });
      });
    }
    return subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveKey']).then(function (eph) {
      return subtle.importKey('jwk', publicJwk, { name: 'ECDH', namedCurve: 'P-256' }, false, [])
        .then(function (tvPub) {
          return subtle.deriveKey({ name: 'ECDH', public: tvPub }, eph.privateKey,
            { name: 'AES-GCM', length: 256 }, false, ['encrypt']);
        }).then(function (shared) {
          return subtle.encrypt({ name: 'AES-GCM', iv: iv }, shared, data);
        }).then(function (ciphertext) {
          return subtle.exportKey('jwk', eph.publicKey).then(function (ephemeralPublicKeyJwk) {
            return {
              algorithm: 'ECDH-ES+A256GCM', ephemeralPublicKeyJwk: ephemeralPublicKeyJwk,
              iv: b64url(iv), ciphertext: b64url(ciphertext)
            };
          });
        });
    });
  }

  global.KanalistoCrypto = {
    available: available,
    ensureTvKeyPair: ensureTvKeyPair,
    decryptRelay: decryptRelay,
    encryptForPublicKey: encryptForPublicKey,
    encryptForTv: encryptForPublicKey
  };
})(typeof window !== 'undefined' ? window : globalThis);
