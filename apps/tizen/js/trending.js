/* Kanalisto blinded trending (single responsibility, shared verbatim
   webOS/Tizen): titles never leave the TV. The backend publishes a
   weekly epoch key + token aggregates; this module normalizes local
   combined-catalogue titles the same way every TV does, hashes
   SHA-256(epochKey + ':' + normalizedNoSpaces) via SubtleCrypto, maps
   the top aggregate tokens back to local rows for Home, and produces
   the single token a consented play event may send. No title, group
   or identity is ever part of a token payload.
   Dependencies (crypto, scheduler) are injectable for tests. */
(function (global) {
  'use strict';

  /* Leading/trailing country tags providers prepend/append
     ("PT| Example One", "[FI] Example", "UK - Example", "Example PT").
     Only stripped when the tag is uppercase in the original title, so
     a title word that merely looks like a code survives. */
  var COUNTRY_CODES = {};
  ('PT FI UK GB US USA IE ES FR DE IT NL BE CH AT SE NO DK IS PL CZ SK ' +
   'HU RO BG GR HR RS BA AL MK ME SI EE LV LT MT CY LU MC AD TR RU UA ' +
   'BR MX AR CL CO PE VE CA AU NZ ZA IN PK BD LK NP AE SA QA KW OM BH ' +
   'IL EG MA DZ TN NG KE GH AO MZ').split(' ').forEach(function (c) {
    COUNTRY_CODES[c] = 1;
  });
  var QUALITY_TOKEN =
    '(?:4k|uhd|2160p?|fhd|1080p?|full\\s?hd|hevc|h\\.?265|x265|h\\.?264|' +
    'x264|hd|720p?|sd|576p?|480p?|raw|hdr|dolby|atmos)';

  function fold(s) {
    s = String(s || '').toLowerCase();
    if (s.normalize) s = s.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    return s;
  }

  /* Normalize a catalogue title for blinded trending: strip country
     tags, quality/codec words, bracketed provider tags and all
     punctuation, fold diacritics. The result keeps single spaces;
     tokenForTitle removes them. Every TV must agree byte-for-byte,
     so this stays deliberately small and deterministic. */
  function normalizeTitle(title) {
    var s = String(title || '').trim()
      .replace(/[\u200b-\u200d\ufeff]/g, '')
      .replace(/\u1d34\u1d30/g, ' HD').replace(/\u2074\u1d37/g, ' 4K')
      .replace(/\u1d3f\u1d2c\u1d30/g, ' FHD');
    /* Bracketed provider tags: [PT], [MULTI SUB], (HD) ... A boxed
       release year is metadata too, but bare title years stay so
       remakes / year-titles keep distinct tokens. */
    s = s.replace(/\[[^\]]*\]/g, ' ')
      .replace(/\(\s*(?:19|20)\d{2}\s*\)/g, ' ');
    /* Country prefixes, repeated ("|PT| UK - Example"). The code
       must be uppercase in the source; separators make it a tag. */
    for (var i = 0; i < 3; i++) {
      var m = /^\|?\s*([A-Z]{2,3})\s*(?:\||[:\-–])\s*/.exec(s) ||
        /^([A-Z]{2,3})\s+(?=\S)/.exec(s);
      if (!m || !COUNTRY_CODES[m[1]]) break;
      s = s.slice(m[0].length).trim();
    }
    /* Trailing country tag ("Example One PT"). */
    var tail = /\s([A-Z]{2,3})$/.exec(s);
    if (tail && COUNTRY_CODES[tail[1]] && s.length > tail[0].length + 1)
      s = s.slice(0, s.length - tail[0].length).trim();
    s = fold(s);
    /* Provider release tags that are not part of the title. */
    s = s.replace(/\b(multi\s*sub|legendado|subtitulado|dublado|dual\s*audio)\b/g, ' ');
    s = s.replace(new RegExp('\\b' + QUALITY_TOKEN + '\\b', 'g'), ' ');
    s = s.replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim();
    return s;
  }

  function encodeText(text) {
    if (global.TextEncoder) return new global.TextEncoder().encode(text);
    var bin = unescape(encodeURIComponent(text));
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  }
  function hexOf(buf) {
    var bytes = new Uint8Array(buf), out = '';
    for (var i = 0; i < bytes.length; i++)
      out += ('0' + bytes[i].toString(16)).slice(-2);
    return out;
  }
  function subtleOf(deps) {
    if (deps && deps.subtle) return deps.subtle;
    return global.crypto && global.crypto.subtle;
  }

  /* token = SHA-256 hex(epochKey + ':' + normalizedNoSpaces).
     Resolves '' when WebCrypto is unavailable (no token, no event). */
  function tokenForNormalized(epochKey, normalized, deps) {
    var subtle = subtleOf(deps);
    if (!subtle || !epochKey || !normalized) return Promise.resolve('');
    return subtle.digest('SHA-256',
      encodeText(String(epochKey) + ':' + normalized.replace(/\s+/g, '')))
      .then(hexOf).catch(function () { return ''; });
  }
  function tokenForTitle(epochKey, title, deps) {
    return tokenForNormalized(epochKey, normalizeTitle(title), deps);
  }

  function rowTitle(row) {
    return (row && (row.displayName || row.name)) || '';
  }
  function rowKey(row) {
    return (row && (row.displayKey ||
      ((row.displayName || row.name || '') + '|' + (row.group || '')))) || '';
  }

  /* Hash every combined-catalogue title in async chunks so a 28k-row
     catalogue never blocks the TV UI thread: dedupe by normalized
     title first, digest one chunk, yield, repeat. Resolves
     {tokenToRow, rowKeyToToken, normalizedToToken, count}.
     opts: {chunkSize, yieldFn, subtle, isStale()} — when isStale()
     turns true (epoch/catalogue changed mid-flight) the result is
     flagged stale so the caller discards it instead of caching it. */
  function computeTokens(rows, epochKey, opts) {
    opts = opts || {};
    var chunkSize = Math.max(1, opts.chunkSize || 200);
    var yieldFn = opts.yieldFn || function () {
      return new Promise(function (r) { global.setTimeout(r, 0); });
    };
    var byNormalized = {}, order = [];
    /* Normalize in yielded slices too (0.6.76): this pre-pass over
       the whole catalogue was synchronous before chunking began. */
    var allRows = rows || [], normAt = 0;
    function normalizeStep() {
      var start = Date.now();
      while (normAt < allRows.length) {
        var row = allRows[normAt++];
        var normalized = normalizeTitle(rowTitle(row));
        if (normalized) {
          if (!byNormalized[normalized]) {
            byNormalized[normalized] = [];
            order.push(normalized);
          }
          byNormalized[normalized].push(row);
        }
        if ((normAt & 255) === 0 && Date.now() - start >= 8) break;
      }
      if (normAt < allRows.length) return yieldFn().then(normalizeStep);
      return Promise.resolve();
    }
    var tokenToRow = {}, rowKeyToToken = {}, normalizedToToken = {};
    var at = 0;
    function step() {
      if (opts.isStale && opts.isStale())
        return Promise.resolve({ stale: true, tokenToRow: tokenToRow,
          rowKeyToToken: rowKeyToToken,
          normalizedToToken: normalizedToToken, count: order.length });
      if (at >= order.length)
        return Promise.resolve({ stale: false, tokenToRow: tokenToRow,
          rowKeyToToken: rowKeyToToken,
          normalizedToToken: normalizedToToken, count: order.length });
      var slice = order.slice(at, at + chunkSize);
      at += slice.length;
      return Promise.all(slice.map(function (normalized) {
        return tokenForNormalized(epochKey, normalized, opts)
          .then(function (token) {
            if (!token) return;
            normalizedToToken[normalized] = token;
            byNormalized[normalized].forEach(function (row) {
              /* First local row wins a token collision; every row
                 still records its token for play events. */
              if (!tokenToRow[token]) tokenToRow[token] = row;
              rowKeyToToken[rowKey(row)] = token;
            });
          });
      })).then(function () {
        return at < order.length ? yieldFn().then(step) : step();
      });
    }
    return normalizeStep().then(step);
  }

  /* Map backend aggregates [{token, plays, totalPlays}] to local
     rows: only tokens this TV's catalogue produced can render, so
     Home trending shows titles the user actually has. Sorted by
     plays desc, threshold-filtered, capped. */
  function mapTrending(trending, tokenToRow, opts) {
    opts = opts || {};
    var threshold = opts.threshold || 0;
    var limit = opts.limit || 20;
    var seen = {}, out = [];
    (trending || []).slice()
      .sort(function (a, b) {
        return ((b && b.plays) || 0) - ((a && a.plays) || 0);
      })
      .forEach(function (t) {
        if (!t || !t.token || seen[t.token]) return;
        seen[t.token] = 1;
        if ((t.plays || 0) < threshold) return;
        var row = tokenToRow && tokenToRow[t.token];
        if (!row) return;
        out.push({ channel: row, token: t.token, plays: t.plays || 0,
          totalPlays: t.totalPlays || t.plays || 0 });
      });
    return out.slice(0, limit);
  }

  var api = {
    normalizeTitle: normalizeTitle,
    tokenForTitle: tokenForTitle,
    tokenForNormalized: tokenForNormalized,
    computeTokens: computeTokens,
    mapTrending: mapTrending,
    rowTitle: rowTitle,
    rowKey: rowKey
  };
  global.KanalistoTrending = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
