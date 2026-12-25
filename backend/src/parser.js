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

function injectCredentials(template, { username = '', password = '' } = {}) {
  return String(template || '')
    .replaceAll('{username}', encodeURIComponent(username))
    .replaceAll('{password}', encodeURIComponent(password));
}

module.exports = { parseM3U, parseAttributes, templatizeStreamUrl, injectCredentials };
