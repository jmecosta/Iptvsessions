'use strict';

// Minimal, dependency-free M3U / M3U8 playlist parser.
// Handles: #EXTM3U, #EXTINF attributes (tvg-id, tvg-logo, group-title, ...),
// #EXTGRP fallback, channel name after the first comma, stream URL on next line.

function parseAttributes(text) {
  const attrs = {};
  const re = /([\w-]+)="([^"]*)"/g;
  let m;
  while ((m = re.exec(text)) !== null) attrs[m[1].toLowerCase()] = m[2];
  return attrs;
}

function parseM3U(text) {
  if (typeof text !== 'string') throw new TypeError('parseM3U expects a string');
  const channels = [];
  let pending = null;
  let currentGroup = '';

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;

    if (line.startsWith('#EXTINF')) {
      const comma = line.indexOf(',');
      const head = comma === -1 ? line : line.slice(0, comma);
      const name = comma === -1 ? '' : line.slice(comma + 1).trim();
      const attrs = parseAttributes(head);
      pending = {
        name,
        tvgId: attrs['tvg-id'] || '',
        logo: attrs['tvg-logo'] || '',
        group: attrs['group-title'] || currentGroup || '',
        attrs,
      };
    } else if (line.startsWith('#EXTGRP:')) {
      currentGroup = line.slice('#EXTGRP:'.length).trim();
      if (pending && !pending.group) pending.group = currentGroup;
    } else if (line.startsWith('#')) {
      continue; // #EXTM3U and other directives
    } else {
      // Stream URL line.
      if (pending) {
        channels.push({ ...pending, streamUrl: line });
        pending = null;
      } else {
        channels.push({ name: line, tvgId: '', logo: '', group: currentGroup, attrs: {}, streamUrl: line });
      }
    }
  }
  return channels;
}

// Replace credential-looking parts of a stream URL with placeholders so the
// shared catalogue never stores one user's credentials.
// Handles ?username=..&password=.. and /live/<user>/<pass>/ style paths.
function templatizeStreamUrl(url) {
  if (!url) return url;
  let out = url
    .replace(/([?&](?:username|user)=)[^&#]*/gi, '$1{username}')
    .replace(/([?&](?:password|pass)=)[^&#]*/gi, '$1{password}');
  out = out.replace(/(\/(?:live|movie|series)\/)[^/]+\/[^/]+\//i, '$1{username}/{password}/');
  return out;
}

// Credential-free storage: keep ONLY the path template. Scheme + provider
// hostname are dropped, so the backend cannot reveal (or leak) which
// provider a catalogue came from. The TV stores the provider base URL and
// credentials locally and reassembles the playable URL at play time.
function toPathTemplate(url) {
  const templated = templatizeStreamUrl(String(url || ''));
  try {
    const u = new URL(templated);
    return (u.pathname + u.search)
      .replace(/%7Busername%7D/gi, '{username}')
      .replace(/%7Bpassword%7D/gi, '{password}');
  } catch {
    return templated.startsWith('/') ? templated : `/${templated.replace(/^[^/]*\//, '')}`;
  }
}

// Shared-cache matching without storing the hostname: hash the normalized
// host (optionally salted per deployment via KANALISTO_PROVIDER_SALT).
// Clients may compute this themselves and send only the hash.
function providerHash(urlOrHost, salt = process.env.KANALISTO_PROVIDER_SALT || '') {
  let host = String(urlOrHost || '').trim().toLowerCase();
  if (host.includes('://')) { try { host = new URL(host).host.toLowerCase(); } catch { /* fall through */ } }
  host = host.replace(/^[^/]*\/\//, '').split('/')[0].split('@').pop();
  if (!host) return '';
  return require('node:crypto').createHash('sha256').update(`${salt}:${host}`).digest('hex');
}

function injectCredentials(template, { username = '', password = '' } = {}) {
  return String(template || '')
    .replaceAll('{username}', encodeURIComponent(username))
    .replaceAll('{password}', encodeURIComponent(password));
}

module.exports = { parseM3U, parseAttributes, templatizeStreamUrl, toPathTemplate, providerHash, injectCredentials };
