/* Kanalisto encrypted catalogue snapshot (single responsibility,
   shared verbatim webOS/Tizen): the phone browses the TV catalogue
   from an end-to-end encrypted snapshot, never from backend rows.
   This module builds slim rows (no stream templates, credentials,
   provider host or logo URLs), gzips when CompressionStream exists,
   encrypts the whole payload to the phone public key (injected),
   splits the ciphertext into 300k base64url chunks and posts them
   sequentially through injected transport. The backend only relays
   ciphertext chunks. Dependencies are injected for tests. */
(function (global) {
  'use strict';
  var CHUNK_SIZE = 300000;

  function kindOf(c) {
    if (c && c.kind === 'movie') return 'movie';
    if (c && c.kind === 'series') return 'series';
    if (c && c.kind === 'live') return 'live';
    var t = String((c && (c.streamUrlTemplate || c.url)) || '');
    if (t.indexOf('/movie/') >= 0) return 'movie';
    if (t.indexOf('/series/') >= 0) return 'series';
    return 'live';
  }

  /* Slim phone rows: {id,name,group,country,kind,topic?,year?,
     logo:null}. Deliberately no variants/templates/credentials/
     provider/logo URL — the phone sends play/favourite commands
     back by id/name and the TV resolves the local row + stream. */
  function slimRow(c, helpers) {
    helpers = helpers || {};
    if (!c || !(c.displayName || c.name)) return null;
    var kind = kindOf(c);
    var row = {
      id: String(c.id || c.refId || c.displayKey ||
        ((c.displayName || c.name) + '|' + (c.group || ''))),
      name: c.displayName || c.name,
      group: c.group || 'Other',
      country: c.country || 'OTHER',
      kind: kind,
      logo: null
    };
    var topic = c.topic || c._topicCache ||
      (helpers.topicOf ? helpers.topicOf(c) : '');
    if (topic) row.topic = topic;
    var year = Number(c.year || c.releaseYear || 0) ||
      (kind !== 'live' && helpers.yearOf ? helpers.yearOf(c) : 0);
    if (year > 0) row.year = year;
    return row;
  }
  function slimRows(rows, helpers) {
    var seen = {}, out = [];
    (rows || []).forEach(function (c) {
      var row = slimRow(c, helpers);
      if (!row) return;
      var key = row.kind + '|' + row.id + '|' + row.name;
      if (seen[key]) return;
      seen[key] = 1;
      out.push(row);
    });
    return out;
  }

  function encodeText(text) {
    if (global.TextEncoder) return new global.TextEncoder().encode(text);
    var bin = unescape(encodeURIComponent(text));
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  }
  function b64urlOf(bytes) {
    var bin = '';
    for (var i = 0; i < bytes.length; i += 8192)
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
    return global.btoa(bin).replace(/\+/g, '-')
      .replace(/\//g, '_').replace(/=+$/, '');
  }

  /* Gzip via CompressionStream when the TV browser has it.
     Resolves base64url gzip bytes, or null (caller falls back to a
     plain rows payload with encoding:'identity'). */
  function gzipB64url(text, CompressionStreamImpl) {
    var Impl = CompressionStreamImpl ||
      (typeof CompressionStream !== 'undefined' ? CompressionStream : null);
    if (!Impl || typeof Response === 'undefined') return Promise.resolve(null);
    try {
      var stream = new Blob([encodeText(text)]).stream()
        .pipeThrough(new Impl('gzip'));
      return new Response(stream).arrayBuffer().then(function (buf) {
        return b64urlOf(new Uint8Array(buf));
      }).catch(function () { return null; });
    } catch (e) {
      return Promise.resolve(null);
    }
  }

  /* Encrypted-payload object (before encryptForPublicKey):
       gzip:     {version,encoding:'gzip',generatedAt,rowCount,
                  data:<base64url gzip of JSON {rows}>}
       identity: {version,encoding:'identity',generatedAt,rowCount,
                  rows:[...]}
     The encoding field lives INSIDE the ciphertext, so the backend
     cannot even tell compressed from plain, let alone read rows. */
  function buildPayload(rows, opts) {
    opts = opts || {};
    var generatedAt = opts.generatedAt || new Date().toISOString();
    var inner = JSON.stringify({ rows: rows });
    return gzipB64url(inner, opts.CompressionStream).then(function (data) {
      if (data) {
        return { version: 1, encoding: 'gzip', generatedAt: generatedAt,
          rowCount: rows.length, data: data };
      }
      return { version: 1, encoding: 'identity',
        generatedAt: generatedAt, rowCount: rows.length, rows: rows };
    });
  }

  function chunkCiphertext(ciphertext, size) {
    var text = String(ciphertext || '');
    var limit = Math.max(1, size || CHUNK_SIZE);
    var chunks = [];
    for (var i = 0; i < text.length; i += limit)
      chunks.push(text.slice(i, i + limit));
    return chunks.length ? chunks : [''];
  }

  function randomId(cryptoObj) {
    var c = cryptoObj || global.crypto;
    if (c && typeof c.randomUUID === 'function') return c.randomUUID();
    var bytes = new Uint8Array(16);
    if (c && c.getRandomValues) c.getRandomValues(bytes);
    else for (var i = 0; i < bytes.length; i++)
      bytes[i] = Math.floor(Math.random() * 256);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    var hex = '';
    for (var j = 0; j < bytes.length; j++)
      hex += ('0' + bytes[j].toString(16)).slice(-2);
    return hex.slice(0, 8) + '-' + hex.slice(8, 12) + '-' +
      hex.slice(12, 16) + '-' + hex.slice(16, 20) + '-' + hex.slice(20);
  }

  /* Uploader with injected deps:
       getPhoneKey() -> Promise<{publicKeyJwk}|null>
       encrypt(publicKeyJwk, payload) -> Promise<{algorithm,
         wrappedKey|ephemeralPublicKeyJwk, iv, ciphertext}>
       postChunk(body) -> Promise
       getRows() -> slim rows (already slimmed by caller/helpers)
       debounceMs, timers {setTimeout,clearTimeout}, idGen
     schedule() debounces (playlist load/refresh merge bursts);
     uploadNow() is for request_snapshot. One upload at a time; a
     schedule during an upload queues exactly one rerun so the phone
     ends with the newest catalogue. No phone key -> skip silently. */
  function createUploader(deps) {
    deps = deps || {};
    var timers = deps.timers || { setTimeout: setTimeout,
      clearTimeout: clearTimeout };
    var debounceMs = deps.debounceMs == null ? 4000 : deps.debounceMs;
    var timer = null, running = false, rerun = false, pending = false;

    function upload() {
      if (running) { rerun = true; return Promise.resolve(false); }
      running = true;
      pending = false;
      var finish = function (ok) {
        running = false;
        if (rerun) { rerun = false; schedule(0); }
        return ok;
      };
      return Promise.resolve()
        .then(function () { return deps.getPhoneKey(); })
        .then(function (keyData) {
          var publicKeyJwk = keyData && keyData.publicKeyJwk;
          if (!publicKeyJwk) return false;
          var rows = deps.getRows ? deps.getRows() : [];
          if (!rows || !rows.length) return false;
          return buildPayload(rows, deps).then(function (payload) {
            return deps.encrypt(publicKeyJwk, payload);
          }).then(function (envelope) {
            var chunks = chunkCiphertext(envelope.ciphertext,
              deps.chunkSize);
            var snapshotId = deps.idGen ? deps.idGen() : randomId();
            var chain = Promise.resolve();
            chunks.forEach(function (chunk, index) {
              chain = chain.then(function () {
                var body = {
                  snapshotId: snapshotId,
                  chunkIndex: index,
                  totalChunks: chunks.length,
                  algorithm: envelope.algorithm,
                  iv: envelope.iv,
                  ciphertext: chunk
                };
                if (envelope.wrappedKey) body.wrappedKey = envelope.wrappedKey;
                if (envelope.ephemeralPublicKeyJwk)
                  body.ephemeralPublicKeyJwk = envelope.ephemeralPublicKeyJwk;
                return deps.postChunk(body);
              });
            });
            return chain.then(function () { return true; });
          });
        })
        .then(finish, function () { return finish(false); });
    }
    function schedule(delayMs) {
      pending = true;
      if (timer) timers.clearTimeout(timer);
      timer = timers.setTimeout(function () {
        timer = null;
        upload();
      }, delayMs == null ? debounceMs : delayMs);
    }
    function uploadNow() {
      if (timer) { timers.clearTimeout(timer); timer = null; }
      return upload();
    }
    return {
      schedule: schedule,
      uploadNow: uploadNow,
      /* A catalogue merge landed while a snapshot is owed: push the
         debounce out so the upload carries the full catalogue. */
      noteCatalogueMerge: function () { if (pending || running) schedule(); },
      isPending: function () { return pending || running || rerun; }
    };
  }

  var api = {
    CHUNK_SIZE: CHUNK_SIZE,
    kindOf: kindOf,
    slimRow: slimRow,
    slimRows: slimRows,
    buildPayload: buildPayload,
    gzipB64url: gzipB64url,
    chunkCiphertext: chunkCiphertext,
    randomId: randomId,
    createUploader: createUploader
  };
  global.KanalistoSnapshot = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
