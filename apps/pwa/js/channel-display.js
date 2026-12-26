/* Kanalisto channel display (shared verbatim webOS/Tizen/PWA):
   clean messy provider names, hide separator rows, collapse quality
   variants (HD/FHD/HEVC/4K/RAW) of the same channel into one card. */
(function (global) {
  'use strict';
  var QUALITY = [
    { re: /\b(4k|uhd|2160p?)\b/i, label: '4K', rank: 50 },
    { re: /\b(fhd|1080p?|full ?hd)\b/i, label: 'FHD', rank: 42 },
    { re: /\b(hevc|h\.?265)\b/i, label: 'HEVC', rank: 38 },
    { re: /\braw\b/i, label: 'RAW', rank: 44 },
    { re: /\b(hd|720p?)\b/i, label: 'HD', rank: 30 },
    { re: /\b(sd|576p?|480p?)\b/i, label: 'SD', rank: 12 }
  ];
  function qualityOf(name) {
    var s = String(name || ''), best = null;
    QUALITY.forEach(function (q) {
      if (q.re.test(s) && (!best || q.rank > best.rank)) best = q;
    });
    var hevc = /\b(hevc|h\.?265)\b/i.test(s);
    var label = best ? best.label : '';
    if (hevc && label && label !== 'HEVC') label += ' HEVC';
    /* Playback order is deliberately not marketing quality order:
       FHD/HD/SD H.264 first, 4K later, HEVC last. Many providers'
       HEVC variants fail or stall in TV web players even when the
       same channel's HD/SD variant plays immediately. */
    var playbackRank = hevc ? 5
      : label === 'FHD' ? 50 : label === 'HD' ? 45
      : label === 'RAW' ? 43 : label === '' ? 40 : label === 'SD' ? 35
      : label === '4K' ? 25 : 20;
    return { label: label, rank: best ? best.rank : 20,
      playbackRank: playbackRank, hevc: hevc,
      codec: hevc ? 'HEVC/H.265' : 'H.264 (assumed)' };
  }
  var QUALITY_TOKEN =
    '(?:4k|uhd|2160p?|fhd|1080p?|full ?hd|hevc|h\.?265|hd|720p?|sd|576p?|480p?|raw)';
  function stripQuality(s, suffixOnly) {
    if (suffixOnly) {
      /* VOD titles keep quality words that are part of the title
         ("Raw Deal"); only provider suffixes are removed there. */
      for (var q = 0; q < 4; q++) {
        var stripped = s.replace(new RegExp(
          '[\\s\\-–|:()\\[\\]]*\\b' + QUALITY_TOKEN +
          '\\b[\\s\\-–|:()\\[\\]]*$', 'i'), '')
          .replace(/[\s\-–|:]+$/, '').trim();
        if (stripped === s) break;
        s = stripped;
      }
      return s;
    }
    /* Live quality/codec words belong in the badge, not the title,
       wherever the provider puts them: "DAZN HD 1", "HD DAZN 1",
       "DAZN 1 RAW" and "DAZN RAW 1" are all the same channel.
       Separators left around a removed token collapse to one space. */
    return s
      .replace(new RegExp('\\b' + QUALITY_TOKEN + '\\b', 'gi'), ' ')
      .replace(/[\s\-–|:()\[\]]+/g, ' ')
      .replace(/\s+/g, ' ').trim();
  }
  function cleanName(name, suffixOnly) {
    var s = String(name || '').trim()
      .replace(/[\u200b-\u200d\ufeff]/g, '')
      .replace(/\u1d34\u1d30/g, ' HD').replace(/\u2074\u1d37/g, ' 4K')
      .replace(/\u1d3f\u1d2c\u1d30/g, ' FHD');
    s = s.replace(/#{2,}/g, ' ').replace(/\s+/g, ' ').trim();
    /* Country prefixes: FI| FIN| FI: [FI] |UK| UK - PT: etc. */
    for (var i = 0; i < 3; i++) {
      var next = s
        .replace(/^\|?\s*[A-Z]{2,3}\s*\|\s*/i, '')
        .replace(/^\[\s*[A-Z]{2,3}\s*\]\s*/i, '')
        .replace(/^[A-Z]{2,3}\s*[:\-–]\s+/i, '')
        .replace(/^(FI|FIN|UK|US|USA|PT|SE|NO|DK|DE|ES|FR|IT|NL|PL)\s+/i, '');
      if (next === s) break; s = next.trim();
    }
    s = stripQuality(s, suffixOnly);
    return s || String(name || '').trim();
  }
  function isSeparator(channel) {
    var raw = String((channel && channel.name) || '').trim();
    if (!raw) return true;
    if (/#{2,}/.test(raw)) return true; /* ##### FINLAND ##### rows */
    if (/^[-=_*.\s]+$/.test(raw)) return true;
    var clean = cleanName(raw);
    if (!clean || clean.length < 2) return true;
    if (/^(ppv|event|placeholder|no event|coming soon)$/i.test(clean)) return true;
    return false;
  }
  function fold(s) {
    return String(s || '').toLowerCase()
      .normalize ? String(s || '').toLowerCase().normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '') : String(s || '').toLowerCase();
  }
  function kindOf(channel) {
    if (channel && ['live', 'movie', 'series', 'video'].indexOf(channel.kind) >= 0) return channel.kind;
    var t = String((channel && (channel.streamUrlTemplate || channel.url)) || '');
    if (t.indexOf('/movie/') >= 0) return 'movie';
    if (t.indexOf('/series/') >= 0) return 'series';
    return 'live';
  }
  /* Global combine: same clean channel + country is ONE card even when
     the provider repeats it in many groups (YLE TV1 in Finland, HD &
     HEVC, Play+ Raw...). Kind stays in the key so a live channel and
     a movie with the same title never merge. Variants keep their own
     group so group filtering / quality picker can show provenance. */
  /* Release year from the title only (0.6.43). Provider date fields
     are ignored: they are often added/updated dates, not releases.
     A parenthesised/bracketed year is release metadata and wins over
     a year that is part of the title ("Blade Runner 2049 (2017)" ->
     2017, "1917 (2019)" -> 2019); otherwise the last bare year is
     the release suffix ("Harbour 2024 HD"). Years after next year
     are never releases yet, so "(2046)" is bogus metadata and a bare
     2049 is title text: both sort as undated, never above new titles.
     Keep in sync with catalogue-index.js yearOf. */
  function vodYearInfo(name) {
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
  function vodYear(name) { return vodYearInfo(name).year; }
  function vodTitle(name) {
    var info = vodYearInfo(name);
    var s = String(name || '')
      .replace(/\[[^\]]*\]/g, ' ')
      .replace(/\|[^|]*$/, ' ')
      /* Boxed years are release metadata (valid or bogus future):
         drop them; bare title years like 2049/1917 stay. */
      .replace(/\(\s*(?:19|20)\d{2}(?:\s*[-\u2013/]\s*(?:19|20)\d{2})?\s*\)/g, ' ');
    if (info.year && !info.boxed) {
      /* Bare release suffix: remove only its last occurrence so an
         identical year inside the title itself survives. */
      var re = new RegExp('\\b' + info.year + '\\b', 'g'), m, at = -1;
      while ((m = re.exec(s))) at = m.index;
      if (at >= 0) s = s.slice(0, at) + ' ' + s.slice(at + 4);
    }
    s = cleanName(s, true);
    return s.replace(/\s+/g, ' ').trim();
  }
  function cleanGenre(group) {
    var s = String(group || '').trim()
      .replace(/^\|?\s*[A-Z]{2,3}\s*\|\s*/i, '')
      .replace(/^\[\s*[A-Z]{2,3}\s*\]\s*/i, '')
      .replace(/^[A-Z]{2,3}\s*[:\-–]\s+/i, '')
      .replace(/\b(movies?|series|vod|4k|uhd|fhd|hd|hevc)\b/gi, ' ')
      .replace(/[_|]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (!s || /^(en|pt|uk|us|other|general)$/i.test(s)) return 'Other';
    if (/top.*(imdb|oscar)|imdb|oscar/i.test(s)) return 'Top rated';
    if (/science fiction|fantasty|fantasy|sci[ -]?fi/i.test(s))
      return 'Sci-Fi & Fantasy';
    if (/broadway|musical/i.test(s)) return 'Musical';
    return s.toLowerCase().replace(/\b[a-z]/g, function (c) {
      return c.toUpperCase(); }).replace(/\s*\/\s*/g, ' / ');
  }
  function baseKey(channel) {
    var kind = kindOf(channel);
    /* User-source rows are distinct cards for EVERY kind (0.6.92):
       a Twitch channel sharing a playlist channel's name merged
       into that card and looked like Twitch never arrived; Plex
       movies/shows merged into same-title playlist cards likewise
       (411 Plex rows in Customize, no Plex card in App — and
       hiding the Playlist provider hid the Plex variant too).
       Playlist movies/series still combine across playlist
       providers below; each connected source keeps its own card,
       badge and provider-visibility. */
    if (channel && channel.sourceType)
      return 'source|' + channel.sourceType + '|' + kind + '|' +
        fold(channel.id || channel.sourceId || channel.name)
          .replace(/[^a-z0-9]+/g, '');
    if (kind !== 'live') {
      /* One entry per movie/series across every provider/language/
         genre list: country and provider tags never split a title.
         Year stays in the key so remakes stay separate. */
      var year = vodYear(channel.name) || '';
      return '|' + kind + '|' +
        fold(vodTitle(channel.name)).replace(/[^a-z0-9]+/g, '') +
        (year ? '|' + year : '');
    }
    /* Spacing/punctuation cannot split a channel; country stays in
       the key so plain same-name channels in two countries remain
       separate (combiner merges quality variants across lists). */
    return fold(channel.country || '') + '|live|' +
      fold(cleanName(channel.name)).replace(/[^a-z0-9]+/g, '');
  }
  /* Collapse variants; keep best-quality channel fields for playback,
     retain every variant for quality switching. Order preserved.
     Incremental combiner (0.6.24): add() only processes the new rows,
     so merging page 2..N behind Home never re-dedupes page 1. The
     old full dedupe on every merge blocked the TV main thread and
     made lists feel struck/slow while loading. */
  function createCombiner() {
    var byKey = {}, byCompat = {}, out = [], changedCountries = {};
    function compatKey(parts) {
      return parts[1] + '|' + parts[2] + '|' + (parts[3] || '');
    }
    function register(display) {
      var ck = compatKey(display.displayKey.split('|'));
      (byCompat[ck] || (byCompat[ck] = [])).push(display);
    }
    function addOne(c, added, changed) {
      if (!c || isSeparator(c)) return;
      var key = baseKey(c), q = qualityOf(c.name);
      /* Country-compatible merge: RTP 1 in a PT group + RTP 1 HD in
         an unprefixed group (OTHER) are one channel. Different known
         countries stay separate. */
      if (!byKey[key]) {
        var parts = key.split('|');
        var alt = (byCompat[compatKey(parts)] || []).filter(function (x) {
          var xp = x.displayKey.split('|');
          return xp[0] === parts[0] || !xp[0] || xp[0] === 'other' ||
            !parts[0] || parts[0] === 'other';
        })[0];
        if (alt) {
          if (c.country && c.country !== 'OTHER' &&
              (!alt.country || alt.country === 'OTHER')) {
            changedCountries[alt.displayKey] = alt.country || 'OTHER';
            alt.country = c.country;
          }
          key = alt.displayKey;
        }
      }
      /* Force recombine (0.6.31): NEVER adopt a pre-combined row
         as-is. Start-cache/service rows built under older rules
         kept DAZN 1 / DAZN HD 1 / DAZN RAW 1 split; flatten every
         variant and re-combine under current rules, every source. */
      if (c.variants && c.variants.length) {
        c.variants.forEach(function (v) {
          var flat = Object.assign({}, v, {
            country: v.country || c.country,
            group: v.group || c.group,
            kind: v.kind || c.kind });
          delete flat.variants; delete flat.displayKey;
          addOne(flat, added, changed);
        });
        return;
      }
      var existing = byKey[key];
      var prevCountry = existing ? (existing.country || 'OTHER') : null;
      if (existing) {
        var vid = (c.name || '') + '|' + (c.group || '') + '|' +
          (c.streamUrlTemplate || c.url || '');
        /* Refresh metadata on the display (0.6.84): a re-fetched
           YouTube row carries thumbnail/author/date the persisted
           row lacked; without this the card kept initials forever. */
        ['author', 'publishedAt', 'views', 'duration', 'description',
         'embedUrl', 'sourceType'].forEach(function (f) {
          if (c[f] && !existing[f]) existing[f] = c[f]; });
        if (c.logo && (!existing.logo ||
            /youtube\.com\/(v\/|watch)/.test(String(existing.logo))))
          existing.logo = c.logo;
        if (c.author && (!existing.group || existing.group === 'Videos'))
          existing.group = c.author;
        delete existing._cardMeta; delete existing._gfold;
        var dup = existing.variants.some(function (v) {
          return ((v.name || '') + '|' + (v.group || '') + '|' +
            (v.streamUrlTemplate || v.url || '')) === vid; });
        if (dup) return;
        if ((!existing.country || existing.country === 'OTHER') &&
            c.country && c.country !== 'OTHER')
          existing.country = c.country;
      }
      var variant = Object.assign({}, c,
        { qualityLabel: q.label || 'SD', qualityRank: q.rank,
          playbackRank: q.playbackRank, codec: q.codec, hevc: q.hevc });
      if (!existing) {
        var yr = (kindOf(c) === 'movie' || kindOf(c) === 'series')
          ? (vodYear(c.name) || '') : '';
        var display = Object.assign({}, c, {
          displayName: (kindOf(c) === 'movie' || kindOf(c) === 'series')
            ? vodTitle(c.name) + (yr ? ' (' + yr + ')' : '')
            : cleanName(c.name),
          displayKey: key,
          qualityLabel: q.label, qualityRank: q.rank,
          playbackRank: q.playbackRank, codec: q.codec, hevc: q.hevc,
          variants: [variant], variantIndex: 0
        });
        byKey[key] = display; out.push(display); register(display);
        added.push(display); return;
      }
      /* Insert at playback-rank position instead of re-sorting every
         variant list on every row. */
      var at = existing.variants.length;
      while (at > 0 &&
          ((existing.variants[at - 1].playbackRank || 0) <
            (variant.playbackRank || 0) ||
           ((existing.variants[at - 1].playbackRank || 0) ===
             (variant.playbackRank || 0) &&
            existing.variants[at - 1].qualityRank < variant.qualityRank)))
        at--;
      existing.variants.splice(at, 0, variant);
      var best = existing.variants[0];
      var keepLogo = existing.logo || c.logo || best.logo;
      var keepTpl = existing.logoPathTemplate || c.logoPathTemplate ||
        best.logoPathTemplate;
      if (at === 0 || keepLogo !== existing.logo ||
          keepTpl !== existing.logoPathTemplate) {
        var keep = { displayName: existing.displayName, displayKey: key,
          country: (existing.country && existing.country !== 'OTHER')
            ? existing.country : best.country,
          variants: existing.variants,
          variantIndex: (existing.variantIndex || 0) +
            (at <= (existing.variantIndex || 0) && at > 0 ? 1 : 0),
          qualityLabel: best.qualityLabel,
          qualityRank: best.qualityRank, playbackRank: best.playbackRank,
          codec: best.codec, hevc: best.hevc };
        Object.assign(existing, best, keep);
        if (keepLogo) existing.logo = keepLogo;
        if (keepTpl) existing.logoPathTemplate = keepTpl;
      }
      if (prevCountry && prevCountry !== (existing.country || 'OTHER'))
        changedCountries[key] = prevCountry;
      if (existing.variants.length > 1 && !existing.qualityLabel)
        existing.qualityLabel = best.qualityLabel || 'SD';
      changed.push(existing);
    }
    return {
      /* Remove variants matching predicate (stale sources, 0.6.90).
         Displays left with no variants are removed entirely;
         displays keeping other variants adopt the first remaining
         variant's fields. Returns removed + changed displays. */
      pruneVariants: function (predicate) {
        var removed = [], changed = [];
        for (var i = out.length - 1; i >= 0; i--) {
          var display = out[i];
          var kept = (display.variants || []).filter(function (v) {
            return !predicate(v, display); });
          if (kept.length === (display.variants || []).length) continue;
          if (!kept.length) {
            out.splice(i, 1);
            delete byKey[display.displayKey];
            var ck = compatKey(display.displayKey.split('|'));
            if (byCompat[ck]) byCompat[ck] = byCompat[ck].filter(
              function (x) { return x !== display; });
            removed.push(display);
          } else {
            var keep = { displayName: display.displayName,
              displayKey: display.displayKey, variants: kept,
              variantIndex: 0 };
            ['sourceType', 'sourceId', 'embedUrl', 'author'].forEach(
              function (f) { if (!kept[0][f]) delete display[f]; });
            Object.assign(display, kept[0], keep);
            changed.push(display);
          }
        }
        return { removed: removed, changed: changed };
      },
      add: function (rows) {
        var added = [], changed = [], seenChanged = {};
        changedCountries = {};
        (rows || []).forEach(function (c) { addOne(c, added, changed); });
        changed = changed.filter(function (c) {
          if (seenChanged[c.displayKey]) return false;
          seenChanged[c.displayKey] = 1; return true; });
        return { added: added, changed: changed, list: out,
          changedCountries: changedCountries };
      },
      list: function () { return out; },
      byKey: function (key) { return byKey[key] || null; },
      size: function () { return out.length; }
    };
  }
  function dedupe(list) {
    var combiner = createCombiner();
    combiner.add(list || []);
    var out = combiner.list();
    out.forEach(function (c) {
      if (c.variants.length === 1 && !qualityOf(c.name).label)
        c.qualityLabel = '';
    });
    return out;
  }
  function selectVariant(channel, index) {
    if (!channel || !channel.variants || !channel.variants.length)
      return channel;
    var i = Math.max(0, Math.min(index || 0, channel.variants.length - 1));
    var v = channel.variants[i];
    var keep = { displayName: channel.displayName,
      displayKey: channel.displayKey, variants: channel.variants,
      variantIndex: i, qualityLabel: v.qualityLabel,
      qualityRank: v.qualityRank, playbackRank: v.playbackRank,
      codec: v.codec, hevc: v.hevc };
    var keepLogo = channel.logo || v.logo;
    var keepTpl = channel.logoPathTemplate || v.logoPathTemplate;
    var out = Object.assign(channel, v, keep);
    if (keepLogo) out.logo = keepLogo;
    if (keepTpl) out.logoPathTemplate = keepTpl;
    return out;
  }
  function cycleVariant(channel) {
    if (!channel || !channel.variants || channel.variants.length < 2)
      return channel;
    return selectVariant(channel,
      ((channel.variantIndex || 0) + 1) % channel.variants.length);
  }
  var api = { cleanName: cleanName, vodTitle: vodTitle, vodYear: vodYear,
    cleanGenre: cleanGenre,
    qualityOf: qualityOf,
    isSeparator: isSeparator, baseKey: baseKey, kindOf: kindOf, dedupe: dedupe, createCombiner: createCombiner,
    cycleVariant: cycleVariant, selectVariant: selectVariant };
  global.KanalistoDisplay = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
