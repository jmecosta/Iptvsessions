'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const P = require('../../webos/js/player.js');
const root = path.join(__dirname, '..', '..', '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');

test('0.6.14 VOD detection: movie/series/episode vs live', () => {
  assert.equal(P.isVod({ kind: 'movie' }), true);
  assert.equal(P.isVod({ kind: 'series', _episode: true }), true);
  assert.equal(P.isVod({ streamUrlTemplate: '/movie/{username}/{password}/1.mp4' }), true);
  assert.equal(P.isVod({ kind: 'live' }), false);
  assert.equal(P.isVod({ streamUrlTemplate: '/live/{username}/{password}/1' }), false);
  assert.equal(P.isVod(null), false);
});

test('0.6.14 seek target clamps, timeline percents/times', () => {
  assert.equal(P.seekTarget(5, -10, 100), 0);
  assert.equal(P.seekTarget(50, 10, 100), 60);
  assert.equal(P.seekTarget(95, 10, 100), 99);
  assert.equal(P.formatTime(3661), '1:01:01');
  assert.equal(P.formatTime(65), '1:05');
  assert.equal(P.formatTime(Infinity), '--:--');
  const tl = P.timeline(30, 120, 60);
  assert.equal(tl.percent, 25);
  assert.equal(tl.bufferedPercent, 50);
  assert.equal(tl.remaining, '-1:30');
  assert.equal(P.timeline(10, Infinity, 0).seekable, false);
});

test('0.6.14 next episode + track cycling', () => {
  const eps = [{ episode: 1 }, { episode: 2 }];
  assert.equal(P.nextEpisode(eps, 0).index, 1);
  assert.equal(P.nextEpisode(eps, 1), null);
  assert.equal(P.cycleTrack(-1, 2, true), 0);
  assert.equal(P.cycleTrack(1, 2, true), -1);
  assert.equal(P.cycleTrack(1, 2, false), 0);
});

test('0.6.14 overlay: VOD timeline/seek/tracks/next-ep, live keeps Ch', () => {
  const html = read('apps/webos/index.html');
  const app = read('apps/webos/js/app.js');
  for (const id of ['playerTimeline', 'seekBar', 'seekBack', 'seekFwd',
    'playerNextEp', 'playerSubs', 'playerAudio', 'playerPrev',
    'playerNext', 'playerFav', 'playerQuality', 'closePlayer']) {
    assert.match(html, new RegExp('id="' + id + '"'), id);
  }
  assert.match(app, /playerPrev'\)\.classList\.toggle\('hidden',vod\)/);
  assert.match(app, /seekBack'\)\.classList\.toggle\('hidden',!vod\)/);
  assert.match(app, /seekBy\(-10,'seekBack'\)/);
  assert.match(app, /seekBy\(10,'seekFwd'\)/);
  assert.match(app, /keyCode===417/); // FF
  assert.match(app, /keyCode===412/); // RW
  assert.match(app, /isVodCurrent\(\)\)seekBy\(60\)/); // CH+ seeks VOD
  assert.match(app, /else zapChannel\(1\)/); // live zaps
  assert.match(app, /playEpisode\(seriesContext\.series/);
  assert.match(app, /textTracks/);
  assert.match(app, /audioTracks/);
  const appinfo = JSON.parse(read('apps/webos/appinfo.json'));
  assert.equal(appinfo.version, '0.6.24');
});
