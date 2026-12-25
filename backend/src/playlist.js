'use strict';

const { injectCredentials } = require('./parser');

function escapeAttr(s) { return String(s || '').replaceAll('"', "'"); }

// Build a small dynamic M3U from path templates. Credential-free: with no
// credentials supplied (the backend path) {username}/{password} placeholders
// are kept and the TV/client completes URLs locally. Local clients may pass
// their own credentials to fill a playlist on-device only.
function generatePlaylist(channels, credentials = {}) {
  const lines = ['#EXTM3U'];
  for (const ch of channels) {
    lines.push(
      `#EXTINF:-1 tvg-id="${escapeAttr(ch.tvgId)}" tvg-logo="${escapeAttr(ch.logoPathTemplate || ch.logo || '')}" ` +
      `group-title="${escapeAttr(ch.group)}",${ch.name}`
    );
    lines.push(credentials.username || credentials.password
      ? injectCredentials(ch.streamUrlTemplate, credentials)
      : ch.streamUrlTemplate);
  }
  return lines.join('\n') + '\n';
}

module.exports = { generatePlaylist };
