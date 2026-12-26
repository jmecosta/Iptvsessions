/* Kanalisto TV-side Xtream Codes client (single responsibility).
   Browser-fetch port of the webOS JS service client
   (apps/webos-service/.../lib/xtream.js + lib/subtitles.js) for TVs
   without a native service (Tizen, webOS fallback): the TV talks to
   player_api.php directly, credentials stay on this TV, and output is
   metadata + {username}/{password} path templates only — same shapes,
   caps, stages and error codes as the service version, so callers can
   swap transports. Error messages never contain URL/host/credentials.
   NOTE: whether fetch() from a packaged webOS/Tizen app bypasses
   provider CORS depends on the TV platform/version — unverified on
   real hardware (same caveat as playlist-fetch.js). No https->http
   scheme flip like the native fetcher: a browser downgrade would
   leak credentials onto a plaintext connection. */
(function (global) {
  'use strict';

  var CAPS = { live: 30000, vod: 20000, series: 10000 };
  var TIMEOUT_MS = 60000; /* VOD/series JSON can be tens of MB */
  var MAX_BYTES = 64 * 1024 * 1024;

  function fail(code, message) {
    var e = new Error(message);
    e.code = code;
    return e;
  }

  /* Reuse playlist-fetch.js helpers when that script loaded first
     (stripCredentials/toPathTemplate are exported there); local
     fallbacks keep this module usable standalone. absolutizeLogo is
     not exported by playlist-fetch.js, so it lives here. */
  function stripCredentialsLocal(rawUrl, knownUser, knownPass) {
    var url = String(rawUrl || '').trim();
    [[knownUser, '{username}'], [knownPass, '{password}']].forEach(function (pair) {
      if (pair[0]) {
        url = url.split(pair[0]).join(pair[1]);
        try { url = url.split(encodeURIComponent(pair[0])).join(pair[1]); } catch (e) { /* keep */ }
      }
    });
    url = url.replace(/([?&](?:username|user)=)[^&#]*/gi, '$1{username}')
             .replace(/([?&](?:password|pass)=)[^&#]*/gi, '$1{password}');
    url = url.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/@:]+(?::[^/@]*)?@/i, '$1{username}:{password}@');
    url = url.replace(/\/(live|movie|series)\/[^/]+\/[^/]+\//i, '/$1/{username}/{password}/');
    return url;
  }
  function toPathTemplateLocal(rawUrl, knownUser, knownPass) {
    var url = stripCredentialsLocal(rawUrl, knownUser, knownPass);
    var m = /^[a-z][a-z0-9+.-]*:\/\/[^/]+(\/.*)$/i.exec(url);
    var path = m ? m[1] : (url.charAt(0) === '/' ? url : '');
    return path.replace(/%7Busername%7D/gi, '{username}')
               .replace(/%7Bpassword%7D/gi, '{password}');
  }
  function playlistHelpers() {
    var pf = global.KanalistoPlaylistFetch;
    return {
      stripCredentials: (pf && pf.stripCredentials) || stripCredentialsLocal,
      toPathTemplate: (pf && pf.toPathTemplate) || toPathTemplateLocal
    };
  }

  /* Logo URLs from panels are often protocol-relative (//cdn/...) or
     relative (images/... or /images/...). Absolutize against the
     provider base; the full URL stays TV-local in localLogos. */
  function absolutizeLogo(rawLogo, providerBase) {
    var logo = String(rawLogo || '').trim();
    if (!logo || /^data:/i.test(logo)) return '';
    if (/^https?:\/\//i.test(logo)) return logo;
    var base = String(providerBase || '').replace(/\/+$/, '');
    var scheme = (/^(https?):/i.exec(base) || [])[1] || 'http';
    if (logo.indexOf('//') === 0) return scheme + ':' + logo;
    if (!base) return '';
    return base + (logo.charAt(0) === '/' ? logo : '/' + logo);
  }

  /* --- External subtitle sidecars (port of service lib/subtitles.js):
     normalise panel shapes to {language,label,urlTemplate,external}
     with credentials templated out; playable URL rebuilt on TV only. */
  function langOf(raw) {
    var s = String(raw || '').toLowerCase().trim();
    if (/^(pt|por|portuguese|portugues|português|portugu|pt[-_ ]?br|brazilian)/.test(s)) return 'pt';
    if (/^(en|eng|english)/.test(s)) return 'en';
    if (/^(es|spa|spanish|espanol)/.test(s)) return 'es';
    if (/^(fr|fra|fre|french)/.test(s)) return 'fr';
    if (/^(de|deu|ger|german)/.test(s)) return 'de';
    if (/^(it|ita|italian)/.test(s)) return 'it';
    var m = /^([a-z]{2,3})(?:[-_]|$)/.exec(s);
    return m ? m[1].slice(0, 2) : '';
  }
  var LABELS = { pt: 'Portuguese', en: 'English', es: 'Spanish',
    fr: 'French', de: 'German', it: 'Italian' };
  function labelOf(language, raw) {
    return LABELS[language] || String(raw || '').trim() ||
      (language ? language.toUpperCase() : 'Subtitles');
  }
  function templateOf(url, creds) {
    var raw = String(url || '').trim();
    if (!raw) return '';
    var abs = absolutizeLogo(raw, creds && creds.providerBase);
    if (!abs) return '';
    var helpers = playlistHelpers();
    var path = helpers.toPathTemplate(abs,
      creds && creds.username, creds && creds.password);
    /* Same-provider sidecars become path templates (host rebuilt on
       TV); a foreign CDN keeps its absolute URL, credentials still
       templated out. */
    var base = String((creds && creds.providerBase) || '')
      .replace(/\/+$/, '');
    if (base && abs.indexOf(base) === 0 && path) return path;
    return helpers.stripCredentials(abs,
      creds && creds.username, creds && creds.password)
      .replace(/%7Busername%7D/gi, '{username}')
      .replace(/%7Bpassword%7D/gi, '{password}');
  }
  /* Accepts: [{language|lang|label|name, url|file|path|src}],
     {pt: url, en: url}, ["https://.../pt.srt"], or a JSON string. */
  function parseExternal(raw, creds) {
    if (typeof raw === 'string') {
      try { raw = JSON.parse(raw); } catch (e) { raw = [raw]; }
    }
    var rows = [];
    if (Array.isArray(raw)) rows = raw;
    else if (raw && typeof raw === 'object')
      rows = Object.keys(raw).map(function (k) {
        var v = raw[k];
        return typeof v === 'string' ? { language: k, url: v }
          : Object.assign({ language: k }, v);
      });
    var seen = {}, out = [];
    rows.forEach(function (r) {
      if (!r) return;
      var url = typeof r === 'string' ? r
        : (r.url || r.file || r.path || r.src || r.link || '');
      var tpl = templateOf(url, creds);
      if (!tpl || seen[tpl]) return;
      var hint = typeof r === 'string' ? '' :
        (r.language || r.lang || r.label || r.name || r.title || '');
      if (!hint) {
        var m = /[-_./](pt|por|en|eng|es|spa|fr|de|it)[-_.]/i
          .exec(String(url));
        hint = m ? m[1] : '';
      }
      var language = langOf(hint);
      seen[tpl] = 1;
      out.push({ language: language,
        label: labelOf(language, typeof r === 'string' ? '' : r.label),
        urlTemplate: tpl, external: true });
    });
    return out;
  }
  /* get_vod_info shapes: {info:{subtitles:[...]}}, {movie_data:{...}},
     {subtitles:[...]} depending on panel version. */
  function fromVodInfo(data, creds) {
    if (!data || typeof data !== 'object') return [];
    var spots = [data.subtitles,
      data.info && data.info.subtitles,
      data.movie_data && data.movie_data.subtitles,
      data.info && data.info.subtitle,
      data.subtitle];
    var seen = {}, merged = [];
    spots.forEach(function (spot) {
      parseExternal(spot, creds).forEach(function (t) {
        if (!seen[t.urlTemplate]) {
          seen[t.urlTemplate] = 1; merged.push(t);
        }
      });
    });
    return merged;
  }
  function srtToVtt(text) {
    var s = String(text || '').replace(/^\ufeff/, '')
      .replace(/\r\n?/g, '\n');
    if (/^WEBVTT/.test(s)) return s;
    var cues = s.split(/\n{2,}/).map(function (block) {
      var lines = block.split('\n').filter(function (l) { return l.trim(); });
      if (lines.length && /^\d+$/.test(lines[0].trim())) lines.shift();
      if (!lines.length || lines[0].indexOf('-->') < 0) return '';
      lines[0] = lines[0].replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2')
        .replace(/\s+X1:\S+.*$/, '');
      return lines.join('\n');
    }).filter(Boolean);
    return 'WEBVTT\n\n' + cues.join('\n\n') + '\n';
  }
  /* ASS/SSA sidecars: [Events] Dialogue lines -> WebVTT cues.
     Times are H:MM:SS.cc; override tags {\...} are dropped,
     \N is a line break, \h a hard space. */
  function assTime(raw) {
    var m = /(\d+):(\d{2}):(\d{2})[.,](\d{1,3})/.exec(String(raw || ''));
    if (!m) return '';
    var ms = (m[4] + '000').slice(0, 3);
    return ('0' + m[1]).slice(-2) + ':' + m[2] + ':' + m[3] + '.' + ms;
  }
  function assToVtt(text) {
    var lines = String(text || '').replace(/^\ufeff/, '')
      .replace(/\r\n?/g, '\n').split('\n');
    var fields = null, cues = [];
    lines.forEach(function (line) {
      var fmt = /^\s*Format\s*:\s*(.+)$/i.exec(line);
      if (fmt && !fields) {
        fields = fmt[1].split(',').map(function (f) {
          return f.trim().toLowerCase();
        });
        return;
      }
      var dlg = /^\s*Dialogue\s*:\s*(.*)$/i.exec(line);
      if (!dlg) return;
      var cols = fields ||
        ['layer', 'start', 'end', 'style', 'name',
         'marginl', 'marginr', 'marginv', 'effect', 'text'];
      /* Text is the last field and may itself contain commas. */
      var parts = dlg[1].split(',');
      var row = {};
      cols.forEach(function (name, i) {
        row[name] = i === cols.length - 1
          ? parts.slice(i).join(',') : (parts[i] || '');
      });
      var start = assTime(row.start), end = assTime(row.end);
      var body = String(row.text || '')
        .replace(/\{[^}]*\}/g, '')
        .replace(/\\N/g, '\n').replace(/\\n/g, '\n')
        .replace(/\\h/g, ' ').trim();
      if (start && end && body)
        cues.push(start + ' --> ' + end + '\n' + body);
    });
    return 'WEBVTT\n\n' + cues.join('\n\n') + '\n';
  }
  function toVtt(text) {
    var s = String(text || '');
    if (/^\ufeff?\s*WEBVTT/.test(s)) return srtToVtt(s);
    if (/\[Events\]|^\s*Dialogue\s*:/im.test(s)) return assToVtt(s);
    return srtToVtt(s);
  }

  /* --- Browser fetch transport: injectable fetchImpl (tests),
     credentials omitted, timeout via Promise.race (old TV fetch may
     lack AbortController). Failures map to the service's safe codes;
     the underlying error message is never propagated (it can carry
     the URL/credentials). */
  function fetchText(url, options) {
    options = options || {};
    var doFetch = options.fetchImpl || (global.fetch && global.fetch.bind(global));
    if (!doFetch)
      return Promise.reject(fail('network',
        'This TV cannot fetch from the provider (no fetch).'));
    var timeoutMs = options.timeoutMs || TIMEOUT_MS;
    var maxBytes = options.maxBytes || MAX_BYTES;
    var attempt = Promise.resolve().then(function () {
      var init = {
        credentials: 'omit',
        redirect: 'follow',
        headers: { Accept: options.accept || '*/*' }
      };
      try { return doFetch(url, init); }
      catch (e) {
        /* Detached native fetch injected by a caller: sync
           "Illegal invocation" = no request started; retry
           once with the bound global fetch (0.6.88). */
        if (/illegal invocation/i.test(String(e && e.message || e)) &&
            doFetch === global.fetch)
          return global.fetch(url, init);
        throw e;
      }
    }).then(function (res) {
      var status = res && res.status;
      if (!res || res.ok === false ||
          (status && (status < 200 || status >= 300)))
        throw fail('http_status_' + (status || 0),
          'Provider returned HTTP ' + (status || 0) + '.');
      if (typeof res.text === 'function') return res.text();
      if (typeof res.json === 'function')
        return res.json().then(function (j) { return JSON.stringify(j); });
      throw fail('bad_content', 'Provider returned an unreadable response.');
    }).then(function (text) {
      text = String(text == null ? '' : text);
      /* Char length approximates bytes; the cap only guards memory. */
      if (text.length > maxBytes)
        throw fail('too_large', 'Provider response is too large.');
      return text;
    });
    var timer = null;
    var timeout = new Promise(function (_, reject) {
      timer = global.setTimeout(function () {
        reject(fail('timeout', 'Provider request timed out on the TV.'));
      }, timeoutMs);
      if (timer && timer.unref) timer.unref();
    });
    return Promise.race([attempt, timeout]).then(function (text) {
      if (timer) global.clearTimeout(timer);
      return text;
    }, function (err) {
      if (timer) global.clearTimeout(timer);
      if (err && err.code) throw err;
      throw fail('network',
        'TV could not reach the provider (network or CORS block).');
    });
  }

  /* options.fetchJson injected for tests (service parity); default
     uses browser fetch via fetchImpl. options.timeoutMs overrides
     every per-call timeout (tests); defaults match the service. */
  function makeFetchJson(options) {
    options = options || {};
    if (options.fetchJson) return options.fetchJson;
    return function (url, opts) {
      opts = opts || {};
      return fetchText(url, {
        fetchImpl: options.fetchImpl,
        timeoutMs: options.timeoutMs || opts.timeoutMs || TIMEOUT_MS,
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
    var helpers = playlistHelpers();
    var logoAbs = absolutizeLogo(logo, creds.providerBase);
    var logoTpl = logoAbs ? helpers.toPathTemplate(logoAbs, creds.username, creds.password) : '';
    if (logoAbs) {
      localLogos[String(name).trim().toLowerCase() + '|' + String(group).trim().toLowerCase()] =
        helpers.stripCredentials(logoAbs, creds.username, creds.password)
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

  function hasCreds(creds) {
    return !!(creds && creds.providerBase && creds.username && creds.password);
  }

  /* loadCatalogue({providerBase, username, password},
       {onStage, fetchImpl, caps})
     -> {channels, localLogos, counts:{live,vod,series}, errors}
     Stages: xtream_auth -> xtream_live -> xtream_vod -> xtream_series.
     VOD/series failures are non-fatal if live succeeded (some panels
     disable them); auth/live failure throws with a safe code. */
  function loadCatalogue(creds, options) {
    options = options || {};
    var onStage = options.onStage || function () {};
    var fetchJson = makeFetchJson(options);
    var caps = {
      live: (options.caps && options.caps.live) || CAPS.live,
      vod: (options.caps && options.caps.vod) || CAPS.vod,
      series: (options.caps && options.caps.series) || CAPS.series
    };
    if (!hasCreds(creds)) {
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
          subtitles: parseExternal(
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
    if (!hasCreds(creds)) {
      return Promise.reject(fail('invalid_url', 'No Xtream login stored on this TV.'));
    }
    var url = apiUrl(creds.providerBase, creds.username, creds.password,
      'get_series_info', { series_id: String(seriesId) });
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
    if (!hasCreds(creds)) {
      return Promise.reject(fail('invalid_url', 'No Xtream login stored on this TV.'));
    }
    var url = apiUrl(creds.providerBase, creds.username, creds.password,
      'get_vod_info', { vod_id: String(vodId) });
    return fetchJson(url, { timeoutMs: 15000, maxBytes: 4 * 1024 * 1024 })
      .then(function (data) {
        return { vodId: String(vodId),
          subtitles: fromVodInfo(data, creds) };
      });
  }

  /* Fetch one external subtitle sidecar and return WebVTT text.
     urlTemplate is a path template (host rebuilt from creds) or an
     absolute foreign-CDN template; {username}/{password} are filled
     in on this TV only — the playable URL never leaves it except
     back to the provider/CDN itself. SRT and ASS are converted
     because <track>/cue parsing cannot render them. */
  function fetchSubtitleText(urlTemplate, creds, options) {
    options = options || {};
    var tpl = String(urlTemplate || '');
    if (!tpl || tpl.length > 2048) {
      return Promise.reject(fail('invalid_url', 'No subtitle file selected.'));
    }
    var url = tpl;
    if (tpl.charAt(0) === '/') {
      var base = String((creds && creds.providerBase) || '')
        .replace(/\/+$/, '');
      if (!base)
        return Promise.reject(fail('invalid_url', 'No Xtream login stored on this TV.'));
      url = base + tpl;
    }
    url = url.split('{username}').join(encodeURIComponent((creds && creds.username) || ''))
      .split('{password}').join(encodeURIComponent((creds && creds.password) || ''));
    return fetchText(url, {
      fetchImpl: options.fetchImpl,
      timeoutMs: options.timeoutMs || 15000,
      maxBytes: 2 * 1024 * 1024,
      accept: 'text/vtt, application/x-subrip, text/plain, */*'
    }).then(function (text) {
      return { vtt: toVtt(text) };
    });
  }

  var api = {
    loadCatalogue: loadCatalogue,
    getSeriesInfo: getSeriesInfo,
    getVodSubtitles: getVodSubtitles,
    fetchSubtitleText: fetchSubtitleText,
    parseEpisodes: parseEpisodes,
    parseExternal: parseExternal,
    fromVodInfo: fromVodInfo,
    srtToVtt: srtToVtt,
    assToVtt: assToVtt,
    toVtt: toVtt,
    apiUrl: apiUrl,
    CAPS: CAPS
  };
  global.KanalistoXtream = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
