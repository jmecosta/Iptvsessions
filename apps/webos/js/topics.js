/* Topic inference for IPTV catalogues (single responsibility).
   Providers name groups inconsistently ("FI: SPORT", "Viaplay Urheilu",
   "Kids", "DOKUMENTTI"...); topics normalize them for browsing +
   Customize TV. Shared verbatim: TV apps, PWA, backend. */
(function (global) {
  'use strict';
  var TOPICS = ['Sports', 'Movies', 'Series', 'News', 'Kids', 'Music',
    'Documentary', 'Entertainment', 'General'];
  var RULES = [
    ['Sports', /\b(sport|urheilu|futbol|football|soccer|desporto|desportos|deporte|deportes|esporte|sportti|bein|eurosport|viaplay sport|c ?more sport|nba|nfl|nhl|f1|motogp|tennis|golf|boxing|ufc|mma)\b/],
    ['News', /\b(news|uutiset|noticias|noticias|nachrichten|actualidad|bbc news|cnn|sky news|euronews|weather|saa)\b/],
    ['Kids', /\b(kids|children|lasten|barn|enfants|ninos|criancas|cartoon|disney|nick|junior|baby)\b/],
    ['Music', /\b(music|musiikki|musica|musik|mtv|vh1|radio|hits|concert)\b/],
    ['Documentary', /\b(doc|documentary|dokumentti|documental|discovery|nat ?geo|national geographic|history|historia|nature|luonto|science|tiede|animal planet)\b/],
    ['Movies', /\b(movie|movies|film|films|elokuva|peliculas|filmes|cine|cinema|vod|hbo|cinemax)\b/],
    ['Series', /\b(series|serie|sarjat|tv ?shows|shows|drama series)\b/],
    ['Entertainment', /\b(entertainment|viihde|general|yleis|variety|comedy|komedia|reality|lifestyle|travel|food|ruoka|cooking)\b/]
  ];
  function fold(s) {
    s = String(s || '');
    if (s.normalize) s = s.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    return s.toLowerCase();
  }
  function kindOf(channel) {
    if (channel && ['live', 'movie', 'series', 'video'].indexOf(channel.kind) >= 0) return channel.kind;
    var t = String((channel && (channel.streamUrlTemplate || channel.url)) || '');
    if (t.indexOf('/movie/') >= 0) return 'movie';
    if (t.indexOf('/series/') >= 0) return 'series';
    return 'live';
  }
  function topicOf(channel) {
    var kind = kindOf(channel);
    if (kind === 'movie') return 'Movies';
    if (kind === 'series') return 'Series';
    if (kind === 'video') return 'Videos';
    /* Combined channels carry variants from several provider groups;
       any variant's group counts (a sports-group variant makes the
       combined card Sports even if the picked variant is General). */
    var parts = [((channel && channel.group) || ''),
      ((channel && channel.name) || '')];
    ((channel && channel.variants) || []).forEach(function (v) {
      parts.push(v.group || ''); parts.push(v.name || '');
    });
    var text = fold(parts.join(' '));
    for (var i = 0; i < RULES.length; i++) {
      if (RULES[i][1].test(text)) return RULES[i][0];
    }
    return 'General';
  }
  function summarize(channels) {
    var counts = {};
    (channels || []).forEach(function (c) {
      var t = topicOf(c);
      counts[t] = (counts[t] || 0) + 1;
    });
    return TOPICS.filter(function (t) { return counts[t]; })
      .map(function (t) { return { name: t, count: counts[t] }; });
  }
  /* Unified UX (0.6.64): every source (playlist, Plex, Jellyfin,
     YouTube, Twitch, FAST, RSS, DLNA) is categorized into ONE of
     Live / Movies / Series / Videos and mixed in Home + search.
     Provenance is a small source badge on the card, never a
     separate section or rail. */
  var CATEGORIES = [
    { id: 'live', kind: 'live', label: 'Live' },
    { id: 'movies', kind: 'movie', label: 'Movies' },
    { id: 'series', kind: 'series', label: 'Series' },
    { id: 'videos', kind: 'video', label: 'Videos' }
  ];
  function categoryOf(channel) {
    var k = kindOf(channel);
    return k === 'movie' ? 'movies' : k === 'series' ? 'series'
      : k === 'video' ? 'videos' : 'live';
  }
  var SOURCE_LABELS = { playlist: 'Playlist', plex: 'Plex',
    jellyfin: 'Jellyfin', emby: 'Emby', youtube: 'YouTube',
    twitch: 'Twitch', fast: 'FAST', rss: 'RSS', dlna: 'DLNA / NAS' };
  function sourceType(channel) {
    if (!channel) return '';
    var t = String(channel.sourceType || '').toLowerCase();
    if (t && t !== 'playlist' && SOURCE_LABELS[t]) return t;
    var vars = channel.variants || [];
    for (var i = 0; i < vars.length; i++) {
      var vt = String(vars[i].sourceType || '').toLowerCase();
      if (vt && vt !== 'playlist' && SOURCE_LABELS[vt]) return vt;
    }
    return '';
  }
  function sourceLabel(channel) {
    var t = sourceType(channel);
    return t ? SOURCE_LABELS[t] : '';
  }
  var api = { TOPICS: TOPICS, topicOf: topicOf, summarize: summarize,
    kindOf: kindOf, CATEGORIES: CATEGORIES, categoryOf: categoryOf,
    sourceType: sourceType, sourceLabel: sourceLabel,
    SOURCE_LABELS: SOURCE_LABELS };
  global.KanalistoTopics = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
