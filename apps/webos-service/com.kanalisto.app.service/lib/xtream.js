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

var CAPS = { live: 30000, vod: 20000, series: 10000 };
var TIMEOUT_MS = 30000;
var MAX_BYTES = 64 * 1024 * 1024;

function fail(code, message) {
  var e = new Error(message);
  e.code = code;
  return e;
}

/* providerBase may include a path prefix (rare); player_api.php lives
   at the root of the Xtream panel in the standard layout. */
function apiUrl(providerBase, username, password, action) {
  var base = String(providerBase || '').replace(/\/+$/, '');
  return base + '/player_api.php?username=' + encodeURIComponent(username) +
    '&password=' + encodeURIComponent(password) +
    (action ? '&action=' + encodeURIComponent(action) : '');
}

function asArray(v) { return Array.isArray(v) ? v : []; }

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
function channel(name, group, tvgId, template, logo, creds, localLogos) {
  var logoTpl = logo ? playlist.toPathTemplate(logo, creds.username, creds.password) : '';
  if (logo && /^https?:\/\//i.test(logo)) {
    localLogos[String(name).toLowerCase() + '|' + String(group).toLowerCase()] =
      playlist.stripCredentials(logo, creds.username, creds.password)
        .split('{username}').join(encodeURIComponent(creds.username))
        .split('{password}').join(encodeURIComponent(creds.password));
  }
  return {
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
      s.stream_icon, creds, localLogos));
  });
  return out;
}

function vodChannels(streams, cats, creds, localLogos, cap) {
  var out = [];
  asArray(streams).forEach(function (s) {
    if (!s || s.stream_id === undefined || out.length >= cap) return;
    out.push(channel(s.name, cats[String(s.category_id)] || 'Movies', '',
      '/movie/{username}/{password}/' + encodeURIComponent(String(s.stream_id)) +
        '.' + cleanExt(s.container_extension, 'mp4'),
      s.stream_icon, creds, localLogos));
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
    if (!s || s.series_id === undefined || out.length >= cap) return;
    out.push(channel(s.name, cats[String(s.category_id)] || 'Series', '',
      '/series/{username}/{password}/' + encodeURIComponent(String(s.series_id)) + '.mp4',
      s.cover, creds, localLogos));
  });
  return out;
}

/* deps.fetchJson injected for tests; default uses native fetcher. */
function makeFetchJson(deps) {
  if (deps && deps.fetchJson) return deps.fetchJson;
  var fetchText = (deps && deps.fetchText) || fetcher.fetchText;
  return function (url) {
    return fetchText(url, {
      timeoutMs: TIMEOUT_MS, maxBytes: MAX_BYTES,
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
  var call = function (action) {
    return fetchJson(apiUrl(creds.providerBase, creds.username, creds.password, action));
  };
  var optional = function (promise) {
    return promise.catch(function () { return []; });
  };

  onStage('xtream_auth', 0);
  return call(null).then(function (auth) {
    var info = auth && auth.user_info;
    if (!info || (info.auth !== undefined && Number(info.auth) !== 1)) {
      throw fail('http_status_401',
        'Provider rejected the Xtream login (check username/password).');
    }
    onStage('xtream_live', 0);
    return Promise.all([
      optional(call('get_live_categories')),
      call('get_live_streams')
    ]);
  }).then(function (pair) {
    var live = liveChannels(pair[1], categoryMap(pair[0]), creds, localLogos, caps.live);
    counts.live = live.length;
    channels = channels.concat(live);
    onStage('xtream_vod', channels.length);
    return Promise.all([
      optional(call('get_vod_categories')),
      optional(call('get_vod_streams'))
    ]);
  }).then(function (pair) {
    var vod = vodChannels(pair[1], categoryMap(pair[0]), creds, localLogos, caps.vod);
    counts.vod = vod.length;
    channels = channels.concat(vod);
    onStage('xtream_series', channels.length);
    return Promise.all([
      optional(call('get_series_categories')),
      optional(call('get_series'))
    ]);
  }).then(function (pair) {
    var series = seriesChannels(pair[1], categoryMap(pair[0]), creds, localLogos, caps.series);
    counts.series = series.length;
    channels = channels.concat(series);
    if (!channels.length) {
      throw fail('bad_content', 'Xtream API returned no channels for this login.');
    }
    return { channels: channels, localLogos: localLogos, counts: counts };
  });
}

module.exports = {
  loadCatalogue: loadCatalogue,
  apiUrl: apiUrl,
  CAPS: CAPS
};
