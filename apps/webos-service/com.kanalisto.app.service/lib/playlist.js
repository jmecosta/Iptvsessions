'use strict';
/* Playlist parsing/indexing on the TV (single responsibility).
   Pure functions, Node >= 8 compatible (webOS TV Node is old).
   Output metadata NEVER contains credentials or provider hostname:
   stream/logo URLs become path templates with {username}/{password}. */
var crypto = require('crypto');
var Country = require('./country');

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
  var m = /^[a-z][a-z0-9+.-]*:\/\/[^/]+(\/.*)$/i.exec(url);
  var path = m ? m[1] : (url.charAt(0) === '/' ? url : '');
  return path.replace(/%7Busername%7D/gi, '{username}')
             .replace(/%7Bpassword%7D/gi, '{password}');
}

/* Logo URLs from panels are often protocol-relative (//cdn/...) or
   relative (images/... or /images/...); dropped before, so every card
   fell back to initials. Absolutize against the provider base; the
   full URL stays TV-local in localLogos. */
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

function extractFromUrl(rawUrl) {
  var out = { providerBase: '', username: '', password: '' };
  var m = /^([a-z][a-z0-9+.-]*):\/\/([^/?#]+)([^?#]*)(\?[^#]*)?/i.exec(String(rawUrl || ''));
  if (!m) return out;
  var authority = m[2], path = m[3] || '', query = m[4] || '';
  var at = authority.lastIndexOf('@');
  if (at >= 0) {
    var userinfo = authority.slice(0, at);
    authority = authority.slice(at + 1);
    var colon = userinfo.indexOf(':');
    try {
      out.username = decodeURIComponent(colon >= 0 ? userinfo.slice(0, colon) : userinfo);
      out.password = colon >= 0 ? decodeURIComponent(userinfo.slice(colon + 1)) : '';
    } catch (e) { /* keep empty */ }
  }
  out.providerBase = m[1].toLowerCase() + '://' + authority;
  query.replace(/^\?/, '').split('&').forEach(function (pair) {
    var eq = pair.indexOf('=');
    if (eq < 0) return;
    var key = pair.slice(0, eq).toLowerCase(), value = pair.slice(eq + 1);
    try { value = decodeURIComponent(value.replace(/\+/g, ' ')); } catch (e) { /* raw */ }
    if ((key === 'username' || key === 'user') && !out.username) out.username = value;
    if ((key === 'password' || key === 'pass') && !out.password) out.password = value;
  });
  var pathMatch = /\/(?:live|movie|series)\/([^/]+)\/([^/]+)\//i.exec(path);
  if (pathMatch && pathMatch[1] !== '{username}') {
    try {
      out.username = out.username || decodeURIComponent(pathMatch[1]);
      out.password = out.password || decodeURIComponent(pathMatch[2]);
    } catch (e) { /* keep */ }
  }
  return out;
}

/* Same providerHash the phone/backend compute: sha256(":" + host). */
function providerHashHex(providerBase) {
  var m = /^[a-z][a-z0-9+.-]*:\/\/([^/?#]+)/i.exec(String(providerBase || ''));
  if (!m) return '';
  var host = m[1].slice(m[1].lastIndexOf('@') + 1).toLowerCase();
  return crypto.createHash('sha256').update(':' + host).digest('hex');
}

/* Parse M3U text into backend-safe metadata + TV-local logos.
   Full logo URLs stay on the TV (localLogos); only logoPathTemplate
   (path, no host) is ever synced to the backend. */
function parseToMetadata(text, knownUser, knownPass, providerBase) {
  var lines = String(text || '').split(/\r?\n/);
  var out = [], pending = null, group = '', localLogos = {};
  for (var i = 0; i < lines.length && out.length < MAX_CHANNELS; i++) {
    var line = lines[i].trim();
    if (!line) continue;
    if (line.indexOf('#EXTINF') === 0) {
      var comma = line.lastIndexOf(',');
      var attr = function (n) {
        var mm = line.match(new RegExp(n + '="([^"]*)"'));
        return mm ? mm[1] : '';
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
        var logoAbs = absolutizeLogo(pending.logo, providerBase);
        var logoTpl = logoAbs ? toPathTemplate(logoAbs, knownUser, knownPass) : '';
        if (logoAbs) {
          localLogos[pending.name.trim().toLowerCase() + '|' + pending.group.trim().toLowerCase()] =
            stripCredentials(logoAbs, knownUser, knownPass)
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
  return { channels: out, localLogos: localLogos };
}

function fold(s) {
  s = String(s || '').toLowerCase();
  if (s.normalize) s = s.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  return s;
}

/* Inverted token index over channel names/groups for fast local search
   on weak TV CPUs: token -> [channel indexes]. */
function buildIndex(channels) {
  channels.forEach(function (c) { Country.annotate(c); });
  var tokens = {};
  channels.forEach(function (c, i) {
    var seen = {};
    (fold(c.name) + ' ' + fold(c.group)).split(/[^a-z0-9]+/).forEach(function (t) {
      if (!t || seen[t]) return;
      seen[t] = 1;
      (tokens[t] = tokens[t] || []).push(i);
    });
  });
  return { channels: channels, tokens: tokens };
}

function scoreChannel(c, q) {
  var n = fold(c.name), g = fold(c.group);
  if (!q) return 1;
  if (n === q) return 100;
  if (n.indexOf(q) === 0) return 80;
  var toks = n.split(/[^a-z0-9]+/);
  for (var i = 0; i < toks.length; i++) if (toks[i].indexOf(q) === 0) return 60;
  if (n.indexOf(q) > -1) return 40;
  if (g.indexOf(q) > -1) return 20;
  return 0;
}

function searchIndex(index, query, group, limit) {
  var q = fold(String(query || '').trim());
  limit = Math.max(1, Math.min(limit || 60, 500));
  var candidates = null;
  if (q) {
    var firstToken = q.split(/[^a-z0-9]+/)[0];
    if (firstToken) {
      candidates = {};
      Object.keys(index.tokens).forEach(function (t) {
        if (t.indexOf(firstToken) === 0) {
          index.tokens[t].forEach(function (i) { candidates[i] = 1; });
        }
      });
      /* Substring matches the token index cannot see: fall back to a
         full scan only when the index found nothing. */
      if (!Object.keys(candidates).length) candidates = null;
    }
  }
  var out = [];
  index.channels.forEach(function (c, i) {
    if (candidates && !candidates[i]) return;
    if (group && group !== 'All' && c.group !== group) return;
    var s = scoreChannel(c, q);
    if (s > 0) out.push({ channel: c, score: s });
  });
  out.sort(function (a, b) {
    return b.score - a.score || a.channel.name.localeCompare(b.channel.name);
  });
  return out.slice(0, limit).map(function (x) { return x.channel; });
}

module.exports = {
  MAX_CHANNELS: MAX_CHANNELS,
  stripCredentials: stripCredentials,
  toPathTemplate: toPathTemplate,
  extractFromUrl: extractFromUrl,
  providerHashHex: providerHashHex,
  absolutizeLogo: absolutizeLogo,
  parseToMetadata: parseToMetadata,
  buildIndex: buildIndex,
  searchIndex: searchIndex,
  fold: fold
};
