'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..', '..', '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

test('0.6.52 focus/detail subtitle prefetch before play', () => {
  const app = read('apps/webos/js/app.js');
  /* Nav focus dwell starts prefetch; quality + episode detail too. */
  assert.match(app, /onFocus:function\(el\)/);
  assert.match(app, /scheduleSubtitlePrefetchForElement\(el\)/);
  assert.match(app, /scheduleSubtitlePrefetch\(c\);/);
  assert.match(app, /Detail prefetch \(0\.6\.51\)/);
  /* 300ms dwell, single-flight + latest-only queue. */
  assert.match(app, /prefetchSubtitles\(c\);\},300\)/);
  assert.match(app, /subtitlePrefetchActive/);
  assert.match(app, /subtitlePrefetchQueued=c/);
  /* Scan + preferred extraction while browsing, cues cached. */
  assert.match(app, /getEmbeddedSubtitles\(tpl\)/);
  assert.match(app, /getEmbeddedSubtitleText\([\s\S]*?8000\)/);
  assert.match(app, /persistVtt\(subKey\(pick\),r\.vtt\)/);
  assert.match(app, /subtitleSidecars\(ref\)/);
  /* Off preference and live/series cards never prefetch. */
  assert.match(app, /subtitlePref\(\)==='off'/);
  assert.match(app, /channelKind\(c\)==='series'&&!c\._episode/);
});

test('0.6.52 play paints prefetched cues immediately, Luna instant', () => {
  const app = read('apps/webos/js/app.js');
  assert.match(app, /prefetchedSubtitleEntry\(c\)/);
  assert.match(app, /scan:pre\?\(pre\.ready\?'prefetched':'prefetching'\)/);
  assert.match(app, /startPlayback\(c,explicitQuality\);\n[\s\S]*?autoApplySubtitles\(\)/);
  /* Partial cached cues paint now, refresh deferred. */
  assert.match(app, /if\(cached\)\{subtitleReloadAt=Date\.now\(\)\+20000;/);
  assert.doesNotMatch(app, /cached&&!subtitlePartial/);
  /* Prefetch completion after Play merges + paints. */
  assert.match(app, /mergeSubtitleTracks\(entry\.tracks,current\)/);
  /* Luna takeover never overrides a manual pick. */
  assert.match(app, /Luna takeover \(0\.6\.51\)/);
  assert.match(app, /activeSubTrack\._manual/);
  const media = read('apps/webos/js/media-subtitles.js');
  assert.match(media, /global\.setTimeout\(poll, 50\)/);
  assert.match(media, /enable: true \}, 2000\)/);
  assert.equal(JSON.parse(read('apps/webos/appinfo.json')).version,
    '0.6.95');
});
