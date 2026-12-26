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
      userId: String(raw.userId || '').trim(),
      /* Plex free providers (0.6.86): 'vod' = free movies/shows,
         'epg' = free Live TV, '' = user's own server. Inferred
         from the provider host so older configs still work. */
      provider: String(raw.provider || '').trim().toLowerCase(),
      clientId: String(raw.clientId || '').trim().slice(0, 80),
      /* Twitch followed-channel metadata from the phone sync
         (profile/live snapshot; refreshed on every Connect). */
      broadcasterId: String(raw.broadcasterId || '').trim().slice(0, 30),
      profileImage: isHttp(raw.profileImage)
        ? String(raw.profileImage).slice(0, 300) : '',
      offlineImage: isHttp(raw.offlineImage)
        ? String(raw.offlineImage).slice(0, 300) : '',
      live: !!raw.live,
      liveTitle: String(raw.liveTitle || '').trim().slice(0, 140),
      liveGame: String(raw.liveGame || '').trim().slice(0, 80),
      viewers: Math.max(0, Number(raw.viewers) || 0),
      startedAt: String(raw.startedAt || '').trim().slice(0, 40),
      thumbnail: isHttp(raw.thumbnail)
        ? String(raw.thumbnail).slice(0, 300) : ''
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
    if (type === 'plex') {
      if (!cfg.provider) {
        if (/vod\.provider\.plex\.tv/i.test(cfg.url)) cfg.provider = 'vod';
        else if (/epg\.provider\.plex\.tv/i.test(cfg.url)) cfg.provider = 'epg';
        else if (/discover\.provider\.plex\.tv/i.test(cfg.url))
          cfg.provider = 'discover';
      }
      if (!cfg.token) throw fail('source_token');
    }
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
  function plexAbs(cfg, u) {
    u = String(u || '');
    if (!u) return '';
    /* Never persist a real token in a row: placeholder only. */
    u = u.replace(/([?&]X-Plex-Token=)[^&]*/i, '$1{sourceToken}');
    if (/^https?:\/\//i.test(u)) return u;
    return cfg.url + (u.charAt(0) === '/' ? u : '/' + u);
  }
  function plexStream(cfg, m, part) {
    if (part && part.key) {
      var u = plexAbs(cfg, part.key);
      if (!/[?&]X-Plex-Token=/.test(u))
        u += (u.indexOf('?') >= 0 ? '&' : '?') +
          'X-Plex-Token={sourceToken}';
      return u;
    }
    if (m.type === 'channel' && m.ratingKey)
      return cfg.url + '/library/parts/' +
        encodeURIComponent(m.ratingKey) +
        '.m3u8?X-Plex-Token={sourceToken}';
    /* Free VOD hub items often carry no Part: play via the
       provider's universal HLS transcode of the metadata item
       (ads/session stay Plex-side, token injected on TV only). */
    if (cfg.provider && m.ratingKey)
      return cfg.url + '/video/:/transcode/universal/start.m3u8' +
        '?path=' + encodeURIComponent('/library/metadata/' + m.ratingKey) +
        '&mediaIndex=0&partIndex=0&protocol=hls&fastSeek=1' +
        '&directPlay=0&directStream=1&subtitleSize=100&audioBoost=100' +
        '&location=lan&X-Plex-Token={sourceToken}' +
        '&X-Plex-Client-Identifier=' +
        encodeURIComponent(cfg.clientId || 'kanalisto-tv') +
        '&X-Plex-Session-Identifier=' +
        encodeURIComponent((cfg.clientId || 'kanalisto-tv') + '-' +
          m.ratingKey);
    return '';
  }
  function plexRows(cfg, meta) {
    var out = [];
    (meta || []).forEach(function (m) {
      if (!m || !m.title) return;
      var part = m.Media && m.Media[0] && m.Media[0].Part &&
        m.Media[0].Part[0];
      var stream = plexStream(cfg, m, part);
      /* Official Plex metadata types: movie/show/season/episode
         (+ channel/clip). Shows/seasons are containers — kept as
         series rows for episode expansion, never playable alone. */
      if (m.type === 'show' || m.type === 'season') stream = '';
      if (!stream && m.type !== 'show' && m.type !== 'season') return;
      var kind = m.type === 'channel' ? 'live'
        : m.type === 'episode' || m.type === 'show' ||
          m.type === 'season' ? 'series'
        : m.type === 'movie' ? 'movie' : 'video';
      var name = m.type === 'episode' && m.grandparentTitle
        ? m.grandparentTitle + ' \u2014 ' + m.title : m.title;
      var thumb = m.thumb || m.art || m.grandparentThumb || '';
      out.push(row(cfg, { id: String(m.ratingKey || (part && part.key) ||
          m.title),
        name: name, kind: kind, year: Number(m.year) || 0,
        group: (m.Genre && m.Genre[0] && m.Genre[0].tag) ||
          m.librarySectionTitle || '',
        author: m.grandparentTitle || '',
        duration: m.duration ? Math.round(Number(m.duration) / 1000) : 0,
        description: String(m.summary || '').slice(0, 280),
        logo: thumb ? plexAbs(cfg, thumb) +
          (/[?&]X-Plex-Token=/.test(thumb) ? '' :
            (thumb.indexOf('?') >= 0 ? '&' : '?') +
            'X-Plex-Token={sourceToken}') : '',
        stream: stream }));
    });
    return out.slice(0, CAP);
  }
  /* Hub payload (VOD/EPG providers): MediaContainer.Hub[].Metadata[]
     plus plain Metadata[] (sections/grid). Live grid airings carry
     their Channel[]; surface the channel, not the airing. */
  function plexHubRows(cfg, data) {
    var mc = (data && data.MediaContainer) || {};
    var meta = [];
    /* Live grid/hub airings carry Channel[]: surface the channel,
       not the airing — in Hub metadata too, not only plain
       Metadata (airings typed episode/movie hid Plex Live TV
       inside Movies/Series). */
    var hubMeta = [];
    (mc.Hub || []).forEach(function (h) {
      (h.Metadata || []).forEach(function (m) { hubMeta.push(m); });
    });
    hubMeta.concat(mc.Metadata || []).forEach(function (m) {
      if (m && m.Channel && m.Channel[0] && m.type !== 'channel') {
        var ch = m.Channel[0];
        meta.push({ title: ch.title || m.channelTitle, type: 'channel',
          ratingKey: ch.ratingKey || ch.gridKey || m.channelGridKey,
          thumb: ch.thumb || ch.icon, Genre: m.Genre,
          Media: m.Media });
      } else meta.push(m);
    });
    return plexRows(cfg, meta);
  }
  function dedupeRows(rows) {
    var seen = {}, out = [];
    rows.forEach(function (r) {
      if (seen[r.id]) return;
      seen[r.id] = 1; out.push(r);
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
    /* Embed parent = embedding hostname (required by Twitch);
       the hosted /embed wrapper rewrites parent to its own
       location.hostname at play time, so a future custom domain
       keeps working. autoplay+muted=false for TV playback. */
    var desc = cfg.live
      ? [cfg.liveTitle, cfg.liveGame,
         cfg.viewers ? cfg.viewers + ' watching' : '']
          .filter(Boolean).join(' · ')
      : 'Offline';
    return [row(cfg, { id: cfg.channel,
      name: cfg.name && cfg.name !== 'Twitch' ? cfg.name : cfg.channel,
      kind: 'live',
      group: cfg.live && cfg.liveGame ? cfg.liveGame : 'Live',
      logo: (cfg.live && cfg.thumbnail) || cfg.profileImage ||
        cfg.offlineImage || '',
      author: cfg.name && cfg.name !== 'Twitch' ? cfg.name : cfg.channel,
      views: cfg.viewers || 0,
      publishedAt: cfg.startedAt
        ? (Date.parse(cfg.startedAt) || 0) : 0,
      description: desc,
      embed: 'https://player.twitch.tv/?channel=' +
        encodeURIComponent(cfg.channel) +
        '&parent=kanalisto.onrender.com&autoplay=true&muted=false' })];
  }

  /* --- fetch adapters (fetch injected; TV talks to the user's
     own server/service directly, backend never involved) --- */
  function get(fetchImpl, url, opts) {
    /* TV browsers throw "Illegal invocation" SYNCHRONOUSLY from a
       detached/unsupported fetch (0.6.87 Plex report): that escaped
       every per-source catch in fetchPlexSections and killed the
       whole batch with the raw message. Sync throws are just
       unreachable sources — map them like async failures. */
    var pending;
    try { pending = fetchImpl(url, opts || {}); }
    catch (e) {
      /* Detached native fetch passed in by a caller: a sync
         "Illegal invocation" means no request ever started, so
         retrying once with the bound global fetch is safe and
         actually loads the source instead of failing it. */
      if (/illegal invocation/i.test(String(e && e.message || e)) &&
          fetchImpl === global.fetch) {
        try { pending = global.fetch(url, opts || {}); }
        catch (e2) { throw fail('source_unreachable'); }
      } else throw fail('source_unreachable');
    }
    return Promise.resolve(pending).then(function (r) {
      if (!r || !r.ok) throw fail('source_http_' + (r && r.status || 0));
      return r;
    }).catch(function (e) {
      if (e && e.code) throw e;
      throw fail('source_unreachable');
    });
  }
  function plexHeaders(cfg) {
    /* Full client identity (0.6.89): provider hubs 404'd with the
       minimal header set. Real Plex clients send device/language/
       provides alongside product+client-id (plexapi BASE_HEADERS);
       product stays honestly Kanalisto. */
    return { 'X-Plex-Token': cfg.token, 'Accept': 'application/json',
      'X-Plex-Product': 'Kanalisto',
      'X-Plex-Client-Identifier': cfg.clientId || 'kanalisto-tv',
      'X-Plex-Version': '1', 'X-Plex-Platform': 'TV',
      'X-Plex-Device': 'TV', 'X-Plex-Device-Name': 'Kanalisto TV',
      'X-Plex-Language': 'en', 'X-Plex-Provides': 'player' };
  }
  function plexJson(cfg, fetchImpl, path) {
    return get(fetchImpl, cfg.url + path,
      { headers: plexHeaders(cfg) })
      .then(function (r) { return r.json(); })
      .catch(function (e) {
        if (e && e.code) throw e;
        throw fail('source_unreachable'); });
  }
  function fetchPlexSections(cfg, fetchImpl, onError) {
    return plexJson(cfg, fetchImpl, '/library/sections')
    .then(function (data) {
      var dirs = (data && data.MediaContainer &&
        data.MediaContainer.Directory) || [];
      var chain = Promise.resolve([]);
      dirs.forEach(function (d) {
        if (d.type !== 'movie' && d.type !== 'show' &&
            d.type !== 'channel') return;
        chain = chain.then(function (acc) {
          return plexJson(cfg, fetchImpl, '/library/sections/' +
            d.key + '/all?X-Plex-Container-Start=0' +
            '&X-Plex-Container-Size=250')
          .then(function (j) {
            return acc.concat(plexHubRows(cfg, j));
          }).catch(function (e) {
            if (onError) onError(e); return acc; });
        });
      });
      return chain;
    }).catch(function (e) { if (onError) onError(e); return []; });
  }
  /* Expand free-VOD shows to episodes (a show row alone cannot
     play): children, then first season's children if needed. */
  function expandPlexShows(cfg, fetchImpl, rows) {
    var shows = rows.filter(function (r) {
      return r.kind === 'series' && !r.streamUrlTemplate;
    }).slice(0, 40);
    if (!shows.length)
      return Promise.resolve(rows.filter(function (r) {
        return r.streamUrlTemplate; }));
    var chain = Promise.resolve([]);
    shows.forEach(function (show) {
      var id = show.id.split('|').pop();
      chain = chain.then(function (acc) {
        return plexJson(cfg, fetchImpl,
          '/library/metadata/' + encodeURIComponent(id) + '/children')
        .then(function (j) {
          var eps = plexHubRows(cfg, j).filter(function (r) {
            return r.streamUrlTemplate; });
          if (eps.length) return acc.concat(eps.slice(0, 30));
          var seasons = (j && j.MediaContainer &&
            j.MediaContainer.Metadata) || [];
          if (!seasons[0] || !seasons[0].ratingKey) return acc;
          return plexJson(cfg, fetchImpl, '/library/metadata/' +
            encodeURIComponent(seasons[0].ratingKey) + '/children')
          .then(function (j2) {
            return acc.concat(plexHubRows(cfg, j2).filter(function (r) {
              return r.streamUrlTemplate; }).slice(0, 30));
          });
        }).catch(function () { return acc; });
      });
    });
    return chain.then(function (eps) {
      return rows.filter(function (r) {
        return r.streamUrlTemplate; }).concat(eps);
    });
  }
  /* Provider hub payloads may list hubs/directories WITHOUT inline
     Metadata (0.6.89: /hubs answered but parsed to zero rows, then
     /library/sections 404 on the provider host became the verdict).
     Follow each hub/section key once so content actually lands. */
  function plexFollowKeys(cfg, fetchImpl, data, noteError) {
    var mc = (data && data.MediaContainer) || {};
    var keys = [];
    (mc.Hub || []).forEach(function (h) {
      if (h && h.key && !(h.Metadata || []).length)
        keys.push(h.key);
    });
    (mc.Directory || []).forEach(function (d) {
      if (d && d.key && (d.type === 'movie' || d.type === 'show' ||
          d.type === 'channel'))
        keys.push('/library/sections/' + d.key +
          '/all?X-Plex-Container-Start=0&X-Plex-Container-Size=250');
    });
    var chain = Promise.resolve([]);
    keys.slice(0, 10).forEach(function (k) {
      var path = /^https?:\/\//i.test(k)
        ? k.replace(/^https?:\/\/[^/]+/i, '') : k;
      if (path.charAt(0) !== '/') path = '/' + path;
      chain = chain.then(function (acc) {
        return plexJson(cfg, fetchImpl, path).then(function (j) {
          return acc.concat(plexHubRows(cfg, j));
        }).catch(function (e) { noteError(e); return acc; });
      });
    });
    return chain;
  }
  function fetchPlex(cfg, fetchImpl) {
    var firstError = null, anyOk = false;
    var noteError = function (e) {
      if (!firstError && e && e.code) firstError = e; };
    if (!cfg.provider) {
      return fetchPlexSections(cfg, fetchImpl, noteError)
      .then(function (rows) {
        if (!rows.length) throw firstError || fail('source_empty');
        return dedupeRows(rows);
      });
    }
    /* Free Plex providers (no owned server needed). Real clients
       read promoted hubs scoped by contentDirectoryID with
       includeMeta (0.6.89); bare /hubs + /library/sections on the
       provider hosts 404/empty. No sections call here at all. */
    var paths = cfg.provider === 'epg'
      ? ['/hubs/promoted?contentDirectoryID=home&count=25' +
          '&includeMeta=1&includeExternalMetadata=1',
         '/hubs?count=50&includeMeta=1', '/grid']
      : ['/hubs/promoted?contentDirectoryID=movies&count=25' +
          '&includeMeta=1&includeExternalMetadata=1',
         '/hubs/promoted?contentDirectoryID=home&count=25' +
          '&includeMeta=1',
         '/hubs?count=25&includeMeta=1'];
    var chain = Promise.resolve([]);
    paths.forEach(function (p) {
      chain = chain.then(function (acc) {
        if (acc.length >= 200) return acc;
        return plexJson(cfg, fetchImpl, p).then(function (j) {
          anyOk = true;
          var rows = plexHubRows(cfg, j);
          if (rows.length) return acc.concat(rows);
          return plexFollowKeys(cfg, fetchImpl, j, noteError)
            .then(function (more) { return acc.concat(more); });
        }).catch(function (e) { noteError(e); return acc; });
      });
    });
    return chain.then(function (rows) {
      return expandPlexShows(cfg, fetchImpl, dedupeRows(rows));
    }).then(function (rows) {
      rows = dedupeRows(rows);
      /* Visible verdict: a provider that answered but gave no
         content is source_empty, never a masked sections 404. */
      if (!rows.length)
        throw anyOk ? fail('source_empty')
          : (firstError || fail('source_empty'));
      return rows;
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
    try { return fetchSourceInner(cfg, fetchImpl, onToken); }
    catch (e) {
      return Promise.reject(e && e.code ? e
        : fail('source_unreachable')); }
  }
  function fetchSourceInner(cfg, fetchImpl, onToken) {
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
    plexRows: plexRows, plexHubRows: plexHubRows,
    jellyfinRows: jellyfinRows,
    twitchRows: twitchRows };
  global.KanalistoSources = api;
  if (typeof module !== 'undefined' && module.exports)
    module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
