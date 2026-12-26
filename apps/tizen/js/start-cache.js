/* Kanalisto instant-start cache (single responsibility, pure-ish).
 *
 * The full catalogue lives in the TV service (tens of thousands of
 * rows, paged in behind Home). This snapshot is the small slice the
 * user actually lands on — relevant-country live channels (e.g. the
 * ~447 Portugal rows), the saved preferences that select them, and
 * just those channels' logo URLs — persisted in localStorage so the
 * next launch paints Home immediately, before the splash/service/
 * service restore, which then refreshes everything behind it.
 *
 * TV-only storage: stream entries are path templates with
 * {username}/{password} placeholders (scheme/host stripped), logo
 * URLs stay on this TV, and no credentials are ever written here.
 * Storage is injected for tests. */
(function (global) {
  'use strict';
  var KEY = 'kanalisto.startCache.v2';
  var VERSION = 2; /* v1 rows may hold split DAZN cards */
  var MAX_ROWS = 600;
  var MAX_VARIANTS = 12;
  var MAX_LOGOS = 1200;
  var MAX_HOME_ROWS = 60;

  function preferredCountry(prefs) {
    if (!prefs) return null;
    var def = prefs.defaultCountry || null;
    if (Array.isArray(prefs.visibleCountries) &&
        prefs.visibleCountries.length &&
        prefs.visibleCountries.indexOf(def) < 0)
      def = prefs.visibleCountries[0];
    return def || null;
  }
  function kindOf(c) {
    if (c && ['live', 'movie', 'series'].indexOf(c.kind) >= 0)
      return c.kind;
    var t = String((c && (c.streamUrlTemplate || c.url)) || '');
    if (t.indexOf('/movie/') >= 0) return 'movie';
    if (t.indexOf('/series/') >= 0) return 'series';
    return 'live';
  }
  /* Relevant first page: live rows for the saved country only, in
     catalogue order. A saved country with no rows yet yields an
     empty snapshot rather than caching the wrong country. */
  function selectRows(rows, prefs, annotate, limit) {
    var country = preferredCountry(prefs);
    var out = [], max = limit || MAX_ROWS, list = rows || [];
    /* Break once full (0.6.76): forEach walked all 52k rows on
       every start-cache persist even after 600 were collected. */
    for (var i = 0; i < list.length && out.length < max; i++) {
      var c = list[i];
      if (!c || kindOf(c) !== 'live') continue;
      if (!c.country && annotate) annotate(c);
      if (country && (c.country || 'OTHER') !== country) continue;
      out.push(c);
    }
    return out;
  }
  /* Path template only: strip scheme + provider host, keep the
     {username}/{password} placeholders the TV injects at play. */
  function sanitizeTemplate(value) {
    var t = String(value || '').trim();
    if (!t) return '';
    var abs = /^https?:\/\/[^/]+(\/.*)$/i.exec(t);
    if (abs) t = abs[1];
    return t;
  }
  var ROW_FIELDS = ['name', 'displayName', 'displayKey', 'group',
    'country', 'kind', 'refId', 'tvgId', 'logoPathTemplate',
    'qualityLabel', 'qualityRank', 'playbackRank', 'codec', 'hevc',
    'variantIndex'];
  function compactRow(c, isVariant) {
    var out = {};
    ROW_FIELDS.forEach(function (f) {
      if (c[f] != null && c[f] !== '') out[f] = c[f];
    });
    var tpl = sanitizeTemplate(c.streamUrlTemplate ||
      (String(c.url || '').indexOf('{username}') >= 0 ? c.url : ''));
    if (tpl) out.streamUrlTemplate = tpl;
    /* Relative logo paths only; full logo URLs live in the logos
       map below (still TV-only), never duplicated per row. */
    if (c.logo && !/^https?:\/\//i.test(c.logo)) out.logo = c.logo;
    if (!isVariant && c.variants && c.variants.length)
      out.variants = c.variants.slice(0, MAX_VARIANTS)
        .map(function (v) { return compactRow(v, true); })
        .filter(function (v) { return v.name; });
    return out;
  }
  function logoKey(name, group) {
    return String(name || '').trim().toLowerCase() + '|' +
      String(group || '').trim().toLowerCase();
  }
  /* Only the snapshot rows' logos (row + variants), not the whole
     59k-entry logo map that localStorage cannot hold. */
  function logoSubset(rows, localLogos) {
    var out = {};
    (rows || []).forEach(function (c) {
      [c].concat(c.variants || []).forEach(function (v) {
        if (Object.keys(out).length >= MAX_LOGOS) return;
        var key = logoKey(v.name, v.group);
        if (localLogos && localLogos[key]) out[key] = localLogos[key];
        else if (v.logo && /^https?:\/\//i.test(v.logo)) out[key] = v.logo;
      });
    });
    return out;
  }
  function snapshot(input) {
    input = input || {};
    var selected = selectRows(input.rows, input.prefs, input.annotate);
    var rows = selected.map(function (c) { return compactRow(c, false); })
      .filter(function (c) {
        return c.name && (c.streamUrlTemplate ||
          (c.variants && c.variants.length));
      });
    /* Home rows (0.6.47): last-watched Continue Watching / Recent /
       Favourites titles (movies+series included) so Home paints
       those rails with posters on first frame, before the service
       catalogue merge. Same compaction/credential rules as rows. */
    var homeRows = (input.homeRows || []).slice(0, MAX_HOME_ROWS)
      .map(function (c) { return compactRow(c, false); })
      .filter(function (c) {
        return c.name && (c.streamUrlTemplate ||
          (c.variants && c.variants.length));
      });
    return {
      version: VERSION,
      savedAt: input.savedAt || new Date().toISOString(),
      country: preferredCountry(input.prefs),
      prefs: input.prefs ? JSON.parse(JSON.stringify(input.prefs)) : null,
      prefsUpdatedAt: input.prefsUpdatedAt || '',
      rows: rows,
      homeRows: homeRows,
      logos: logoSubset(selected.concat(input.homeRows || []),
        input.localLogos || {})
    };
  }
  function valid(snap) {
    return !!(snap && snap.version === VERSION &&
      Array.isArray(snap.rows) && snap.rows.length &&
      snap.rows.every(function (c) { return c && c.name; }) &&
      (!snap.prefs || typeof snap.prefs === 'object') &&
      (!snap.logos || typeof snap.logos === 'object') &&
      (!snap.homeRows || Array.isArray(snap.homeRows)));
  }
  function load(storage) {
    try {
      var snap = JSON.parse(storage.getItem(KEY) || 'null');
      if (!valid(snap)) return null;
      snap.rows = snap.rows.slice(0, MAX_ROWS);
      snap.homeRows = (snap.homeRows || []).slice(0, MAX_HOME_ROWS);
      snap.logos = snap.logos || {};
      return snap;
    } catch (e) { return null; }
  }
  /* Quota-safe: shrink rows/logos and retry instead of losing the
     whole snapshot on a small localStorage. */
  function save(storage, snap) {
    if (!valid(snap)) return false;
    /* Shrink rows AND their logos together: dropping logos entirely
       (old quota fallback) made next boot paint initials for ages. */
    function shrunk(n) {
      var rows = snap.rows.slice(0, n);
      /* Home rows survive shrinking: they are the first paint. */
      return Object.assign({}, snap, { rows: rows,
        logos: logoSubset(rows.concat(snap.homeRows || []),
          snap.logos || {}) });
    }
    var attempts = [snap, shrunk(300), shrunk(120), shrunk(40)];
    for (var i = 0; i < attempts.length; i++) {
      try {
        storage.setItem(KEY, JSON.stringify(attempts[i]));
        return true;
      } catch (e) { /* try smaller */ }
    }
    return false;
  }
  function clear(storage) {
    try { storage.removeItem(KEY); } catch (e) {}
  }

  var api = { KEY: KEY, VERSION: VERSION, MAX_ROWS: MAX_ROWS,
    MAX_HOME_ROWS: MAX_HOME_ROWS,
    MAX_LOGOS: MAX_LOGOS, preferredCountry: preferredCountry,
    selectRows: selectRows, compactRow: compactRow,
    logoSubset: logoSubset, snapshot: snapshot, valid: valid,
    load: load, save: save, clear: clear };
  global.KanalistoStartCache = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
