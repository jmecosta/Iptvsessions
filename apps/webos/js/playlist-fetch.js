/* Kanalisto TV-side playlist fetch (single responsibility).
   Used when the provider blocks browser CORS on the phone: the phone
   encrypts {playlistUrl, providerBase, username, password} to this TV,
   the TV downloads the M3U directly from the provider and parses it
   locally; the catalogue stays on this TV (encrypted at rest) and is
   never uploaded. The playlist URL, provider hostname and credentials
   never leave the TV except back to the provider itself.
   NOTE: whether fetch() from a packaged webOS/Tizen app bypasses provider
   CORS depends on the TV platform/version — unverified on real hardware.
   Failures are reported to the phone as a plain retry message. */
(function (global) {
  'use strict';
  var MAX_CHANNELS = 60000;

  function stripCredentials(rawUrl, knownUser, knownPass) {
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

  function toPathTemplate(rawUrl, knownUser, knownPass) {
    var url = stripCredentials(rawUrl, knownUser, knownPass);
    try {
      var u = new URL(url);
      return (u.pathname + u.search)
        .replace(/%7Busername%7D/gi, '{username}')
        .replace(/%7Bpassword%7D/gi, '{password}');
    } catch (e) {
      return url.charAt(0) === '/' ? url : '';
    }
  }

  /* Parse M3U text into local metadata + path templates. Logo URLs can
     reveal the provider/CDN host, so rows keep only logoPathTemplate
     (path, no host); full logo URLs are returned separately as
     localLogos and must stay on this TV (never uploaded). */
  function parseToMetadata(text, knownUser, knownPass) {
    var lines = String(text || '').split(/\r?\n/), out = [], pending = null, group = '', localLogos = {};
    parseToMetadata.lastLocalLogos = localLogos;
    for (var i = 0; i < lines.length && out.length < MAX_CHANNELS; i++) {
      var line = lines[i].trim();
      if (!line) continue;
      if (line.indexOf('#EXTINF') === 0) {
        var comma = line.lastIndexOf(',');
        var attr = function (n) {
          var m = line.match(new RegExp(n + '="([^"]*)"')); return m ? m[1] : '';
        };
        pending = {
          name: (comma >= 0 ? line.slice(comma + 1).trim() : '') || 'Unknown',
          group: attr('group-title') || group || 'Other',
          tvgId: attr('tvg-id'),
          logo: attr('tvg-logo')
        };
      } else if (line.indexOf('#EXTGRP:') === 0) {
        group = line.slice('#EXTGRP:'.length).trim();
        if (pending && (!pending.group || pending.group === 'Other')) pending.group = group;
      } else if (line.charAt(0) === '#') {
        continue;
      } else if (pending) {
        var tpl = toPathTemplate(line, knownUser, knownPass);
        if (tpl.charAt(0) === '/') {
          var logoTpl = pending.logo ? toPathTemplate(pending.logo, knownUser, knownPass) : '';
          if (pending.logo && /^https?:\/\//i.test(pending.logo)) {
            localLogos[pending.name.toLowerCase() + '|' + pending.group.toLowerCase()] =
              stripCredentials(pending.logo, knownUser, knownPass)
                .split('{username}').join(encodeURIComponent(knownUser || ''))
                .split('{password}').join(encodeURIComponent(knownPass || ''));
          }
          out.push({
            name: pending.name, group: pending.group, tvgId: pending.tvgId,
            streamUrlTemplate: tpl,
            logoPathTemplate: logoTpl.charAt(0) === '/' ? logoTpl : ''
          });
        }
        pending = null;
      }
    }
    return out;
  }

  function extractFromUrl(playlistUrl) {
    var out = { providerBase: '', username: '', password: '' };
    try {
      var u = new URL(playlistUrl);
      out.providerBase = u.origin;
      out.username = u.searchParams.get('username') || u.searchParams.get('user') || '';
      out.password = u.searchParams.get('password') || u.searchParams.get('pass') || '';
      if (u.username) out.username = out.username || decodeURIComponent(u.username);
      if (u.password) out.password = out.password || decodeURIComponent(u.password);
      var m = /\/(?:live|movie|series)\/([^/]+)\/([^/]+)\//i.exec(u.pathname);
      if (m && m[1] !== '{username}') {
        out.username = out.username || decodeURIComponent(m[1]);
        out.password = out.password || decodeURIComponent(m[2]);
      }
    } catch (e) { /* caller validates */ }
    return out;
  }

  /* Same providerHash the phone computes: sha256(":" + host). */
  function providerHashHex(host) {
    var subtle = global.crypto && global.crypto.subtle;
    if (!subtle || !host) return Promise.resolve('');
    var bytes = global.TextEncoder
      ? new global.TextEncoder().encode(':' + String(host).toLowerCase())
      : null;
    if (!bytes) return Promise.resolve('');
    return subtle.digest('SHA-256', bytes).then(function (digest) {
      return Array.prototype.map.call(new Uint8Array(digest), function (b) {
        return ('0' + b.toString(16)).slice(-2);
      }).join('');
    }).catch(function () { return ''; });
  }

  function fetchText(url, fetchImpl) {
    /* Native fetch must keep its receiver: calling a detached
       window.fetch throws "Illegal invocation" on TV browsers. */
    var doFetch = fetchImpl || (global.fetch && global.fetch.bind(global));
    if (!doFetch) return Promise.reject(new Error('This TV cannot fetch the playlist (no fetch).'));
    var attempt = function () {
      return Promise.resolve().then(function () {
        try {
          return doFetch(url, { credentials: 'omit', redirect: 'follow' });
        } catch (e) {
          /* Detached native fetch injected by a caller: sync
             "Illegal invocation" = no request started; retry
             once with the bound global fetch (0.6.88). */
          if (/illegal invocation/i.test(String(e && e.message || e)) &&
              doFetch === global.fetch)
            return global.fetch(url,
              { credentials: 'omit', redirect: 'follow' });
          throw e;
        }
      }).then(function (res) {
        if (!res.ok) throw new Error('Provider returned HTTP ' + res.status + ' for the playlist.');
        return res.text();
      });
    };
    var timeout = new Promise(function (_, reject) {
      var timer = global.setTimeout(function () {
        reject(new Error('Playlist download timed out on the TV.'));
      }, 90000);
      if (timer && timer.unref) timer.unref();
    });
    return Promise.race([attempt(), timeout]).catch(function (e) {
      if (/HTTP \d+|timed out/.test(e.message)) throw e;
      /* One retry: providers/TV networks are flaky; CORS blocks fail fast. */
      return attempt().catch(function () {
        throw new Error('TV could not download the playlist. ' +
          'Check the playlist link and TV connection, then tap Add playlist again.');
      });
    });
  }

  /* payload: decrypted relay {playlistUrl, providerBase, username, password}
     Resolves {channels, providerBase, username, password, providerHash}. */
  function fetchAndParse(payload, fetchImpl) {
    if (!payload || !payload.playlistUrl) {
      return Promise.reject(new Error('No playlist URL in the encrypted payload.'));
    }
    var fromUrl = extractFromUrl(payload.playlistUrl);
    var username = payload.username || fromUrl.username;
    var password = payload.password || fromUrl.password;
    var providerBase = payload.providerBase || fromUrl.providerBase;
    return fetchText(payload.playlistUrl, fetchImpl).then(function (text) {
      if (text.indexOf('#EXTINF') === -1) {
        throw new Error('Provider did not return an M3U playlist (check the URL on the phone).');
      }
      /* Credentials may only appear in stream URLs, not the playlist URL. */
      if (!username || !password) {
        var first = (text.match(/^https?:\/\/\S+/m) || [])[0] || '';
        var fromStream = extractFromUrl(first);
        username = username || fromStream.username;
        password = password || fromStream.password;
        providerBase = providerBase || fromStream.providerBase;
      }
      var channels = parseToMetadata(text, username, password);
      if (!channels.length) throw new Error('No channels found in the playlist the TV downloaded.');
      var host = '';
      try { host = new URL(providerBase).host; } catch (e) { /* hash stays empty */ }
      return providerHashHex(host).then(function (providerHash) {
        return {
          channels: channels, providerBase: providerBase,
          username: username, password: password, providerHash: providerHash,
          localLogos: parseToMetadata.lastLocalLogos || {}
        };
      });
    });
  }

  var api = {
    stripCredentials: stripCredentials,
    toPathTemplate: toPathTemplate,
    parseToMetadata: parseToMetadata,
    extractFromUrl: extractFromUrl,
    providerHashHex: providerHashHex,
    fetchAndParse: fetchAndParse
  };
  global.KanalistoPlaylistFetch = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
