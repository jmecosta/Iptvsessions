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
    if (channel && ['live', 'movie', 'series'].indexOf(channel.kind) >= 0) return channel.kind;
    var t = String((channel && (channel.streamUrlTemplate || channel.url)) || '');
    if (t.indexOf('/movie/') >= 0) return 'movie';
    if (t.indexOf('/series/') >= 0) return 'series';
    return 'live';
  }
  function topicOf(channel) {
    var kind = kindOf(channel);
    if (kind === 'movie') return 'Movies';
    if (kind === 'series') return 'Series';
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
  var api = { TOPICS: TOPICS, topicOf: topicOf, summarize: summarize, kindOf: kindOf };
  global.KanalistoTopics = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
