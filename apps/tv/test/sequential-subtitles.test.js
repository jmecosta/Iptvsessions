'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..', '..', '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const P = require('../../webos/js/player.js');
const MediaSubs = require('../../webos/js/media-subtitles.js');
const { ProviderQueue } = require(
  '../../webos-service/com.kanalisto.app.service/lib/provider-queue.js');
const { SubtitleCache, keyFor } = require(
  '../../webos-service/com.kanalisto.app.service/lib/subtitle-cache.js');

test('0.6.50 sequential: demux work only Luna-empty + stable', () => {
  const stable = { lunaSettled: true, lunaFound: false,
    playing: true, readyState: 4, advanceAgeMs: 500 };
  assert.equal(P.subtitleWorkAllowed(stable), true);
  /* Luna not settled yet: demux must wait (Luna needs no network). */
  assert.equal(P.subtitleWorkAllowed(
    { ...stable, lunaSettled: false }), false);
  /* Luna found tracks: never demux. */
  assert.equal(P.subtitleWorkAllowed(
    { ...stable, lunaFound: true }), false);
  /* Starting/recovering/buffering: no second connection. */
  assert.equal(P.subtitleWorkAllowed(
    { ...stable, recovering: true }), false);
  assert.equal(P.subtitleWorkAllowed(
    { ...stable, buffering: true }), false);
  assert.equal(P.subtitleWorkAllowed(
    { ...stable, readyState: 2 }), false);
  assert.equal(P.subtitleWorkAllowed(
    { ...stable, advanceAgeMs: 9000 }), false);
  /* Paused/failed: extraction cannot hurt playback. */
  assert.equal(P.subtitleWorkAllowed(
    { lunaSettled: true, userPaused: true }), true);
  assert.equal(P.subtitleWorkAllowed(
    { lunaSettled: true, failed: true }), true);
});

test('0.6.50 watchdog grace + candidate release delay', () => {
  const now = 1000000;
  /* Buffering caused by our own subtitle burst: no teardown. */
  assert.equal(P.stallReason({ vod: true, error: true,
    bufferingSince: now - 90000, lastAdvanceAt: now - 90000,
    subtitleGraceUntil: now + 5000 }, now), null);
  /* Grace expired: normal recovery resumes. */
  assert.equal(P.stallReason({ vod: true, error: true,
    lastAdvanceAt: now - 90000,
    subtitleGraceUntil: now - 1 }, now), 'media error');
  assert.equal(P.candidateReleaseDelay(true, true), 1500);
  assert.equal(P.candidateReleaseDelay(true, false), 800);
  assert.equal(P.candidateReleaseDelay(false, true), 600);
});

test('0.6.50 provider queue serialises, failure does not block', async () => {
  const q = new ProviderQueue();
  const order = [];
  const slow = (name, ms, fail) => q.run(async () => {
    order.push(name + ':start');
    await new Promise((r) => setTimeout(r, ms));
    order.push(name + ':end');
    if (fail) throw new Error(name);
    return name;
  });
  const results = await Promise.allSettled([
    slow('probe', 30), slow('scan', 5, true), slow('extract', 1)]);
  assert.deepEqual(order, ['probe:start', 'probe:end',
    'scan:start', 'scan:end', 'extract:start', 'extract:end']);
  assert.equal(results[2].value, 'extract');
  assert.equal(q.pending, 0);
});

test('0.6.50 persistent cue/track cache, hashed key, TTL, LRU', () => {
  const store = { data: {},
    readJson(name) { return this.data[name] || null; },
    writeJson(name, value) { this.data[name] = value; return true; },
    remove(name) { delete this.data[name]; } };
  let now = 1000000;
  const cache = new SubtitleCache(store, () => now);
  const tpl = '/movie/{username}/{password}/42.mkv';
  cache.put(tpl, 3, { cues: [{ startMs: 1000, endMs: 2000,
    text: 'Hello' }], complete: true, offsetMs: 0,
    coverageEnd: 3600 });
  /* Survives a fresh instance (service/TV restart). */
  const again = new SubtitleCache(store, () => now);
  assert.equal(again.get(tpl, 3).cues[0].text, 'Hello');
  assert.equal(again.get(tpl, 3).complete, true);
  /* Stored JSON carries no credentials/host/playable URL. */
  const json = JSON.stringify(store.data);
  assert.ok(!json.includes('{username}'));
  assert.ok(!json.includes('/movie/'));
  assert.match(keyFor(tpl, 3), /^[a-f0-9]{32}$/);
  /* TTL expiry. */
  now += 31 * 24 * 60 * 60 * 1000;
  assert.equal(again.get(tpl, 3), null);
});

test('0.6.50 Luna parse mixed tracks + always settles', async () => {
  const tracks = MediaSubs.parseSourceInfo({ sourceInfo: {
    tracks: [
      { type: 'video', index: 0 },
      { type: 'text', index: 2, language: 'eng', label: 'English' },
      { type: 'audio', index: 1, language: 'eng' },
      { kind: 'subtitle', id: 5, lang: 'por' }] } });
  assert.deepEqual(tracks.map((t) => t.lunaIndex), [2, 5]);
  assert.equal(tracks[0].language, 'eng');
  const media = read('apps/webos/js/media-subtitles.js');
  assert.match(media, /onTracks\(\[\], 'no_tracks'\)/);
  /* Enable -> select -> enable, sequential. */
  assert.ok(media.indexOf("setSubtitleEnable'") <
    media.indexOf("selectTrack'"));
});

test('0.6.50 app/service wiring: Luna first, gated, cached, 1 socket', () => {
  const app = read('apps/webos/js/app.js');
  /* Demux scan starts only from the Luna-settled callback. */
  assert.match(app, /startDemuxScan/);
  assert.match(app, /else\{renderPlayerOverlay\(\);startDemuxScan\(\);\}/);
  assert.doesNotMatch(app, /setTimeout\(runScan,2500\)/);
  assert.match(app, /queued-stable/);
  assert.match(app, /subtitleGraceUntil=Date\.now\(\)\+30000/);
  assert.match(app, /candidateReleaseDelay\(vodPlay,started\)/);
  assert.match(app, /kanalisto\.subVtt\./);
  assert.match(app, /getEmbeddedSubtitleText\([\s\S]*?20000\)/);
  const svc = read(
    'apps/webos-service/com.kanalisto.app.service/service.js');
  assert.match(svc, /providerQueue\.run/);
  assert.equal((svc.match(/providerQueue\.run/g) || []).length, 5);
  const job = read(
    'apps/webos-service/com.kanalisto.app.service/lib/job.js');
  assert.match(job, /subtitleCache\.get\(template\)/);
  assert.match(job, /subtitleCache\.put\(template, track\.number/);
  assert.doesNotMatch(job, /Promise\.all\(jobs\)/);
  const proxy = read(
    'apps/webos-service/com.kanalisto.app.service/lib/stream-proxy.js');
  assert.match(proxy, /maxSockets: 1/);
  assert.doesNotMatch(proxy, /maxSockets: 2/);
  assert.equal(JSON.parse(read('apps/webos/appinfo.json')).version,
    '0.6.79');
});
