/* Kanalisto bring-your-own sources (single responsibility: adapters
   for non-M3U sources the user owns — Plex, Jellyfin/Emby, YouTube,
   Twitch, legal FAST HLS, RSS/podcasts, DLNA/NAS ContentDirectory).
   Identical copy in apps/tizen/js/sources.js.
   Privacy contract: configs (server URL, username, password, token)
   live ONLY in the TV encrypted vault; the phone sends them once,
   end-to-end encrypted to this TV. Catalogue rows carry stream
   templates with a {sourceToken} placeholder — never the token —
   and nothing here talks to the Kanalisto backend (zero backend
   metadata). Errors are generic codes: no URL/host/credential in
   messages. fetch is injected for tests. */
(function (global) {
  'use strict';
  var TYPES = ['plex', 'jellyfin', 'emby', 'youtube', 'twitch',
    'fast', 'rss', 'dlna'];
  var CAP = 5000;

  function fail(code) { var e = new Error(code); e.code = code; return e; }
  function cleanUrl(u) {
    return String(u || '').trim().replace(/\/+$/, '');
  }
  function isHttp(u) { return /^https?:\/\//i.test(String(u || '')); }

  /* Validate + normalise a config from the phone. Throws generic
     codes only. id is stable per type+url so re-adding replaces. */
  function normalizeConfig(raw) {
    raw = raw || {};
    var type = String(raw.type || '').toLowerCase().trim();
    if (TYPES.indexOf(type) < 0) throw fail('source_type');
    var cfg = {
      type: type,
      name: String(raw.name || '').trim().slice(0, 60) ||
        (type.charAt(0).toUpperCase() + type.slice(1)),
      url: cleanUrl(raw.url),
      username: String(raw.username || '').trim(),
      password: String(raw.password || ''),
      token: String(raw.token || '').trim(),
      userId: String(raw.userId || '').trim()
    };
    if (type === 'twitch') {
      cfg.channel = String(raw.channel || raw.url || '').trim()
        .replace(/^https?:\/\/(www\.)?twitch\.tv\//i, '')
        .replace(/[^A-Za-z0-9_]/g, '');
      if (!cfg.channel) throw fail('source_channel');
      cfg.url = 'https://www.twitch.tv/' + cfg.channel;
    } else if (type === 'youtube') {
      cfg.url = youtubeFeedUrl(cfg.url);
      if (!cfg.url) throw fail('source_url');
    } else if (!isHttp(cfg.url)) throw fail('source_url');
    if ((type === 'plex') && !cfg.token) throw fail('source_token');
    if ((type === 'jellyfin' || type === 'emby') &&
        !cfg.token && !(cfg.username && cfg.password))
      throw fail('source_login');
    cfg.id = type + ':' + cfg.url.toLowerCase();
    return cfg;
  }

  /* YouTube channel/playlist page or bare ID -> public RSS feed
     (no API key, no account). */
  function youtubeFeedUrl(input) {
    var s = String(input || '').trim();
    var m = /[?&]list=([A-Za-z0-9_-]+)/.exec(s) ||
      /^(PL[A-Za-z0-9_-]{10,})$/.exec(s);
    if (m) return 'https://www.youtube.com/feeds/videos.xml?playlist_id=' + m[1];
    m = /channel\/(UC[A-Za-z0-9_-]+)/.exec(s) ||
      /[?&]channel_id=(UC[A-Za-z0-9_-]+)/.exec(s) ||
      /^(UC[A-Za-z0-9_-]{10,})$/.exec(s);
    if (m) return 'https://www.youtube.com/feeds/videos.xml?channel_id=' + m[1];
    if (/feeds\/videos\.xml/.test(s)) return s;
    return '';
  }

  /* Unified category per row (0.6.64): Live / Movies / Series /
     Videos regardless of source; group is genre/category, never
     the source name (provenance = source badge via sourceType). */
  var KIND_GROUP = { live: 'Live', movie: 'Movies',
    series: 'Series', video: 'Videos' };
  function row(cfg, fields) {
    var kind = fields.kind || 'video';
    return {
      id: cfg.id + '|' + fields.id,
      name: fields.name, displayName: fields.name,
      group: fields.group || KIND_GROUP[kind] || 'Videos', kind: kind,
      country: 'OTHER', sourceType: cfg.type, sourceId: cfg.id,
      year: fields.year || 0, logo: fields.logo || '',
      author: fields.author || '',
      publishedAt: fields.publishedAt || 0,
      views: fields.views || 0, duration: fields.duration || 0,
      description: fields.description || '',
      streamUrlTemplate: fields.stream || '',
      embedUrl: fields.embed || ''
    };
  }
  function xmlText(block, tag) {
    var m = new RegExp('<' + tag + '(?:\\s[^>]*)?>([\\s\\S]*?)</' +
      tag + '>', 'i').exec(block || '');
    return m ? decodeXml(m[1].trim()) : '';
  }
  function decodeXml(s) {
    return String(s || '')
      .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
      .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
      .replace(/&amp;/g, '&');
  }
  function attr(block, name) {
    var m = new RegExp(name + '="([^"]*)"', 'i').exec(block || '');
    return m ? decodeXml(m[1]) : '';
  }

  /* --- parsers (pure, unit-tested with fake data) --- */
  function parseDateMs(s) {
    var ms = Date.parse(String(s || ''));
    return isFinite(ms) && ms > 0 ? ms : 0;
  }
  function parseDurationSec(s) {
    s = String(s || '').trim();
    if (/^\d+$/.test(s)) return Number(s) || 0;
    var parts = s.split(':').map(Number);
    if (parts.some(function (n) { return !isFinite(n); })) return 0;
    return parts.reduce(function (a, n) { return a * 60 + n; }, 0);
  }
  function parseYoutubeFeed(cfg, text) {
    var out = [], entries = String(text || '').split(/<entry>/).slice(1);
    entries.forEach(function (e) {
      var vid = xmlText(e, 'yt:videoId');
      var title = xmlText(e, 'title');
      if (!vid || !title) return;
      /* Real feeds put <media:content url="youtube.com/v/ID"> BEFORE
         <media:thumbnail>: taking the first url= grabbed the watch
         page as the "thumbnail", so every card fell back to
         initials (0.6.84). Thumbnail element only, else the
         canonical ytimg URL for the video id. */
      var tm = /<media:thumbnail[^>]*url="([^"]+)"/i.exec(e);
      var thumb = tm ? decodeXml(tm[1]) : '';
      if (!/^https:\/\//.test(thumb))
        thumb = 'https://i.ytimg.com/vi/' + vid + '/hqdefault.jpg';
      var author = xmlText(e, 'name');
      var viewsM = /<media:statistics[^>]*views="(\d+)"/i.exec(e);
      var durM = /<media:content[^>]*duration="(\d+)"/i.exec(e);
      out.push(row(cfg, { id: vid, name: title, kind: 'video',
        logo: thumb, author: author, group: author || 'Videos',
        publishedAt: parseDateMs(xmlText(e, 'published') ||
          xmlText(e, 'updated')),
        views: viewsM ? Number(viewsM[1]) || 0 : 0,
        duration: durM ? Number(durM[1]) || 0 : 0,
        description: xmlText(e, 'media:description').slice(0, 280),
        embed: 'https://www.youtube.com/embed/' + vid +
          '?autoplay=1&rel=0' }));
    });
    /* Newest first: subscriptions are a feed, not a catalogue. */
    out.sort(function (a, b) {
      return (b.publishedAt || 0) - (a.publishedAt || 0); });
    return out.slice(0, CAP);
  }
  function parseRss(cfg, text) {
    var out = [], items = String(text || '').split(/<item[\s>]/).slice(1);
    items.forEach(function (it) {
      var title = xmlText(it, 'title');
      var enc = /<enclosure[^>]*url="([^"]+)"/i.exec(it) ||
        /<media:content[^>]*url="([^"]+)"/i.exec(it);
      var url = enc ? decodeXml(enc[1]) : '';
      if (!title || !isHttp(url)) return;
      var img = /<media:thumbnail[^>]*url="([^"]+)"/i.exec(it) ||
        /<itunes:image[^>]*href="([^"]+)"/i.exec(it);
      var author = xmlText(it, 'itunes:author') ||
        xmlText(it, 'dc:creator');
      out.push(row(cfg, { id: url, name: title, kind: 'video',
        logo: img ? decodeXml(img[1]) : '', stream: url,
        author: author, group: author || 'Videos',
        publishedAt: parseDateMs(xmlText(it, 'pubDate')),
        duration: parseDurationSec(xmlText(it, 'itunes:duration')),
        description: xmlText(it, 'description')
          .replace(/<[^>]+>/g, '').slice(0, 280) }));
    });
    return out.slice(0, CAP);
  }
  function parseM3u(cfg, text) {
    var out = [], name = '', logo = '', grp = '', lines = String(text || '')
      .split(/\r?\n/);
    lines.forEach(function (line) {
      line = line.trim();
      if (/^#EXTINF/i.test(line)) {
        name = line.slice(line.lastIndexOf(',') + 1).trim();
        logo = attr(line, 'tvg-logo');
        grp = attr(line, 'group-title');
      } else if (isHttp(line)) {
        out.push(row(cfg, { id: line, name: name || cfg.name,
          kind: 'live', group: grp || 'Live',
          logo: isHttp(logo) ? logo : '', stream: line }));
        name = ''; logo = ''; grp = '';
      }
    });
    return out.slice(0, CAP);
  }
  function parseDlna(cfg, text) {
    var didl = decodeXml(String(text || ''));
    var out = [], items = didl.split(/<item[\s>]/).slice(1);
    items.forEach(function (it) {
      var title = xmlText(it, 'dc:title') || xmlText(it, 'title');
      var res = /<res[^>]*>([\s\S]*?)<\/res>/i.exec(it);
      var url = res ? decodeXml(res[1].trim()) : '';
      if (!title || !isHttp(url)) return;
      var cls = xmlText(it, 'upnp:class');
      out.push(row(cfg, { id: url, name: title,
        kind: /videoItem\.movie/.test(cls) ? 'movie' : 'video',
        stream: url }));
    });
    return out.slice(0, CAP);
  }
  function plexRows(cfg, meta) {
    var out = [];
    (meta || []).forEach(function (m) {
      var part = m && m.Media && m.Media[0] && m.Media[0].Part &&
        m.Media[0].Part[0];
      if (!m || !m.title || !part || !part.key) return;
      var kind = m.type === 'episode' || m.type === 'show'
        ? 'series' : m.type === 'movie' ? 'movie' : 'video';
      var name = m.type === 'episode' && m.grandparentTitle
        ? m.grandparentTitle + ' — ' + m.title : m.title;
      out.push(row(cfg, { id: String(m.ratingKey || part.key),
        name: name, kind: kind, year: Number(m.year) || 0,
        group: (m.Genre && m.Genre[0] && m.Genre[0].tag) || '',
        logo: m.thumb ? cfg.url + m.thumb +
          '?X-Plex-Token={sourceToken}' : '',
        stream: cfg.url + part.key +
          '?X-Plex-Token={sourceToken}' }));
    });
    return out.slice(0, CAP);
  }
  function jellyfinRows(cfg, items) {
    var out = [];
    (items || []).forEach(function (m) {
      if (!m || !m.Id || !m.Name) return;
      if (m.Type === 'Series' || m.Type === 'Folder' ||
          m.Type === 'CollectionFolder') return;
      var name = m.Type === 'Episode' && m.SeriesName
        ? m.SeriesName + ' — ' + m.Name : m.Name;
      out.push(row(cfg, { id: String(m.Id), name: name,
        kind: m.Type === 'Episode' ? 'series'
          : m.Type === 'Movie' ? 'movie' : 'video',
        group: (m.Genres && m.Genres[0]) || '',
        year: Number(m.ProductionYear) || 0,
        logo: cfg.url + '/Items/' + m.Id +
          '/Images/Primary?api_key={sourceToken}',
        stream: cfg.url + '/Videos/' + m.Id +
          '/stream?static=true&api_key={sourceToken}' }));
    });
    return out.slice(0, CAP);
  }
  function twitchRows(cfg) {
    return [row(cfg, { id: cfg.channel, name: cfg.channel,
      kind: 'live',
      embed: 'https://player.twitch.tv/?channel=' +
        encodeURIComponent(cfg.channel) +
        '&parent=kanalisto.onrender.com&muted=false' })];
  }

  /* --- fetch adapters (fetch injected; TV talks to the user's
     own server/service directly, backend never involved) --- */
  function get(fetchImpl, url, opts) {
    return fetchImpl(url, opts || {}).then(function (r) {
      if (!r || !r.ok) throw fail('source_http_' + (r && r.status || 0));
      return r;
    }).catch(function (e) {
      if (e && e.code) throw e;
      throw fail('source_unreachable');
    });
  }
  function fetchPlex(cfg, fetchImpl) {
    var headers = { 'X-Plex-Token': cfg.token,
      'Accept': 'application/json' };
    return get(fetchImpl, cfg.url + '/library/sections',
      { headers: headers }).then(function (r) { return r.json(); })
    .then(function (data) {
      var dirs = (data && data.MediaContainer &&
        data.MediaContainer.Directory) || [];
      var chain = Promise.resolve([]);
      dirs.forEach(function (d) {
        if (d.type !== 'movie' && d.type !== 'show') return;
        chain = chain.then(function (acc) {
          return get(fetchImpl, cfg.url + '/library/sections/' +
            d.key + '/all', { headers: headers })
          .then(function (r) { return r.json(); })
          .then(function (j) {
            return acc.concat(plexRows(cfg,
              j && j.MediaContainer && j.MediaContainer.Metadata));
          }).catch(function () { return acc; });
        });
      });
      return chain;
    });
  }
  function fetchJellyfin(cfg, fetchImpl, onToken) {
    var auth = 'MediaBrowser Client="Kanalisto", Device="TV", ' +
      'DeviceId="kanalisto-tv", Version="1"';
    var login = cfg.token ? Promise.resolve(
      { token: cfg.token, userId: cfg.userId || '' })
      : get(fetchImpl, cfg.url + '/Users/AuthenticateByName', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json',
            'X-Emby-Authorization': auth, 'Authorization': auth },
          body: JSON.stringify({ Username: cfg.username,
            Pw: cfg.password })
        }).then(function (r) { return r.json(); })
        .then(function (j) {
          if (!j || !j.AccessToken) throw fail('source_login');
          if (onToken) onToken(j.AccessToken,
            j.User && j.User.Id || '');
          return { token: j.AccessToken,
            userId: j.User && j.User.Id || '' };
        });
    return login.then(function (session) {
      var headers = { 'X-Emby-Token': session.token,
        'Authorization': auth + ', Token="' + session.token + '"' };
      var itemsUrl = session.userId
        ? cfg.url + '/Users/' + session.userId + '/Items'
        : cfg.url + '/Items';
      return get(fetchImpl, itemsUrl +
        '?Recursive=true&IncludeItemTypes=Movie,Episode,Video' +
        '&Limit=' + CAP + '&Fields=ProductionYear,SeriesName,Genres',
        { headers: headers })
      .then(function (r) { return r.json(); })
      .then(function (j) { return jellyfinRows(cfg, j && j.Items); });
    });
  }
  function fetchDlna(cfg, fetchImpl) {
    var body = '<?xml version="1.0"?>' +
      '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"' +
      ' s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">' +
      '<s:Body><u:Browse xmlns:u="urn:schemas-upnp-org:service:' +
      'ContentDirectory:1"><ObjectID>0</ObjectID>' +
      '<BrowseFlag>BrowseDirectChildren</BrowseFlag><Filter>*</Filter>' +
      '<StartingIndex>0</StartingIndex><RequestedCount>' + CAP +
      '</RequestedCount><SortCriteria></SortCriteria></u:Browse>' +
      '</s:Body></s:Envelope>';
    return get(fetchImpl, cfg.url, { method: 'POST',
      headers: { 'Content-Type': 'text/xml; charset="utf-8"',
        'SOAPAction': '"urn:schemas-upnp-org:service:' +
          'ContentDirectory:1#Browse"' },
      body: body }).then(function (r) { return r.text(); })
    .then(function (t) { return parseDlna(cfg, t); });
  }
  function fetchSource(cfg, fetchImpl, onToken) {
    fetchImpl = fetchImpl || (global.fetch && global.fetch.bind(global));
    if (!fetchImpl) return Promise.reject(fail('source_unreachable'));
    if (cfg.type === 'twitch')
      return Promise.resolve(twitchRows(cfg));
    if (cfg.type === 'plex') return fetchPlex(cfg, fetchImpl);
    if (cfg.type === 'jellyfin' || cfg.type === 'emby')
      return fetchJellyfin(cfg, fetchImpl, onToken);
    if (cfg.type === 'dlna') return fetchDlna(cfg, fetchImpl);
    return get(fetchImpl, cfg.url).then(function (r) {
      return r.text();
    }).then(function (text) {
      if (cfg.type === 'youtube') return parseYoutubeFeed(cfg, text);
      if (cfg.type === 'rss') return parseRss(cfg, text);
      /* fast: an .m3u of legal FAST channels, or one HLS stream */
      if (/#EXTM3U|#EXTINF/i.test(text) &&
          !/#EXT-X-STREAM-INF|#EXT-X-TARGETDURATION/i.test(text))
        return parseM3u(cfg, text);
      return [row(cfg, { id: cfg.url, name: cfg.name,
        kind: 'live', stream: cfg.url })];
    });
  }

  var api = { TYPES: TYPES, normalizeConfig: normalizeConfig,
    youtubeFeedUrl: youtubeFeedUrl, fetchSource: fetchSource,
    parseYoutubeFeed: parseYoutubeFeed, parseRss: parseRss,
    parseM3u: parseM3u, parseDlna: parseDlna,
    plexRows: plexRows, jellyfinRows: jellyfinRows,
    twitchRows: twitchRows };
  global.KanalistoSources = api;
  if (typeof module !== 'undefined' && module.exports)
    module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
