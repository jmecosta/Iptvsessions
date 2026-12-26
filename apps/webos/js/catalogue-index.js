/* Kanalisto catalogue index (single responsibility, pure-ish).
 *
 * Owns the combined catalogue + every derived index the TV UI needs,
 * built INCREMENTALLY as pages merge behind Home:
 *  - combined displays (channel-display combiner, new rows only)
 *  - byKey / byName lookups (trending, recent, poster clicks)
 *  - kind + country counts (header, country dropdown)
 *  - token index for search (sorted vocabulary, prefix ranges)
 *  - filtered-result cache keyed by section/country/group/query/prefs
 * Merging page N never re-dedupes, re-annotates or rescans pages
 * 1..N-1; a filter/search after a merge scans only the combined list
 * once, then serves from cache until the version changes.
 * Dependencies injected (display/topics/country modules) for tests. */
(function (global) {
  'use strict';

  function fold(s) {
    s = String(s || '').toLowerCase();
    if (s.normalize) s = s.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    return s;
  }
  function kindOf(c) {
    if (c.kind === 'movie') return 'movies';
    if (c.kind === 'series') return 'series';
    if (c.kind === 'video') return 'videos';
    if (c.kind === 'live') return 'live';
    var t = c.streamUrlTemplate || c.url || '';
    if (t.indexOf('/movie/') >= 0) return 'movies';
    if (t.indexOf('/series/') >= 0) return 'series';
    return 'live';
  }
  /* Latest releases first (0.6.39, year rules 0.6.43): Movies/
     Series default order is release year descending, then title
     A-Z. The year comes from the title only; provider date fields
     (year/releaseYear) are ignored because they are often added or
     updated dates. A parenthesised/bracketed year wins over a year
     inside the title ("Blade Runner 2049 (2017)" -> 2017); otherwise
     the last bare year is the release suffix. Years after next year
     cannot be releases yet: "(2046)" sorts undated, never on top.
     No year sorts last. Typed search keeps relevance order.
     Keep in sync with channel-display.js vodYearInfo. */
  function titleYearInfo(name) {
    var s = String(name || '');
    var cap = new Date().getFullYear() + 1;
    function lastValid(years) {
      for (var i = years.length - 1; i >= 0; i--) {
        var y = Number(years[i]);
        if (y >= 1900 && y <= cap) return y;
      }
      return 0;
    }
    var boxed = [], m;
    var re = /[\(\[]\s*((?:19|20)\d{2}(?:\s*[-\u2013/]\s*(?:19|20)\d{2})?)\s*[\)\]]/g;
    while ((m = re.exec(s)))
      boxed = boxed.concat(m[1].match(/(?:19|20)\d{2}/g) || []);
    var year = lastValid(boxed);
    if (year) return { year: year, boxed: true };
    return { year: lastValid(s.match(/\b(?:19|20)\d{2}\b/g) || []),
      boxed: false };
  }
  function yearOf(c) {
    if (!c) return 0;
    var names = [c.displayName, c.name];
    (c.variants || []).forEach(function (v) { names.push(v && v.name); });
    var bare = 0;
    for (var i = 0; i < names.length; i++) {
      var info = titleYearInfo(names[i]);
      /* A boxed year anywhere (incl. a variant, when a stale cached
         displayName carries a bogus future year) beats bare years. */
      if (info.boxed) return info.year;
      if (info.year && !bare) bare = info.year;
    }
    return bare;
  }
  function titleKey(c) {
    return fold(c.displayName || c.name)
      .replace(/\((19|20)\d{2}\)/g, ' ').replace(/\s+/g, ' ').trim();
  }
  function compareLatest(a, b) {
    /* Cached at index time (0.6.76): fold+regex per comparison
       made sorting 18k movies a multi-second lock. */
    var ya = a._year == null ? (a._year = yearOf(a)) : a._year;
    var yb = b._year == null ? (b._year = yearOf(b)) : b._year;
    if (yb !== ya) return yb - ya;
    var ta = a._titleKey == null ? (a._titleKey = titleKey(a)) : a._titleKey;
    var tb = b._titleKey == null ? (b._titleKey = titleKey(b)) : b._titleKey;
    return ta < tb ? -1 : ta > tb ? 1 : 0;
  }
  function score(c, q) {
    var n = c._fold || fold(c.displayName || c.name);
    var g = c._gfold || fold(c.group);
    if (!q) return 1;
    if (n === q) return 100;
    if (n.indexOf(q) === 0) return 80;
    /* Title + author + source (0.6.84): every query token must hit
       title/author/group/source, in any order — "youtube chonzsky"
       and "chonzsky christmas" both match. Phrase-only matching
       returned no results in Videos. */
    var hay = n + ' ' + g;
    var qtoks = q.split(/[^a-z0-9]+/).filter(Boolean);
    var toks = n.split(/[^a-z0-9]+/);
    var total = 0;
    for (var j = 0; j < qtoks.length; j++) {
      var qt = qtoks[j], best = 0;
      for (var i = 0; i < toks.length; i++)
        if (toks[i].indexOf(qt) === 0) { best = 60; break; }
      if (!best && n.indexOf(qt) > -1) best = 40;
      if (!best && g.indexOf(qt) > -1) best = 20;
      if (!best) return 0;
      total += best;
    }
    if (hay.indexOf(q) > -1) total += 10;
    return total;
  }

  function create(deps) {
    deps = deps || {};
    var display = deps.display || global.KanalistoDisplay;
    var countryMod = deps.country || global.KanalistoCountry;
    var combiner = display.createCombiner();
    var rawCount = 0;
    var version = 0;
    var byName = {};       /* fold(displayName) -> [displays] */
    var kindCounts = { live: 0, movies: 0, series: 0, videos: 0 };
    var countryCounts = {}; /* code -> {code,name,count} live only */
    var tokens = {};        /* token -> [displays] */
    var vocab = [];         /* token list, sorted lazily for prefix ranges */
    var vocabDirty = false;
    var filteredCache = {};
    var removedDisplays = {}; /* displayKey -> 1 (pruned stale) */
    var groupsCache = {};
    /* Kind/country pools (0.6.25): Home "All" for Portugal must scan
       the ~450 PT live displays, not all ~28k combined rows (movies/
       series included) on every filter/render. */
    var byKind = { live: [], movies: [], series: [], videos: [] };
    var liveByCountry = {}; /* code -> [live displays] */
    var liveSource = []; /* live displays from user sources
      (Twitch/Plex Live/FAST): country OTHER, but explicitly added
      by the user, so a Portugal-only live view must still include
      them (0.6.87: Twitch synced, nothing on TV). */

    function indexDisplay(c) {
      c._kind = kindOf(c);
      c._fold = fold((c.displayName || c.name) + ' ' + c.name);
      c._gfold = fold((c.group || '') + ' ' + (c.author || '') +
        ' ' + (c.sourceType || ''));
      kindCounts[c._kind]++;
      byKind[c._kind].push(c);
      if (c._kind === 'live') {
        var code = c.country || 'OTHER';
        (liveByCountry[code] || (liveByCountry[code] = [])).push(c);
        if (c.sourceType) liveSource.push(c);
        var entry = countryCounts[code] || (countryCounts[code] = {
          code: code,
          name: (countryMod && countryMod.NAMES[code]) || code,
          count: 0 });
        entry.count++;
      }
      if (c._kind === 'movies' || c._kind === 'series') {
        c._year = yearOf(c); c._titleKey = titleKey(c);
      }
      var nameKey = fold(c.displayName || c.name);
      (byName[nameKey] || (byName[nameKey] = [])).push(c);
      indexTokens(c);
    }
    function indexTokens(c) {
      var seen = {};
      (c._fold + ' ' + c._gfold).split(/[^a-z0-9]+/).forEach(function (t) {
        if (!t || seen[t]) return;
        seen[t] = 1;
        if (!tokens[t]) { tokens[t] = []; vocab.push(t); vocabDirty = true; }
        tokens[t].push(c);
      });
    }
    function reindexChanged(c, prevCountry) {
      /* A source row merged into an existing display copies
         sourceType onto it after indexing (channel-display). */
      if (c._kind === 'live' && c.sourceType &&
          liveSource.indexOf(c) < 0) liveSource.push(c);
      /* A merged variant can upgrade OTHER -> PT and add group/name
         tokens; counts and token postings follow incrementally. */
      if (c._kind === 'live' && prevCountry &&
          prevCountry !== (c.country || 'OTHER')) {
        var from = countryCounts[prevCountry || 'OTHER'];
        if (from && from.count > 0) from.count--;
        var code = c.country || 'OTHER';
        var entry = countryCounts[code] || (countryCounts[code] = {
          code: code,
          name: (countryMod && countryMod.NAMES[code]) || code,
          count: 0 });
        entry.count++;
        var oldPool = liveByCountry[prevCountry || 'OTHER'] || [];
        var at = oldPool.indexOf(c);
        if (at >= 0) oldPool.splice(at, 1);
        (liveByCountry[code] || (liveByCountry[code] = [])).push(c);
      }
      c._gfold = fold((c.group || '') + ' ' + (c.author || '') +
        ' ' + (c.sourceType || ''));
      indexTokens(c);
    }

    /* Add raw (or pre-combined service) rows. Only these rows are
       annotated/combined/indexed; everything before stays untouched. */
    function addRaw(rows) {
      rows = rows || [];
      if (!rows.length) return { added: [], changed: [] };
      rows.forEach(function (c) {
        if (countryMod && !c.country) countryMod.annotate(c);
      });
      var result = combiner.add(rows);
      rawCount += rows.length;
      result.added.forEach(indexDisplay);
      result.changed.forEach(function (c) {
        reindexChanged(c, (result.changedCountries || {})[c.displayKey]); });
      if (result.added.length || result.changed.length) {
        version++;
        filteredCache = {};
        groupsCache = {};
      }
      return result;
    }

    /* Live pool for a chosen country = that country's playlist
       channels + every user-source live row (source rows carry
       country OTHER; excluding them hid Twitch/Plex Live behind
       the Portugal filter even though search exempted them). */
    function livePool(country) {
      var base = liveByCountry[country] || [];
      if (!liveSource.length) return base;
      return base.concat(liveSource.filter(function (c) {
        return (c.country || 'OTHER') !== country; }));
    }
    function candidatesFor(q) {
      if (!q) return null;
      var first = q.split(/[^a-z0-9]+/)[0];
      if (!first) return null;
      if (vocabDirty) { vocab.sort(); vocabDirty = false; }
      var lo = 0, hi = vocab.length;
      while (lo < hi) {
        var mid = (lo + hi) >> 1;
        if (vocab[mid] < first) lo = mid + 1; else hi = mid;
      }
      var seen = {}, out = [], found = false;
      for (var i = lo; i < vocab.length; i++) {
        if (vocab[i].indexOf(first) !== 0) break;
        found = true;
        tokens[vocab[i]].forEach(function (c) {
          if (!seen[c.displayKey]) { seen[c.displayKey] = 1; out.push(c); }
        });
      }
      /* Substring-only matches (query inside a token) are invisible
         to the prefix index: fall back to a full scan then. */
      return found ? out : null;
    }

    /* predicate(c) applies section/country/group/prefs exactly as
       the UI defines them; this module owns caching + search. */
    /* hint: {kind, country} narrows the scan pool before predicate;
       a typed query still searches the token index across kinds. */
    function query(key, q, predicate, hint) {
      var cacheKey = version + '|' + key;
      if (filteredCache[cacheKey]) return filteredCache[cacheKey];
      var pool = candidatesFor(q);
      if (!pool && hint && hint.kind === 'live' && hint.country)
        pool = livePool(hint.country);
      if (!pool && hint && byKind[hint.kind]) pool = byKind[hint.kind];
      if (!pool) pool = combiner.list();
      var scored = [];
      for (var i = 0; i < pool.length; i++) {
        var c = pool[i];
        if (removedDisplays[c.displayKey]) continue;
        if (!predicate(c)) continue;
        var s = score(c, q);
        if (s > 0) scored.push({ c: c, s: s });
      }
      if (q) scored.sort(function (a, b) { return b.s - a.s; });
      else if (hint && hint.kind === 'videos')
        scored.sort(function (a, b) {
          return (b.c.publishedAt || 0) - (a.c.publishedAt || 0); });
      else if (hint && (hint.kind === 'movies' || hint.kind === 'series'))
        /* Default VOD browse (incl. genre filter): latest first.
           Sorted once here so the filtered cache serves it; typed
           search above stays relevance-ranked. */
        scored.sort(function (a, b) { return compareLatest(a.c, b.c); });
      var out = scored.map(function (x) { return x.c; });
      /* Bounded cache: a handful of section/country/group/query
         combos, never an unbounded map of 28k-row arrays. */
      if (Object.keys(filteredCache).length > 24) filteredCache = {};
      filteredCache[cacheKey] = out;
      return out;
    }

    function groups(key, collect, hint) {
      var cacheKey = version + '|' + key;
      if (groupsCache[cacheKey]) return groupsCache[cacheKey];
      /* Scan only the section pool, never all 52k rows (0.6.76). */
      var pool = combiner.list();
      if (hint && hint.kind === 'live' && hint.country)
        pool = livePool(hint.country);
      else if (hint && byKind[hint.kind]) pool = byKind[hint.kind];
      var out = collect(pool.filter(function (c) {
        return !removedDisplays[c.displayKey]; }));
      groupsCache[cacheKey] = out;
      return out;
    }

    function find(name, grp, key) {
      if (key) {
        var hit = combiner.byKey(key);
        if (hit && !removedDisplays[hit.displayKey]) return hit;
      }
      var clean = display ? display.cleanName(name) : name;
      var list = (byName[fold(clean)] || byName[fold(name)] || [])
        .filter(function (c) { return !removedDisplays[c.displayKey]; });
      if (grp) {
        for (var i = 0; i < list.length; i++)
          if (fold(list[i].group) === fold(grp)) return list[i];
      }
      return list[0] || null;
    }

    return {
      addRaw: addRaw,
      query: query,
      groups: groups,
      find: find,
      list: function () { return combiner.list(); },
      size: function () { return combiner.size(); },
      rawCount: function () { return rawCount; },
      /* Order-independent merge (0.6.28): relevant-first paging
         reorders rows between fetches, so slicing a tail past
         rawCount skipped the PT rows moved to the front and Live
         PT stayed 0. A row is unseen only if its display is absent
         or it carries a variant template not yet indexed. */
      unseenRows: function (rows) {
        return (rows || []).filter(function (c) {
          if (!c) return false;
          var key = display && display.baseKey(c); /* never trust stale displayKey */
          var host = key && combiner.byKey(key);
          if (!host) return true;
          var seen = {};
          (host.variants || []).forEach(function (v) {
            seen[(v.name || '') + '|' + (v.group || '') + '|' +
              (v.streamUrlTemplate || v.url || '')] = 1; });
          var vars = (c.variants && c.variants.length) ? c.variants : [c];
          return vars.some(function (v) {
            return !seen[(v.name || '') + '|' + (v.group || '') + '|' +
              (v.streamUrlTemplate || v.url || '')]; });
        });
      },
      version: function () { return version; },
      kindCounts: function () { return kindCounts; },
      /* Home rails scan only their kind pool (live: chosen-country
         pool), never the whole 52k catalogue per rail (0.6.73). */
      pool: function (kind, country) {
        var base = (kind === 'live' && country && country !== 'All')
          ? livePool(country) : (byKind[kind] || []);
        if (!Object.keys(removedDisplays).length) return base;
        return base.filter(function (c) {
          return !removedDisplays[c.displayKey]; });
      },
      /* Prune stale source variants/displays (0.6.90): unsubscribed
         YouTube channels and unfollowed Twitch channels stayed in
         the catalogue forever because merge only ever added rows.
         Derived pools keep references, so removed displays are
         filtered in query/groups/pool/find; counts follow now. */
      pruneVariants: function (predicate) {
        if (!combiner.pruneVariants) return { removed: [], changed: [] };
        var result = combiner.pruneVariants(predicate);
        result.removed.forEach(function (c) {
          removedDisplays[c.displayKey] = 1;
          if (kindCounts[c._kind] > 0) kindCounts[c._kind]--;
          if (c._kind === 'live') {
            var entry = countryCounts[c.country || 'OTHER'];
            if (entry && entry.count > 0) entry.count--;
          }
        });
        result.changed.forEach(function (c) {
          delete c._cardMeta; c._gfold = fold((c.group || '') + ' ' +
            (c.author || '') + ' ' + (c.sourceType || ''));
          indexTokens(c);
        });
        if (result.removed.length || result.changed.length) {
          version++; filteredCache = {}; groupsCache = {};
        }
        return result;
      },
      poolSize: function (hint) {
        if (hint && hint.kind === 'live' && hint.country)
          return livePool(hint.country).length;
        if (hint && byKind[hint.kind]) return byKind[hint.kind].length;
        return combiner.size();
      },
      countryList: function () {
        return Object.keys(countryCounts)
          .map(function (code) { return countryCounts[code]; })
          .filter(function (c) { return c.count > 0; })
          .sort(function (a, b) { return b.count - a.count; });
      },
      invalidateFiltered: function () {
        filteredCache = {}; groupsCache = {};
      }
    };
  }

  var api = { create: create, fold: fold, kindOf: kindOf, score: score,
    yearOf: yearOf, compareLatest: compareLatest };
  global.KanalistoCatalogueIndex = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
