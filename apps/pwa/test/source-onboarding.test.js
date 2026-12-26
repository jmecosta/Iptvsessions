'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

test('source onboarding: card per source, no dropdown', () => {
  for (const t of ['playlist','youtube','plex','jellyfin','emby','twitch','fast','rss','dlna'])
    assert.ok(html.includes(`data-source="${t}"`), t);
  assert.ok(!html.includes('id="sourceType"'));
  assert.ok(html.includes('Kanalisto build 2026.12.26.86'));
  // Compact premium grid: 4 across, own-drawn brand-colour glyphs, no letter tiles
  assert.ok(html.includes('grid-template-columns:repeat(3,1fr)'));
  // Playlist is an equal provider card; tap opens its setup detail
  assert.ok(html.includes('<h2>Sources</h2>'));
  assert.ok(html.includes('id="addPlaylistCard" class="providerDetail hidden"'));
  assert.ok(html.includes('type === "playlist"'));
  for (const c of ['si-playlist','si-youtube','si-plex','si-jellyfin','si-emby','si-twitch','si-fast','si-rss','si-dlna'])
    assert.ok(html.includes(`sourceIcon ${c}`), c);
  assert.ok(!/<span class="sourceIcon">[A-Z▶]<\/span>/.test(html));
});

test('only relevant fields shown per source', () => {
  assert.ok(html.includes('sourceUserWrap").classList.toggle("hidden", !ui.user)'));
  assert.ok(html.includes('sourcePassWrap").classList.toggle("hidden", !ui.pass)'));
  assert.ok(html.includes('sourceUrlWrap").classList.toggle("hidden", !ui.url)'));
  assert.ok(html.includes('sourceLinesWrap").classList.toggle("hidden", !ui.lines)'));
  // YouTube/Twitch: lines only, no server/login fields in their UI config
  const yt = html.slice(html.indexOf('youtube:{'), html.indexOf('twitch:{'));
  assert.ok(yt.includes('lines:true') && !yt.includes('pass:true') && !yt.includes('user:true'));
});

test('youtube paste/upload fallback, no API key', () => {
  assert.ok(html.includes('or paste links'));
  assert.ok(html.includes('subscriptions.csv'));
  assert.ok(html.includes('parseYouTubeInputs'));
  assert.ok(html.includes('accept=".csv,.opml'));
  assert.ok(!html.includes('id="youtubeApiKey"'));
});

test('parsers extract channel/playlist/twitch targets', () => {
  const grab = (name) => {
    const start = html.indexOf(`function ${name}(`);
    const end = html.indexOf('\nfunction ', start + 10);
    return eval('(' + html.slice(start, end).trim() + ')');
  };
  const yt = grab('parseYouTubeInputs');
  const csv = 'Channel Id,Channel Url,Channel Title\n' +
    'UCaaaaaaaaaaaaaaaaaaaaaa,https://www.youtube.com/channel/UCaaaaaaaaaaaaaaaaaaaaaa,Fake\n' +
    'https://www.youtube.com/playlist?list=PLbbbbbbbbbbbbbbbb\n' +
    'https://www.youtube.com/channel/UCaaaaaaaaaaaaaaaaaaaaaa';
  assert.deepEqual(yt(csv), [
    'https://www.youtube.com/playlist?list=PLbbbbbbbbbbbbbbbb',
    'https://www.youtube.com/channel/UCaaaaaaaaaaaaaaaaaaaaaa']);
  const tw = grab('parseTwitchInputs');
  assert.deepEqual(tw('alice\nhttps://www.twitch.tv/Bob\n@carol\nalice'),
    ['alice', 'Bob', 'carol']);
});

test('filtered playlist export is collapsed advanced inside Playlist detail', () => {
  const detail = html.indexOf('id="addPlaylistCard"');
  const tool = html.indexOf('id="filteredPlaylistTool"');
  const sourceForm = html.indexOf('id="sourceForm"');
  assert.ok(detail < tool && tool < sourceForm);
  assert.ok(html.includes('<details class="advancedTool" id="filteredPlaylistTool">'));
  assert.ok(!html.includes('<details class="advancedTool" id="filteredPlaylistTool" open'));
  assert.ok(!html.includes('<h2>Filtered playlist</h2>'));
  for (const id of ['genBtn','copyBtn','downloadBtn','output'])
    assert.ok(html.indexOf(`id="${id}"`) > tool);
});

test('professional provider detail: no name field, clean Add/Sync, icon header', () => {
  assert.ok(!html.includes('Name on TV'));
  assert.ok(!html.includes('id="sourceName"'));
  assert.ok(!html.includes('Sync to TV'));
  assert.ok(!/btn:"Add [^"]* to TV"/.test(html));
  assert.ok(html.includes('btn:"Sync"'));
  assert.ok(html.includes('id="sourceDetailHead"'));
  assert.ok(html.includes('providerDetailHead'));
  assert.ok(html.includes('card.querySelector(".sourceIcon").outerHTML'));
  assert.ok(html.includes('where:"Latest videos in Videos"'));
  // Source icon badge in app cards/hero/remote/player detail
  assert.ok(html.includes('.sb-youtube .sourceBadgeIcon'));
  assert.ok((html.match(/sourceBadgeHtml/g) || []).length >= 3);
});

test('one-click youtube oauth readonly, token browser-only', () => {
  assert.ok(html.includes('id="youtubeConnectBtn">Connect YouTube</button>'));
  assert.ok(html.includes('https://accounts.google.com/gsi/client'));
  assert.ok(html.includes('initTokenClient'));
  assert.ok(html.includes('auth/youtube.readonly'));
  assert.ok(html.includes('youtube/v3/subscriptions'));
  assert.ok(html.includes('mine=true'));
  assert.ok(html.includes('oauth2.revoke(accessToken'));
  assert.ok(html.includes('never stored or sent to Kanalisto'));
  assert.ok(html.includes('YouTube Data API v3 is not enabled'));
  // Token must never go to Kanalisto backend: no apiCall with it
  assert.ok(!/apiCall\([^)]*accessToken/.test(html));
  assert.ok(!html.includes('localStorage.setItem("kanalisto_youtube'));
});

test('one-click twitch/plex/jellyfin, url-only fast/rss/dlna, no backend tokens', () => {
  // Twitch DEVICE CODE flow (public client; implicit rejected)
  assert.ok(html.includes('id.twitch.tv/oauth2/device'));
  assert.ok(html.includes('urn:ietf:params:oauth:grant-type:device_code'));
  assert.ok(html.includes('id.twitch.tv/oauth2/validate'));
  assert.ok(html.includes('/streams/followed?user_id='));
  assert.ok(!html.includes('response_type=token'));
  assert.ok(html.includes('TWITCH_SCOPE = "user:read:follows"'));
  assert.ok(html.includes('/channels/followed?user_id='));
  assert.ok(html.includes('handleTwitchCallback'));
  assert.ok(html.includes('kanalisto_twitch_state'));
  // Device flow needs no redirect URI at all.
  assert.ok(!html.includes('id.twitch.tv/oauth2/authorize'));
  // Visible feedback + client-id race + Twitch error surfaced
  assert.ok(html.includes('Opening Twitch'));
  assert.ok(html.includes('if(!twitchClientId) await refreshSocialProviders();'));
  assert.ok(html.includes('Twitch said: '));
  // Landing callback survives dropped fragment / SW update reload:
  // stash read, paired TV resolved from account, no mid-callback reload
  assert.ok(html.includes('sessionStorage.getItem("kanalisto_twitch_callback")'));
  assert.ok(html.includes('resolvePairedDevice({syncOnAdopt:false})'));
  assert.ok(html.includes('chooseActiveDevice('));
  assert.ok(html.includes('if(window.kanalistoCallbackActive) return;'));
  // .73: state survives PWA->browser context switch (localStorage,
  // expiring nonce), verdict banner visible on any tab, Helix timeout
  assert.ok(html.includes('localStorage.getItem("kanalisto_twitch_state"'));
  assert.ok(html.includes('15*60*1000'));
  assert.ok(html.includes('id="verdictBanner"'));
  assert.ok(html.includes('showVerdict("Twitch signed in'));
  assert.ok(html.includes('Twitch did not answer'));
  assert.ok(html.includes('has not confirmed yet. Check Live on that TV'));
  // Snapshot: auto-retry, re-request, key-mismatch recovery, forced
  // phone-key re-register once per boot
  assert.ok(html.includes('snapshotRetryTimer'));
  assert.ok(html.includes('Retrying automatically'));
  assert.ok(html.includes('Phone key refreshed'));
  assert.ok(html.includes('phoneKeyForcedThisBoot'));
  assert.ok(!/apiCall\([^)]*accessToken/.test(html));
  assert.ok(!html.includes('localStorage.setItem("kanalisto_twitch_token'));
  // Plex PIN/link + server discovery, manual fallback kept
  assert.ok(html.includes('plex.tv/api/v2/pins?strong=true'));
  assert.ok(html.includes('www.plex.tv/link'));
  assert.ok(html.includes('plex.tv/api/v2/resources'));
  assert.ok(html.includes('connect:"Connect Plex"'));
  // Plex callback: Auth App forwardUrl back to ?plex=callback, code
  // prefilled (no typing), PIN stash survives PWA<->browser switch,
  // quiet resume + verdict; every shown code gets a Copy button
  assert.ok(html.includes('https://app.plex.tv/auth#?clientID='));
  assert.ok(html.includes('&forwardUrl='));
  assert.ok(html.includes('?tab=playlist&plex=callback'));
  assert.ok(html.includes('handlePlexCallback'));
  assert.ok(html.includes('kanalisto_plex_pin'));
  assert.ok(html.includes('Approve on Plex'));
  assert.ok(html.includes('https://vod.provider.plex.tv'));
  assert.ok(html.includes('https://epg.provider.plex.tv'));
  assert.ok(html.includes('provider:"vod"'));
  assert.ok(html.includes('provider:"epg"'));
  assert.ok(!html.includes('No Plex server found'));
  assert.ok(html.includes('function showConnectPin(html, code)'));
  assert.ok(html.includes('btn.textContent = "Copy code"'));
  assert.ok(html.includes('copyConnectCode'));
  assert.ok(html.includes('esc(init.Code) + "</b>", init.Code)'));
  // Jellyfin Quick Connect: URL only, code approve, token+userId to TV
  assert.ok(html.includes('/QuickConnect/Initiate'));
  assert.ok(html.includes('/QuickConnect/Connect?Secret='));
  assert.ok(html.includes('/Users/AuthenticateWithQuickConnect'));
  assert.ok(html.includes('connect:"Quick Connect"'));
  // Emby minimal login, FAST/RSS/DLNA URL only (no user/pass fields)
  for (const t of ['fast','rss','dlna']) {
    const seg = html.slice(html.indexOf(t + ':{'),
      html.indexOf('},', html.indexOf(t + ':{')));
    assert.ok(seg.includes('url:true') && !seg.includes('user:true') &&
      !seg.includes('pass:true') && !seg.includes('connect:'), t);
  }
  const emby = html.slice(html.indexOf('emby:{'), html.indexOf('fast:{'));
  assert.ok(emby.includes('url:true') && emby.includes('user:true'));
});

test('source batch is ONE relay (single-slot relay must not overwrite)', () => {
  assert.ok(html.includes('{ sourceConfigs: configs,'));
  assert.ok(html.includes('replaceSourceTypes: opts.replaceTypes'));
  assert.ok(html.includes('{ sourceConfig: configs[0] }'));
  assert.ok(!html.includes('sourceConfig: configs[i]'));
  assert.ok(html.includes('deviceName + " is loading them now."'));
});

test('verdict banner never locks the app', () => {
  assert.match(html, /#verdictBanner\{[^}]*pointer-events:none/);
  assert.match(html, /#verdictBanner button\{pointer-events:auto\}/);
  assert.match(html, /sticky \? 25000/);
});
