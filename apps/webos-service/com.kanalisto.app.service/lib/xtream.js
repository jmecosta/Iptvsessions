'use strict';
/* Xtream Codes API client on the TV (single responsibility).
   Many providers block/slow get.php M3U downloads but answer
   player_api.php (what SmartOne/IBO use). Runs in the Node JS service:
   native http/https, no CORS. Credentials stay on the TV; output is
   metadata + {username}/{password} path templates only, same shape as
   playlist.parseToMetadata. Error messages never contain URL/host/
   credentials; errors carry safe codes (dns/tls/timeout/http_status_N). */
var fetcher = require('./fetcher');
var playlist = require('./playlist');
var subtitles = require('./subtitles');

var CAPS = { live: 30000, vod: 20000, series: 10000 };
var TIMEOUT_MS = 60000; /* VOD/series JSON can be tens of MB */
var MAX_BYTES = 64 * 1024 * 1024;

function fail(code, message) {
  var e = new Error(message);
  e.code = code;
  return e;
}

/* providerBase may include a path prefix (rare); player_api.php lives
   at the root of the Xtream panel in the standard layout. */
function apiUrl(providerBase, username, password, action, extra) {
  var base = String(providerBase || '').replace(/\/+$/, '');
  var url = base + '/player_api.php?username=' + encodeURIComponent(username) +
    '&password=' + encodeURIComponent(password) +
    (action ? '&action=' + encodeURIComponent(action) : '');
  if (extra) Object.keys(extra).forEach(function (k) {
    url += '&' + encodeURIComponent(k) + '=' + encodeURIComponent(extra[k]);
  });
  return url;
}

/* Some panels return objects keyed by id instead of arrays. */
function asArray(v) {
  if (Array.isArray(v)) return v;
  if (v && typeof v === 'object') {
    return Object.keys(v).map(function (k) { return v[k]; })
      .filter(function (x) { return x && typeof x === 'object'; });
  }
  return [];
}

function categoryMap(list) {
  var map = {};
  asArray(list).forEach(function (c) {
    if (c && c.category_id !== undefined && c.category_name) {
      map[String(c.category_id)] = String(c.category_name);
    }
  });
  return map;
}

function cleanExt(ext, fallback) {
  ext = String(ext || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  return ext && ext.length <= 5 ? ext : fallback;
}

/* Build one metadata channel; logo full URL stays TV-local. */
function channel(name, group, tvgId, template, logo, creds, localLogos, kind, refId) {
  var logoAbs = playlist.absolutizeLogo(logo, creds.providerBase);
  var logoTpl = logoAbs ? playlist.toPathTemplate(logoAbs, creds.username, creds.password) : '';
  if (logoAbs) {
    localLogos[String(name).trim().toLowerCase() + '|' + String(group).trim().toLowerCase()] =
      playlist.stripCredentials(logoAbs, creds.username, creds.password)
        .split('{username}').join(encodeURIComponent(creds.username))
        .split('{password}').join(encodeURIComponent(creds.password));
  }
  return {
    kind: kind || 'live',
    refId: refId === undefined ? '' : String(refId),
    name: String(name || 'Unknown'),
    group: String(group || 'Other'),
    tvgId: String(tvgId || ''),
    streamUrlTemplate: template,
    logoPathTemplate: logoTpl.charAt(0) === '/' ? logoTpl : ''
  };
}

function liveChannels(streams, cats, creds, localLogos, cap) {
  var out = [];
  asArray(streams).forEach(function (s) {
    if (!s || s.stream_id === undefined || out.length >= cap) return;
    out.push(channel(s.name, cats[String(s.category_id)] || 'Live',
      s.epg_channel_id,
      '/live/{username}/{password}/' + encodeURIComponent(String(s.stream_id)) + '.m3u8',
      s.stream_icon, creds, localLogos, 'live', s.stream_id));
  });
  return out;
}

function vodChannels(streams, cats, creds, localLogos, cap) {
  var out = [];
  asArray(streams).forEach(function (s) {
    var id = s.stream_id !== undefined ? s.stream_id : s.id;
    if (!s || id === undefined || out.length >= cap) return;
    out.push(channel(s.name, cats[String(s.category_id)] || 'Movies', '',
      '/movie/{username}/{password}/' + encodeURIComponent(String(id)) +
        '.' + cleanExt(s.container_extension, 'mp4'),
      s.stream_icon || s.cover || s.cover_big || s.movie_image ||
      (Array.isArray(s.backdrop_path) ? s.backdrop_path[0] : s.backdrop_path),
      creds, localLogos, 'movie', id));
  });
  return out;
}

/* Series list has no episode stream_ids (those need one
   get_series_info call per series — thousands of requests). Entries
   carry the series template; playback of an episode is resolved by
   the TV app later. Capped like the rest. */
function seriesChannels(list, cats, creds, localLogos, cap) {
  var out = [];
  asArray(list).forEach(function (s) {
    var id = s.series_id !== undefined ? s.series_id : s.id;
    if (!s || id === undefined || out.length >= cap) return;
    out.push(channel(s.name, cats[String(s.category_id)] || 'Series', '',
      '/series/{username}/{password}/' + encodeURIComponent(String(id)) + '.mp4',
      s.cover || s.cover_big || s.stream_icon ||
      (Array.isArray(s.backdrop_path) ? s.backdrop_path[0] : s.backdrop_path),
      creds, localLogos, 'series', id));
  });
  return out;
}

/* deps.fetchJson injected for tests; default uses native fetcher. */
function makeFetchJson(deps) {
  if (deps && deps.fetchJson) return deps.fetchJson;
  var fetchText = (deps && deps.fetchText) || fetcher.fetchText;
  return function (url, opts) {
    opts = opts || {};
    return fetchText(url, {
      timeoutMs: opts.timeoutMs || TIMEOUT_MS,
      maxBytes: opts.maxBytes || MAX_BYTES,
      accept: 'application/json, text/plain, */*'
    }).then(function (text) {
      try { return JSON.parse(text); }
      catch (e) {
        throw fail('bad_content', 'Provider API did not return JSON (not Xtream?).');
      }
    });
  };
}

/* loadCatalogue({providerBase, username, password}, {onStage, fetchJson})
   -> {channels, localLogos, counts:{live,vod,series}}
   Stages: xtream_auth -> xtream_live -> xtream_vod -> xtream_series.
   VOD/series failures are non-fatal if live succeeded (some panels
   disable them); auth/live failure throws with a safe code. */
function loadCatalogue(creds, options) {
  options = options || {};
  var onStage = options.onStage || function () {};
  var fetchJson = makeFetchJson(options);
  var caps = options.caps || CAPS;
  if (!creds || !creds.providerBase || !creds.username || !creds.password) {
    return Promise.reject(fail('invalid_url',
      'No Xtream username/password found in the playlist link.'));
  }
  var localLogos = {};
  var counts = { live: 0, vod: 0, series: 0 };
  var channels = [];
  var call = function (action, extra, opts) {
    return fetchJson(apiUrl(creds.providerBase, creds.username,
      creds.password, action, extra), opts);
  };
  var errors = {};
  var BIG = { timeoutMs: 120000, maxBytes: 128 * 1024 * 1024 };
  var optional = function (action, key, opts) {
    return call(action, null, opts).catch(function () {
      return call(action, null, opts); /* one retry: payloads are huge */
    }).catch(function (err) {
      errors[key] = (err && err.code) || 'network';
      return null;
    });
  };
  /* Whole-list VOD/series JSON can exceed caps / time out on big panels
     (movies 0 while series loaded). Fall back to per-category fetches
     sequentially — smaller payloads, provider connection limit safe. */
  var byCategory = function (action, key, categories, cap, build, cats) {
    var ids = asArray(categories).map(function (c) { return c.category_id; })
      .filter(function (id) { return id !== undefined; });
    var out = [], failures = 0;
    var next = function (i) {
      if (i >= ids.length || out.length >= cap) {
        if (failures && !out.length) errors[key] = errors[key] || 'network';
        else if (failures) errors[key] = 'partial';
        else delete errors[key];
        return Promise.resolve(out);
      }
      return call(action, { category_id: ids[i] }, BIG).then(function (rows) {
        out = out.concat(build(rows, cats, creds, localLogos, cap - out.length));
      }).catch(function (err) {
        failures++;
        errors[key] = (err && err.code) || 'network';
      }).then(function () { return next(i + 1); });
    };
    return next(0);
  };
  var loadKind = function (catAction, listAction, key, cap, build) {
    return optional(catAction, key + 'Categories').then(function (categories) {
      var cats = categoryMap(categories || []);
      return optional(listAction, key, BIG).then(function (rows) {
        if (rows !== null) {
          var built = build(rows, cats, creds, localLogos, cap);
          if (!built.length) errors[key] = 'empty';
          return built;
        }
        return byCategory(listAction, key, categories, cap, build, cats);
      });
    });
  };

  onStage('xtream_auth', 0);
  return call(null).then(function (auth) {
    var info = auth && auth.user_info;
    if (!info || (info.auth !== undefined && Number(info.auth) !== 1)) {
      throw fail('http_status_401',
        'Provider rejected the Xtream login (check username/password).');
    }
    onStage('xtream_live', 0);
    return optional('get_live_categories', 'liveCategories').then(function (cats) {
      return call('get_live_streams', null, BIG).then(function (rows) {
        return [cats, rows];
      });
    });
  }).then(function (pair) {
    var live = liveChannels(pair[1], categoryMap(pair[0] || []), creds, localLogos, caps.live);
    counts.live = live.length;
    channels = channels.concat(live);
    onStage('xtream_vod', channels.length);
    return loadKind('get_vod_categories', 'get_vod_streams', 'vod',
      caps.vod, vodChannels);
  }).then(function (vod) {
    counts.vod = vod.length;
    channels = channels.concat(vod);
    onStage('xtream_series', channels.length);
    return loadKind('get_series_categories', 'get_series', 'series',
      caps.series, seriesChannels);
  }).then(function (series) {
    counts.series = series.length;
    channels = channels.concat(series);
    if (!channels.length) {
      throw fail('bad_content', 'Xtream API returned no channels for this login.');
    }
    return { channels: channels, localLogos: localLogos, counts: counts, errors: errors };
  });
}

/* get_series_info: episodes for one series. Returns episode metadata +
   /series/{username}/{password}/<episode_id>.<ext> templates only;
   credentials stay on the TV. Seasons may be object or array shaped. */
function parseEpisodes(data, creds) {
  var episodes = [];
  var raw = data && data.episodes;
  var seasons = Array.isArray(raw) ? raw.map(function (eps, i) {
    return { season: i + 1, episodes: asArray(eps) };
  }) : Object.keys(raw || {}).map(function (k) {
    return { season: Number(k) || 1, episodes: asArray(raw[k]) };
  });
  seasons.sort(function (a, b) { return a.season - b.season; });
  seasons.forEach(function (s) {
    s.episodes.forEach(function (ep, i) {
      var id = ep && (ep.id !== undefined ? ep.id : ep.stream_id);
      if (id === undefined || id === null) return;
      var num = Number(ep.episode_num) || i + 1;
      episodes.push({
        season: Number(ep.season) || s.season,
        episode: num,
        title: String(ep.title || ('Episode ' + num)),
        streamUrlTemplate: '/series/{username}/{password}/' +
          encodeURIComponent(String(id)) + '.' +
          cleanExt(ep.container_extension ||
            (ep.info && ep.info.container_extension), 'mp4'),
        /* External sidecar subtitles when the panel lists them;
           templates only, credentials stay on this TV. */
        subtitles: subtitles.parseExternal(
          ep.subtitles || ep.subtitle ||
          (ep.info && (ep.info.subtitles || ep.info.subtitle)), creds)
      });
    });
  });
  episodes.sort(function (a, b) {
    return a.season - b.season || a.episode - b.episode;
  });
  return episodes;
}

function getSeriesInfo(creds, seriesId, options) {
  options = options || {};
  var fetchJson = makeFetchJson(options);
  if (!creds || !creds.providerBase || !creds.username || !creds.password) {
    return Promise.reject(fail('invalid_url', 'No Xtream login stored on this TV.'));
  }
  var url = apiUrl(creds.providerBase, creds.username, creds.password,
    'get_series_info') + '&series_id=' + encodeURIComponent(String(seriesId));
  return fetchJson(url).then(function (data) {
    var episodes = parseEpisodes(data, creds);
    if (!episodes.length) {
      throw fail('bad_content', 'Provider returned no episodes for this series.');
    }
    return { seriesId: String(seriesId), episodes: episodes };
  });
}

/* get_vod_info: external subtitle sidecars for one movie. Panels
   without them return an empty list, never an error to the UI. */
function getVodSubtitles(creds, vodId, options) {
  options = options || {};
  var fetchJson = makeFetchJson(options);
  if (!creds || !creds.providerBase || !creds.username || !creds.password) {
    return Promise.reject(fail('invalid_url', 'No Xtream login stored on this TV.'));
  }
  var url = apiUrl(creds.providerBase, creds.username, creds.password,
    'get_vod_info') + '&vod_id=' + encodeURIComponent(String(vodId));
  return fetchJson(url, { timeoutMs: 15000, maxBytes: 4 * 1024 * 1024 })
    .then(function (data) {
      return { vodId: String(vodId),
        subtitles: subtitles.fromVodInfo(data, creds) };
    });
}

module.exports = {
  loadCatalogue: loadCatalogue,
  getSeriesInfo: getSeriesInfo,
  getVodSubtitles: getVodSubtitles,
  parseEpisodes: parseEpisodes,
  apiUrl: apiUrl,
  CAPS: CAPS
};
