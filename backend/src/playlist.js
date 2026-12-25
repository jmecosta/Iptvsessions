'use strict';

const { injectCredentials } = require('./parser');

function escapeAttr(s) { return String(s || '').replaceAll('"', "'"); }

// Build a small dynamic M3U a Samsung/LG app can load in seconds.
// Credentials are injected here, at generation time, per user — never stored.
function generatePlaylist(channels, credentials = {}) {
  const lines = ['#EXTM3U'];
  for (const ch of channels) {
    lines.push(
      `#EXTINF:-1 tvg-id="${escapeAttr(ch.tvgId)}" tvg-logo="${escapeAttr(ch.logo)}" ` +
      `group-title="${escapeAttr(ch.group)}",${ch.name}`
    );
    lines.push(injectCredentials(ch.streamUrlTemplate, credentials));
  }
  return lines.join('\n') + '\n';
}

module.exports = { generatePlaylist };
