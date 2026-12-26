'use strict';
/* 0.6.42: MULTI SUB titles showed nothing — webOS never exposes
   embedded tracks via textTracks, so the TV service demuxes the
   Matroska index (SeekHead/Tracks/Cues) over Range requests and
   converts subtitle blocks to WebVTT. Synthetic MKV, fake creds. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const root = path.join(__dirname, '..', '..', '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const mkv = require(
  '../../webos-service/com.kanalisto.app.service/lib/mkv-subtitles.js');
const { PlaylistJob } = require(
  '../../webos-service/com.kanalisto.app.service/lib/job.js');

/* Minimal EBML writer for the fixture. */
function sizeVint(n) {
  if (n < 127) return Buffer.from([0x80 | n]);
  if (n < 16383) return Buffer.from([0x40 | (n >> 8), n & 0xff]);
  return Buffer.from([0x20 | (n >> 16), (n >> 8) & 0xff, n & 0xff]);
}
function el(idHex, payload) {
  return Buffer.concat([Buffer.from(idHex, 'hex'),
    sizeVint(payload.length), payload]);
}
function uintEl(idHex, value, width) {
  const w = width || Math.max(1, Math.ceil(
    Math.log2(value + 1) / 8));
  const b = Buffer.alloc(w);
  let v = value;
  for (let i = w - 1; i >= 0; i--) { b[i] = v & 0xff; v >>= 8; }
  return el(idHex, b);
}
function strEl(idHex, text) { return el(idHex, Buffer.from(text, 'utf8')); }
function block(track, timecode, payload) {
  const head = Buffer.alloc(4);
  head[0] = 0x80 | track;
  head.writeInt16BE(timecode, 1);
  head[3] = 0;
  return el('A3', Buffer.concat([head, payload]));
}
function trackEntry(number, type, codec, language, name, compressed) {
  const parts = [uintEl('D7', number), uintEl('83', type),
    strEl('86', codec)];
  if (language) parts.push(strEl('22B59C', language));
  if (name) parts.push(strEl('536E', name));
  if (compressed) {
    parts.push(el('6D80', el('6240',
      el('5034', uintEl('4254', 0)))));
  }
  return el('AE', Buffer.concat(parts));
}

function buildMkv(videoOnlyCues) {
  const info = el('1549A966', uintEl('2AD7B1', 1000000));
  const tracks = el('1654AE6B', Buffer.concat([
    trackEntry(1, 1, 'V_MPEG4/ISO/AVC', '', ''),
    trackEntry(2, 0x11, 'S_TEXT/ASS', 'por', 'Portuguese'),
    trackEntry(3, 0x11, 'S_TEXT/UTF8', 'eng', 'English', true),
    trackEntry(4, 0x11, 'S_HDMV/PGS', 'spa', 'Spanish PGS'),
  ]));
  const ass = (text) => Buffer.from(
    '0,0,Default,,0,0,0,,' + text, 'utf8');
  const cluster1Blocks = [
    block(1, 0, Buffer.from([0, 0, 0, 1, 9])),
    block(2, 1000, ass('{\\an8}Ola, mundo\\Nsegunda linha')),
    block(3, 1500, zlib.deflateSync(Buffer.from('Hello world'))),
  ];
  const cluster1 = el('1F43B675', Buffer.concat(
    [uintEl('E7', 0)].concat(cluster1Blocks)));
  const cluster2Blocks = [
    block(2, 2000, ass('Adeus')),
  ];
  const cluster2 = el('1F43B675', Buffer.concat(
    [uintEl('E7', 60000)].concat(cluster2Blocks)));
  /* SeekHead with fixed-width positions so sizes are stable. */
  const seekEntry = (idHex, pos) => el('4D80', Buffer.concat([
    el('53AB', Buffer.from(idHex, 'hex')), uintEl('53AC', pos, 4)]));
  const seekHeadLen = el('114D9B74', Buffer.concat([
    seekEntry('1654AE6B', 0), seekEntry('1C53BB6B', 0),
    seekEntry('1549A966', 0)])).length;
  const tracksAt = seekHeadLen;
  const infoAt = tracksAt + tracks.length;
  const cluster1At = infoAt + info.length;
  const cluster2At = cluster1At + cluster1.length;
  const cuesAt = cluster2At + cluster2.length;
  const seekHead = el('114D9B74', Buffer.concat([
    seekEntry('1654AE6B', tracksAt), seekEntry('1C53BB6B', cuesAt),
    seekEntry('1549A966', infoAt)]));
  /* Cue relative positions are from the cluster DATA start
     (spec; 0.6.47 — element-start assumption gave cues=0).
     Cluster data = Timestamp element, then blocks. */
  const rel = (cluster, blocks, index) => {
    let at = uintEl('E7', 60000).length;
    for (let i = 0; i < index; i++) at += blocks[i].length;
    return at;
  };
  const cuePoint = (time, track, clusterPos, relativePos) =>
    el('BB', Buffer.concat([uintEl('B3', time),
      el('B7', Buffer.concat([uintEl('F7', track),
        uintEl('F1', clusterPos, 4),
        uintEl('F0', relativePos, 4)]))]));
  const cues = el('1C53BB6B', Buffer.concat(videoOnlyCues ? [
    cuePoint(0, 1, cluster1At, rel(cluster1, cluster1Blocks, 0)),
    cuePoint(60000, 1, cluster2At, rel(cluster2, cluster2Blocks, 0)),
  ] : [
    cuePoint(1000, 2, cluster1At, rel(cluster1, cluster1Blocks, 1)),
    cuePoint(1500, 3, cluster1At, rel(cluster1, cluster1Blocks, 2)),
    cuePoint(62000, 2, cluster2At, rel(cluster2, cluster2Blocks, 0)),
  ]));
  const segment = Buffer.concat([
    Buffer.from('18538067', 'hex'), Buffer.from([0xff]),
    seekHead, tracks, info, cluster1, cluster2, cues]);
  const ebmlHead = el('1A45DFA3', Buffer.concat([
    uintEl('4286', 1), strEl('4282', 'matroska'), uintEl('4287', 4)]));
  return Buffer.concat([ebmlHead, segment]);
}

test('0.6.42 MKV head: tracks, languages, image subs excluded', () => {
  const buf = buildMkv();
  const head = mkv.parseHead(buf);
  assert.ok(head.segmentStart > 0);
  assert.equal(head.info.timestampScale, 1000000);
  const tracks = mkv.textTracks(head.tracks);
  assert.deepEqual(tracks.map((t) => t.language), ['pt', 'en']);
  assert.deepEqual(tracks.map((t) => t.number), [2, 3]);
  assert.equal(tracks[1].compressed, true);
});

test('0.6.42 demux via range: list + PT/EN WebVTT, no creds leak',
  async () => {
    const buf = buildMkv();
    const job = new PlaylistJob({});
    job.credentials = { providerBase: 'http://provider.example',
      username: 'demo-user', password: 'demo-pass' };
    job.fetchRange = async (url, start, end) => ({
      buffer: buf.slice(start, end + 1), total: buf.length });
    const tpl = '/movie/{username}/{password}/7.mkv';
    const list = await job.getEmbeddedSubtitles(tpl);
    assert.deepEqual(list.subtitles.map((t) => t.language),
      ['pt', 'en']);
    assert.ok(list.subtitles.every((t) => t.demux && t.embedded));
    const json = JSON.stringify(list);
    assert.ok(!json.includes('demo-pass'));
    assert.ok(!json.includes('provider.example'));
    const pt = await job.getEmbeddedSubtitleText(tpl, 2);
    assert.match(pt.vtt, /^WEBVTT/);
    assert.match(pt.vtt, /00:00:01\.000 --> /);
    assert.match(pt.vtt, /Ola, mundo\nsegunda linha/);
    assert.match(pt.vtt, /00:01:02\.000 --> /);
    assert.match(pt.vtt, /Adeus/);
    const en = await job.getEmbeddedSubtitleText(tpl, 3);
    assert.match(en.vtt, /00:00:01\.500 --> /);
    assert.match(en.vtt, /Hello world/);
  });

test('0.6.42 app wiring: MULTI SUB scan, picker, CC badge', () => {
  const app = read('apps/webos/js/app.js');
  assert.match(app, /multi\[\\s\._-\]\*sub/);
  assert.match(app, /getEmbeddedSubtitles\(tpl\)/);
  assert.match(app, /getEmbeddedSubtitleText\(/);
  assert.match(app, /Scanning embedded subtitles/);
  assert.match(app, /t\.demux\?'demux:'/);
  const svc = read(
    'apps/webos-service/com.kanalisto.app.service/service.js');
  assert.match(svc, /register\('getEmbeddedSubtitles'/);
  assert.match(svc, /register\('getEmbeddedSubtitleText'/);
  const tv = read('apps/webos/js/tv-service.js');
  assert.match(tv, /getEmbeddedSubtitles: getEmbeddedSubtitles/);
});

test('version 0.6.52', () => {
  assert.equal(JSON.parse(read('apps/webos/appinfo.json')).version,
    '0.6.89');
});

test('0.6.46 demux: offset origin, cue order, truncated block', () => {
  /* 1h broadcast offset subtracted in cuesToVtt. */
  const vtt = mkv.cuesToVtt(
    [{ startMs: 3601000, endMs: 3603000, text: 'Hello' }], 3600000);
  assert.match(vtt, /00:00:01\.000 --> 00:00:03\.000/);
  /* CueTime after CueTrackPositions still anchors the point. */
  const cuesEl = el('1C53BB6B', el('BB', Buffer.concat([
    el('B7', Buffer.concat([uintEl('F7', 2),
      uintEl('F1', 100, 4), uintEl('F0', 10, 4)])),
    uintEl('B3', 5000)])));
  const parsed = mkv.parseElementAt(cuesEl, mkv.ID.cues);
  assert.equal(parsed[0].time, 5000);
  assert.equal(parsed[0].track, 2);
  const job = read(
    'apps/webos-service/com.kanalisto.app.service/lib/job.js');
  assert.match(job, /fetchElement\(mkvSubs\.ID\.cues/);
  assert.match(job, /tracksComplete/);
  assert.match(job, /demux_no_cues/);
  assert.match(job, /no_text_tracks/);
});

test('0.6.47 demux cues=0: spec relative pos + video-only cue index',
  async () => {
    for (const videoOnly of [false, true]) {
      const buf = buildMkv(videoOnly);
      const job = new PlaylistJob({});
      job.credentials = { providerBase: 'http://provider.example',
        username: 'demo-user', password: 'demo-pass' };
      job.fetchRange = async (url, start, end) => ({
        buffer: buf.slice(start, end + 1), total: buf.length });
      const en = await job.getEmbeddedSubtitleText(
        '/movie/{username}/{password}/7.mkv', 3);
      assert.match(en.vtt, /Hello world/, 'videoOnly=' + videoOnly);
      assert.ok(en.diagnostics.cues >= 1);
      assert.equal(en.diagnostics.clusterFallback, videoOnly);
      const pt = await job.getEmbeddedSubtitleText(
        '/movie/{username}/{password}/7.mkv', 2);
      assert.match(pt.vtt, /Ola, mundo/);
      assert.match(pt.vtt, /Adeus/);
    }
  });

test('0.6.48 luna primary: sourceInfo parse, select, demux fallback',
  async () => {
    global.PalmServiceBridge = class {
      call(uri, params) {
        this.uri = uri; this.params = JSON.parse(params);
        global.__lunaCalls.push([uri, this.params]);
        const reply = uri.endsWith('/subscribe')
          ? { returnValue: true, sourceInfo: { container: 'MKV',
              text: [{ index: 0, language: 'por', codec: 'S_TEXT/ASS' },
                     { index: 1, language: 'eng', label: 'English' }] } }
          : { returnValue: true };
        setTimeout(() => this.onservicecallback(
          JSON.stringify(reply)), 0);
      }
      cancel() {}
    };
    global.__lunaCalls = [];
    delete require.cache[require.resolve(
      '../../webos/js/media-subtitles.js')];
    const Media = require('../../webos/js/media-subtitles.js');
    assert.deepEqual(Media.parseSourceInfo(
      { sourceInfo: { subtitles: [{ id: 5, lang: 'eng' }] } })
      .map((t) => [t.lunaIndex, t.language]), [[5, 'eng']]);
    const video = { mediaId: 'media-1' };
    let found = null;
    const tracks = await Media.discover(video, (t) => { found = t; });
    assert.equal(tracks.length, 2);
    assert.equal(found[1].language, 'eng');
    assert.equal(await Media.select(video, 1), true);
    const calls = global.__lunaCalls.map((c) => c[0]);
    assert.ok(calls.some((u) => u.endsWith('/subscribe')));
    assert.ok(calls.some((u) => u.endsWith('/selectTrack')));
    assert.ok(calls.some((u) => u.endsWith('/setSubtitleEnable')));
    const select = global.__lunaCalls.find(
      (c) => c[0].endsWith('/selectTrack'))[1];
    assert.deepEqual(select,
      { mediaId: 'media-1', type: 'text', index: 1 });
    delete global.PalmServiceBridge;
    const app = read('apps/webos/js/app.js');
    assert.match(app, /KanalistoMediaSubs\.discover/);
    assert.match(app, /KanalistoMediaSubs\.select/);
    assert.match(app, /luna_failed/);
    assert.match(app, /cached\.indexOf\('-->'\)<0/);
    assert.match(read('apps/webos/index.html'),
      /media-subtitles\.js/);
  });

test('0.6.48 demux: video payload 0xA3 bytes cannot skip subtitles',
  async () => {
    /* Real clusters: Position/PrevSize elements + a video block
       whose payload is full of 0xA3 bytes that 0.6.47 resync
       mistook for SimpleBlocks, jumping past the subtitle. */
    const buf0 = buildMkv(true);
    const job = new PlaylistJob({});
    job.credentials = { providerBase: 'http://provider.example',
      username: 'demo-user', password: 'demo-pass' };
    job.fetchRange = async (url, start, end) => ({
      buffer: buf0.slice(start, end + 1), total: buf0.length });
    const en = await job.getEmbeddedSubtitleText(
      '/movie/{username}/{password}/7.mkv', 3, 1, 120);
    assert.match(en.vtt, /Hello world/);
    assert.equal(en.diagnostics.clusterFallback, true);
    /* Direct scan: aligned cluster with junk-filled video block. */
    const junk = Buffer.alloc(4096, 0xa3);
    const cluster = el('1F43B675', Buffer.concat([
      uintEl('E7', 0), uintEl('A7', 12345), uintEl('AB', 999),
      block(1, 0, junk),
      block(3, 1500, zlib.deflateSync(Buffer.from('Hello world'))),
    ]));
    const ctx = { track: { number: 3, compressed: true },
      codec: 'srt', timestampScale: 1000000, clusterTime: 0,
      trackNumbers: [1, 2, 3], aligned: true };
    const cues = mkv.scanBlocks(cluster, ctx);
    assert.equal(cues.length, 1);
    assert.equal(cues[0].text, 'Hello world');
    assert.equal(cues[0].startMs, 1500);
  });
