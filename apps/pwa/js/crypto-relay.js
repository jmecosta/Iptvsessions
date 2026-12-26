/* Kanalisto end-to-end relay crypto (single responsibility).
   TV: generates a keypair, registers the PUBLIC key at pairing, decrypts
   relays locally. Phone: generates its own keypair (private JWK kept in
   the encrypted-at-rest phone store, see phone-store.js), registers the
   public key, encrypts playlist/prefs/commands to the TV key, and
   decrypts the TV's slim catalogue snapshot chunks. Backend only ever
   relays ciphertext.
   Hybrid: AES-256-GCM payload + RSA-OAEP-256 key wrap, or ECDH P-256
   derived AES-GCM key when RSA-OAEP is unavailable.
   NOTE: the TV private key JWK is kept in localStorage so pairing survives
   restarts; that storage is plaintext on the TV (same limitation as the
   stored playlist credentials — production: platform secure storage /
   non-extractable IndexedDB key). Never send a private key anywhere. */
(function (global) {
  'use strict';
  var subtle = global.crypto && global.crypto.subtle;
  var LS_KEY = 'kanalisto.tvKeyJwk';
  var PHONE_KEY_ID = 'phoneKeyPair.v1';

  function available() { return !!subtle; }
  function b64url(buf) {
    var bytes = new Uint8Array(buf), bin = '';
    for (var i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return global.btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  function fromB64url(text) {
    if (text instanceof Uint8Array) return text;
    if (text instanceof ArrayBuffer) return new Uint8Array(text);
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
    return new Error('This device browser has no WebCrypto, so encrypted Kanalisto data cannot be delivered safely. ' +
      'Update the firmware/app, or use a newer device. Kanalisto never sends credentials in plaintext.');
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
  function exportKeyPair(pair) {
    return Promise.all([
      subtle.exportKey('jwk', pair.publicKey),
      subtle.exportKey('jwk', pair.privateKey)
    ]).then(function (jwks) { return { publicJwk: jwks[0], privateJwk: jwks[1] }; });
  }

  /* TV side: load or create the persistent keypair. Resolves {publicJwk}. */
  function ensureTvKeyPair() {
    if (!available()) return Promise.reject(unavailableError());
    var saved = null;
    try { saved = JSON.parse(global.localStorage.getItem(LS_KEY) || 'null'); } catch (e) { saved = null; }
    if (saved && saved.publicJwk && saved.privateJwk) return Promise.resolve(saved);
    return generateKeyPair().then(exportKeyPair).then(function (record) {
      try { global.localStorage.setItem(LS_KEY, JSON.stringify(record)); } catch (e) { /* in-memory only */ }
      return record;
    });
  }

  /* Phone side: load or create the phone keypair. The record (including
     the private JWK) is kept only in the injected encrypted-at-rest
     store (phone-store.js: AES-GCM under a non-extractable IndexedDB
     key; documented localStorage fallback where that is unavailable).
     Resolves {publicJwk, privateJwk}; only publicJwk is registered. */
  var phoneKeyPromise = null;
  function ensurePhoneKeyPair(store) {
    if (!available()) return Promise.reject(unavailableError());
    if (!store) return Promise.reject(new Error('Phone key store unavailable.'));
    if (!phoneKeyPromise) {
      phoneKeyPromise = store.get(PHONE_KEY_ID).then(function (saved) {
        if (saved && saved.publicJwk && saved.privateJwk) return saved;
        return generateKeyPair().then(exportKeyPair).then(function (record) {
          return store.set(PHONE_KEY_ID, record).then(function () { return record; });
        });
      });
      phoneKeyPromise.catch(function () { phoneKeyPromise = null; });
    }
    return phoneKeyPromise;
  }

  function importPrivateKey(privateJwk) {
    if (privateJwk.kty === 'RSA') {
      return subtle.importKey('jwk', privateJwk, { name: 'RSA-OAEP', hash: 'SHA-256' }, false, ['unwrapKey']);
    }
    return subtle.importKey('jwk', privateJwk, { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveKey']);
  }

  /* Generalized relay decrypt: any private JWK + envelope
     {algorithm, wrappedKey|ephemeralPublicKeyJwk, iv, ciphertext},
     where ciphertext is base64url text or raw bytes (reassembled
     snapshot chunks). Resolves the plaintext ArrayBuffer. */
  function decryptBytesWithPrivateKey(privateJwk, relay) {
    if (!available()) return Promise.reject(unavailableError());
    if (!privateJwk || !relay) return Promise.reject(new Error('Missing key or encrypted payload.'));
    return importPrivateKey(privateJwk).then(function (privateKey) {
      var algorithm = String(relay.algorithm || '');
      var aesKeyPromise;
      if (algorithm.indexOf('RSA') === 0 || (!algorithm && relay.wrappedKey)) {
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
        return subtle.decrypt({ name: 'AES-GCM', iv: fromB64url(relay.iv) }, aesKey,
          fromB64url(relay.ciphertext));
      });
    });
  }
  function decryptWithPrivateKey(privateJwk, relay) {
    return decryptBytesWithPrivateKey(privateJwk, relay)
      .then(function (plain) { return JSON.parse(decodeText(plain)); });
  }

  /* TV side: decrypt a relay fetched from the backend. Resolves payload.
     Phone side may pass its private JWK explicitly. */
  function decryptRelay(relay, privateJwk) {
    if (privateJwk) return decryptWithPrivateKey(privateJwk, relay);
    if (!available()) return Promise.reject(unavailableError());
    return ensureTvKeyPair().then(function (record) {
      return decryptWithPrivateKey(record.privateJwk, relay);
    });
  }

  /* Encrypt payload to a public key JWK (TV key from the phone, phone
     key from the TV). Resolves the relay envelope. */
  function encryptForPublicKey(publicJwk, payload) {
    if (!available()) return Promise.reject(unavailableError());
    if (!publicJwk) return Promise.reject(new Error('Device has no encryption key. Update the app and pair again.'));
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
        .then(function (peerPub) {
          return subtle.deriveKey({ name: 'ECDH', public: peerPub }, eph.privateKey,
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
  function encryptForTv(publicJwk, payload) { return encryptForPublicKey(publicJwk, payload); }

  /* ---- Snapshot chunks ----
     GET /devices/:id/snapshot -> manifest + chunks
     [{chunkIndex, totalChunks, algorithm, wrappedKey|ephemeralPublicKeyJwk,
       iv, ciphertext, snapshotId}]. The envelope fields may ride on every
     chunk or only on the manifest; both shapes are handled, as are
     {chunks:[...]} and {snapshot:{chunks:[...]}} wrappers. Chunk
     ciphertexts reassemble (in chunkIndex order) into the single
     AES-GCM ciphertext encrypted to the phone key. */
  function normalizeSnapshotResponse(data) {
    if (!data || typeof data !== 'object') return { manifest: {}, chunks: [], snapshotId: '' };
    var snap = (data.snapshot && typeof data.snapshot === 'object') ? data.snapshot : data;
    var chunks = Array.isArray(snap.chunks) ? snap.chunks
      : Array.isArray(data.chunks) ? data.chunks : [];
    var manifest = {};
    [data.manifest, snap.manifest, snap, data].forEach(function (src) {
      if (!src || typeof src !== 'object') return;
      ['snapshotId', 'totalChunks', 'algorithm', 'wrappedKey',
        'ephemeralPublicKeyJwk', 'iv', 'encoding', 'createdAt',
        'channelCount', 'generatedAt', 'complete', 'received'].forEach(function (field) {
        if (manifest[field] === undefined && src[field] !== undefined) manifest[field] = src[field];
      });
    });
    var snapshotId = manifest.snapshotId ||
      (chunks[0] && chunks[0].snapshotId) || '';
    return { manifest: manifest, chunks: chunks, snapshotId: snapshotId };
  }
  function reassembleChunks(chunks, manifest) {
    manifest = manifest || {};
    var sorted = (chunks || []).slice().sort(function (a, b) {
      return (a.chunkIndex || 0) - (b.chunkIndex || 0);
    });
    var total = Number(manifest.totalChunks ||
      (sorted[0] && sorted[0].totalChunks) || sorted.length);
    if (!sorted.length || sorted.length < total) {
      throw new Error('Snapshot incomplete: ' + sorted.length + '/' + total + ' chunks.');
    }
    /* Chunks split the base64url ciphertext STRING (TV chunker), so
       join the strings first and decode once — decoding each chunk
       separately would corrupt boundaries. Raw-byte chunks (defensive)
       concatenate as bytes instead. */
    var parts = sorted.slice(0, total).map(function (chunk, i) {
      if (Number(chunk.chunkIndex || 0) !== i) {
        throw new Error('Snapshot chunk ' + i + ' missing.');
      }
      return chunk.ciphertext || '';
    });
    var ciphertext;
    if (parts.every(function (part) { return typeof part === 'string'; })) {
      ciphertext = parts.join('');
    } else {
      var byteParts = parts.map(function (part) { return fromB64url(part); });
      var length = byteParts.reduce(function (n, part) { return n + part.length; }, 0);
      ciphertext = new Uint8Array(length);
      var offset = 0;
      byteParts.forEach(function (part) { ciphertext.set(part, offset); offset += part.length; });
    }
    var first = sorted[0] || {};
    return {
      envelope: {
        algorithm: first.algorithm || manifest.algorithm,
        wrappedKey: first.wrappedKey || manifest.wrappedKey,
        ephemeralPublicKeyJwk: first.ephemeralPublicKeyJwk || manifest.ephemeralPublicKeyJwk,
        iv: first.iv || manifest.iv,
        ciphertext: ciphertext
      },
      snapshotId: first.snapshotId || manifest.snapshotId || '',
      encoding: first.encoding || manifest.encoding || '',
      totalChunks: total,
      receivedChunks: sorted.length
    };
  }
  function gunzipBytes(bytes) {
    if (typeof global.DecompressionStream === 'undefined') {
      return Promise.reject(new Error('This browser cannot decompress the TV snapshot (no DecompressionStream).'));
    }
    var stream = new Blob([bytes]).stream()
      .pipeThrough(new global.DecompressionStream('gzip'));
    if (typeof global.Response !== 'undefined') {
      return new global.Response(stream).arrayBuffer()
        .then(function (buf) { return new Uint8Array(buf); });
    }
    var reader = stream.getReader(), parts = [], length = 0;
    function pump() {
      return reader.read().then(function (step) {
        if (step.done) {
          var out = new Uint8Array(length), at = 0;
          parts.forEach(function (p) { out.set(p, at); at += p.length; });
          return out;
        }
        parts.push(step.value); length += step.value.length;
        return pump();
      });
    }
    return pump();
  }
  function isGzip(bytes) {
    return bytes.length > 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
  }
  /* Decrypted snapshot plaintext -> payload object. Handles raw gzip
     bytes, plain JSON, and a JSON wrapper {encoding:'gzip', data|payload:
     base64} defensively. */
  function decodeSnapshotPayload(plain, encoding) {
    var bytes = plain instanceof Uint8Array ? plain : new Uint8Array(plain);
    if (isGzip(bytes) || String(encoding || '').toLowerCase() === 'gzip') {
      return gunzipBytes(bytes).then(function (raw) {
        return decodeSnapshotPayload(raw, '');
      });
    }
    var parsed = JSON.parse(decodeText(bytes));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) &&
        String(parsed.encoding || '').toLowerCase() === 'gzip') {
      var inner = parsed.data || parsed.payload || parsed.ciphertext;
      if (typeof inner === 'string') {
        return gunzipBytes(fromB64url(inner)).then(function (raw) {
          return decodeSnapshotPayload(raw, '');
        });
      }
    }
    return Promise.resolve(parsed);
  }
  function decryptSnapshotResponse(data, privateJwk) {
    var normalized = normalizeSnapshotResponse(data);
    var reassembled = reassembleChunks(normalized.chunks, normalized.manifest);
    return decryptBytesWithPrivateKey(privateJwk, reassembled.envelope)
      .then(function (plain) {
        return decodeSnapshotPayload(plain, reassembled.encoding);
      }).then(function (payload) {
        return {
          payload: payload,
          snapshotId: reassembled.snapshotId || normalized.snapshotId,
          manifest: normalized.manifest,
          totalChunks: reassembled.totalChunks
        };
      });
  }

  /* ---- Blinded trending ----
     Token = hex SHA-256(epochKey + ':' + normalizedNoSpaces), exactly
     as the TV client computes it (apps/webos/js/trending.js): strip
     uppercase country tags, quality/codec words, bracketed provider
     tags and punctuation, fold case/diacritics, remove spaces. */
  var TRENDING_COUNTRY_CODES = {};
  ('PT FI UK GB US USA IE ES FR DE IT NL BE CH AT SE NO DK IS PL CZ SK ' +
   'HU RO BG GR HR RS BA AL MK ME SI EE LV LT MT CY LU MC AD TR RU UA ' +
   'BR MX AR CL CO PE VE CA AU NZ ZA IN PK BD LK NP AE SA QA KW OM BH ' +
   'IL EG MA DZ TN NG KE GH AO MZ').split(' ').forEach(function (c) {
    TRENDING_COUNTRY_CODES[c] = 1;
  });
  var TRENDING_QUALITY =
    '(?:4k|uhd|2160p?|fhd|1080p?|full\\s?hd|hevc|h\\.?265|x265|h\\.?264|' +
    'x264|hd|720p?|sd|576p?|480p?|raw|hdr|dolby|atmos)';
  function foldTitle(title) {
    var s = String(title || '').toLowerCase();
    if (s.normalize) s = s.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    return s;
  }
  function normalizeTrendingTitle(title) {
    var s = String(title || '').trim()
      .replace(/[\u200b-\u200d\ufeff]/g, '')
      .replace(/\u1d34\u1d30/g, ' HD').replace(/\u2074\u1d37/g, ' 4K')
      .replace(/\u1d3f\u1d2c\u1d30/g, ' FHD');
    s = s.replace(/\[[^\]]*\]/g, ' ')
      .replace(/\(\s*(?:19|20)\d{2}\s*\)/g, ' ');
    for (var i = 0; i < 3; i++) {
      var m = /^\|?\s*([A-Z]{2,3})\s*(?:\||[:\-–])\s*/.exec(s) ||
        /^([A-Z]{2,3})\s+(?=\S)/.exec(s);
      if (!m || !TRENDING_COUNTRY_CODES[m[1]]) break;
      s = s.slice(m[0].length).trim();
    }
    var tail = /\s([A-Z]{2,3})$/.exec(s);
    if (tail && TRENDING_COUNTRY_CODES[tail[1]] && s.length > tail[0].length + 1)
      s = s.slice(0, s.length - tail[0].length).trim();
    s = foldTitle(s);
    s = s.replace(/\b(multi\s*sub|legendado|subtitulado|dublado|dual\s*audio)\b/g, ' ');
    s = s.replace(new RegExp('\\b' + TRENDING_QUALITY + '\\b', 'g'), ' ');
    s = s.replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim();
    return s;
  }
  function sha256Hex(text) {
    if (!available()) return Promise.reject(unavailableError());
    return subtle.digest('SHA-256', encodeText(text)).then(function (digest) {
      return Array.prototype.map.call(new Uint8Array(digest), function (b) {
        return b.toString(16).padStart(2, '0');
      }).join('');
    });
  }
  function trendingToken(epochKey, title) {
    return sha256Hex(String(epochKey || '') + ':' +
      normalizeTrendingTitle(title).replace(/\s+/g, ''));
  }
  /* Candidate token forms for matching a fetched token list against
     the local catalogue: canonical no-spaces form plus the spaced
     variant, defensively. Play events send trendingToken only. */
  function trendingTokenCandidates(epochKey, title) {
    var normalized = normalizeTrendingTitle(title);
    var forms = [normalized.replace(/\s+/g, ''), normalized];
    var seen = {}, unique = [];
    forms.forEach(function (f) { if (f && !seen[f]) { seen[f] = 1; unique.push(f); } });
    return Promise.all(unique.map(function (f) {
      return sha256Hex(String(epochKey || '') + ':' + f);
    }));
  }

  var api = {
    available: available,
    generateKeyPair: generateKeyPair,
    ensureTvKeyPair: ensureTvKeyPair,
    ensurePhoneKeyPair: ensurePhoneKeyPair,
    decryptRelay: decryptRelay,
    decryptWithPrivateKey: decryptWithPrivateKey,
    decryptBytesWithPrivateKey: decryptBytesWithPrivateKey,
    encryptForTv: encryptForTv,
    encryptForPublicKey: encryptForPublicKey,
    normalizeSnapshotResponse: normalizeSnapshotResponse,
    reassembleChunks: reassembleChunks,
    gunzipBytes: gunzipBytes,
    decodeSnapshotPayload: decodeSnapshotPayload,
    decryptSnapshotResponse: decryptSnapshotResponse,
    normalizeTrendingTitle: normalizeTrendingTitle,
    sha256Hex: sha256Hex,
    trendingToken: trendingToken,
    trendingTokenCandidates: trendingTokenCandidates
  };
  global.KanalistoCrypto = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
