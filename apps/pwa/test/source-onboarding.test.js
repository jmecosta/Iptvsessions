'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

test('source onboarding: card per source, no dropdown', () => {
  for (const t of ['youtube','plex','jellyfin','emby','twitch','fast','rss','dlna'])
    assert.ok(html.includes(`data-source="${t}"`), t);
  assert.ok(!html.includes('id="sourceType"'));
  assert.ok(html.includes('Kanalisto build 2026.12.26.54'));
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

test('youtube approve/paste/upload subscriptions, no API key', () => {
  assert.ok(html.includes('youtube.com/feed/subscriptions'));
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
