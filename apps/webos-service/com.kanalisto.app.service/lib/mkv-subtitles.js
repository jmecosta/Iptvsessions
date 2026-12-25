'use strict';
/* Embedded MKV subtitle demux on the TV (single responsibility).
   webOS TV web apps never see embedded subtitle tracks:
   video.textTracks stays empty for MKV/TS files and LG documents
   only external WebVTT as supported. So the service reads the
   Matroska index itself (SeekHead/Info/Tracks/Cues) over HTTP
   Range requests, fetches only the subtitle blocks the cues point
   at, and converts SRT/ASS/SSA/WebVTT payloads to WebVTT for a
   Blob <track>. Video bytes are never downloaded wholesale and
   nothing leaves the TV. Image subtitles (PGS/VobSub) cannot be
   rendered as text and are not listed. */
var zlib = require('zlib');
var subtitleLib = require('./subtitles');

var ID = {
  segment: 0x18538067, seekHead: 0x114d9b74, seek: 0x4d80,
  seekId: 0x53ab, seekPos: 0x53ac, info: 0x1549a966,
  timestampScale: 0x2ad7b1, tracks: 0x1654ae6b, trackEntry: 0xae,
  trackNumber: 0xd7, trackType: 0x83, codecId: 0x86,
  language: 0x22b59c, languageIetf: 0x22b59d, name: 0x536e,
  flagDefault: 0x88, flagForced: 0x55aa, codecPrivate: 0x63a2,
  contentEncodings: 0x6d80, contentEncoding: 0x6240,
  contentCompression: 0x5034, contentCompAlgo: 0x4254,
  cluster: 0x1f43b675, timestamp: 0xe7, simpleBlock: 0xa3,
  blockGroup: 0xa0, block: 0xa1, blockDuration: 0x9b,
  cues: 0x1c53bb6b, cuePoint: 0xbb, cueTime: 0xb3,
  cueTrackPositions: 0xb7, cueTrack: 0xf7,
  cueClusterPos: 0xf1, cueRelativePos: 0xf0
};
var TEXT_CODECS = {
  'S_TEXT/UTF8': 'srt', 'S_TEXT/ASS': 'ass', 'S_TEXT/SSA': 'ass',
  'S_TEXT/WEBVTT': 'vtt'
};

function vintLength(first) {
  for (var i = 0; i < 8; i++) if (first & (0x80 >> i)) return i + 1;
  return 0;
}
/* One EBML element header at offset. IDs keep their marker bits,
   sizes strip them; all-ones size means unknown (Segment/Cluster). */
function readElement(buf, offset, end) {
  if (offset >= end || offset >= buf.length) return null;
  var idLen = vintLength(buf[offset]);
  if (!idLen || offset + idLen > buf.length) return null;
  var id = 0;
  for (var i = 0; i < idLen; i++) id = id * 256 + buf[offset + i];
  var sizeAt = offset + idLen;
  if (sizeAt >= buf.length) return null;
  var sizeLen = vintLength(buf[sizeAt]);
  if (!sizeLen || sizeAt + sizeLen > buf.length) return null;
  var size = buf[sizeAt] & (0xff >> sizeLen);
  var unknown = size === (0xff >> sizeLen);
  for (var j = 1; j < sizeLen; j++) {
    size = size * 256 + buf[sizeAt + j];
    if (buf[sizeAt + j] !== 0xff) unknown = false;
  }
  var dataStart = sizeAt + sizeLen;
  return { id: id, size: unknown ? -1 : size, unknown: unknown,
    start: offset, dataStart: dataStart,
    dataEnd: unknown ? end : dataStart + size };
}
function eachChild(buf, start, end, fn) {
  var at = start;
  end = Math.min(end, buf.length);
  while (at < end) {
    var el = readElement(buf, at, end);
    if (!el || el.dataStart > end) break;
    if (fn(el) === false) break;
    if (el.unknown) break;
    at = el.dataEnd;
    if (at <= el.start) break;
  }
  return at;
}
function uintOf(buf, el) {
  var v = 0, end = Math.min(el.dataEnd, buf.length);
  for (var i = el.dataStart; i < end; i++) v = v * 256 + buf[i];
  return v;
}
function textOf(buf, el) {
  return buf.slice(el.dataStart, Math.min(el.dataEnd, buf.length))
    .toString('utf8').replace(/\0+$/, '').trim();
}

function parseSeekHead(buf, el, segmentStart) {
  var seek = {};
  eachChild(buf, el.dataStart, el.dataEnd, function (entry) {
    if (entry.id !== ID.seek) return;
    var id = null, pos = null;
    eachChild(buf, entry.dataStart, entry.dataEnd, function (f) {
      if (f.id === ID.seekId) {
        id = 0;
        for (var i = f.dataStart; i < Math.min(f.dataEnd, buf.length); i++)
          id = id * 256 + buf[i];
      } else if (f.id === ID.seekPos) pos = uintOf(buf, f);
    });
    if (id !== null && pos !== null) seek[id] = segmentStart + pos;
  });
  return seek;
}
function parseInfo(buf, el) {
  var scale = 1000000;
  eachChild(buf, el.dataStart, el.dataEnd, function (f) {
    if (f.id === ID.timestampScale) scale = uintOf(buf, f) || scale;
  });
  return { timestampScale: scale };
}
function parseTrackEntry(buf, el) {
  var t = { number: 0, type: 0, codec: '', language: '', name: '',
    isDefault: false, forced: false, compressed: false };
  eachChild(buf, el.dataStart, el.dataEnd, function (f) {
    if (f.id === ID.trackNumber) t.number = uintOf(buf, f);
    else if (f.id === ID.trackType) t.type = uintOf(buf, f);
    else if (f.id === ID.codecId) t.codec = textOf(buf, f);
    else if (f.id === ID.languageIetf) t.language = textOf(buf, f);
    else if (f.id === ID.language && !t.language)
      t.language = textOf(buf, f);
    else if (f.id === ID.name) t.name = textOf(buf, f);
    else if (f.id === ID.flagDefault) t.isDefault = !!uintOf(buf, f);
    else if (f.id === ID.flagForced) t.forced = !!uintOf(buf, f);
    else if (f.id === ID.contentEncodings) {
      eachChild(buf, f.dataStart, f.dataEnd, function (enc) {
        if (enc.id !== ID.contentEncoding) return;
        eachChild(buf, enc.dataStart, enc.dataEnd, function (c) {
          if (c.id !== ID.contentCompression) return;
          eachChild(buf, c.dataStart, c.dataEnd, function (a) {
            if (a.id === ID.contentCompAlgo && uintOf(buf, a) === 0)
              t.compressed = true; /* zlib */
          });
        });
      });
    }
  });
  return t;
}
function parseTracks(buf, el) {
  var tracks = [];
  eachChild(buf, el.dataStart, el.dataEnd, function (entry) {
    if (entry.id === ID.trackEntry) tracks.push(parseTrackEntry(buf, entry));
  });
  return tracks;
}
/* Parse the file head (first range chunk). Tracks/Info may already
   be inside it; SeekHead positions let the caller fetch whatever
   is missing (Cues usually sit at the end of the file). */
function parseHead(buf) {
  var out = { segmentStart: -1, seek: {}, info: null, tracks: null,
    firstCluster: -1, firstClusterTime: null,
    tracksComplete: false, infoComplete: false };
  var at = 0;
  /* EBML header element first. */
  var head = readElement(buf, 0, buf.length);
  if (!head) return out;
  at = head.unknown ? buf.length : head.dataEnd;
  var seg = readElement(buf, at, buf.length);
  if (!seg || seg.id !== ID.segment) return out;
  out.segmentStart = seg.dataStart;
  eachChild(buf, seg.dataStart, buf.length, function (el) {
    if (el.id === ID.seekHead)
      out.seek = parseSeekHead(buf, el, seg.dataStart);
    else if (el.id === ID.info) {
      out.info = parseInfo(buf, el);
      out.infoComplete = el.dataEnd <= buf.length;
    } else if (el.id === ID.tracks) {
      out.tracks = parseTracks(buf, el);
      out.tracksComplete = el.dataEnd <= buf.length;
    } else if (el.id === ID.cluster) {
      out.firstCluster = el.start;
      /* First cluster timestamp = timeline origin the player maps
         to currentTime 0 (broadcast remuxes start at 1h). */
      eachChild(buf, el.dataStart,
        Math.min(el.dataEnd, buf.length), function (f) {
          if (f.id === ID.timestamp) {
            out.firstClusterTime = uintOf(buf, f); return false;
          }
          return false;
        });
      return false;
    }
    if (el.dataEnd > buf.length) return false;
  });
  return out;
}
/* Parse a standalone element fetched by range (Tracks/Info/Cues
   located via SeekHead): buffer starts at the element header. */
function parseElementAt(buf, wantedId) {
  var el = readElement(buf, 0, buf.length);
  if (!el || el.id !== wantedId) return null;
  if (wantedId === ID.tracks) return parseTracks(buf, el);
  if (wantedId === ID.info) return parseInfo(buf, el);
  if (wantedId === ID.cues) return parseCues(buf, el);
  return null;
}
function parseCues(buf, el) {
  var cues = [];
  eachChild(buf, el.dataStart, el.dataEnd, function (point) {
    if (point.id !== ID.cuePoint) return;
    /* CueTime may come after CueTrackPositions: collect first. */
    var time = 0, positions = [];
    eachChild(buf, point.dataStart, point.dataEnd, function (f) {
      if (f.id === ID.cueTime) time = uintOf(buf, f);
      else if (f.id === ID.cueTrackPositions) {
        var c = { time: 0, track: 0, clusterPos: -1, relativePos: -1 };
        eachChild(buf, f.dataStart, f.dataEnd, function (g) {
          if (g.id === ID.cueTrack) c.track = uintOf(buf, g);
          else if (g.id === ID.cueClusterPos) c.clusterPos = uintOf(buf, g);
          else if (g.id === ID.cueRelativePos)
            c.relativePos = uintOf(buf, g);
        });
        positions.push(c);
      }
    });
    positions.forEach(function (c) { c.time = time; cues.push(c); });
  });
  return cues;
}

function cleanAssText(raw) {
  var parts = String(raw || '').split(',');
  /* Dialogue payload: ReadOrder,Layer,Style,Name,MarginL,MarginR,
     MarginV,Effect,Text — text may itself contain commas. */
  var text = parts.length > 8 ? parts.slice(8).join(',') : raw;
  return String(text || '')
    .replace(/\{[^}]*\}/g, '')
    .replace(/\\N/g, '\n').replace(/\\n/g, '\n')
    .replace(/\\h/g, ' ').trim();
}
function cleanCueText(raw, codec) {
  var text = codec === 'ass' ? cleanAssText(raw)
    : String(raw || '').replace(/\{\\[^}]*\}/g, '').trim();
  if (codec === 'vtt') {
    /* Embedded WebVTT payloads may carry a cue-settings line. */
    text = text.replace(/^[^\n]*-->[^\n]*\n/, '').trim();
  }
  return text;
}
/* Block/SimpleBlock payload frames, honouring lacing. */
function blockFrames(buf, start, end) {
  if (start >= end) return null;
  var trackLen = vintLength(buf[start]);
  if (!trackLen || start + trackLen + 3 > end) return null;
  var track = buf[start] & (0xff >> trackLen);
  for (var i = 1; i < trackLen; i++) track = track * 256 + buf[start + i];
  var timecode = buf.readInt16BE(start + trackLen);
  var flags = buf[start + trackLen + 2];
  var at = start + trackLen + 3;
  var lacing = (flags >> 1) & 0x3;
  if (!lacing) return { track: track, timecode: timecode,
    frames: [buf.slice(at, end)] };
  if (at >= end) return null;
  var count = buf[at++] + 1, sizes = [], j;
  if (lacing === 1) { /* Xiph */
    for (j = 0; j < count - 1; j++) {
      var s = 0;
      while (at < end) { var b = buf[at++]; s += b; if (b < 255) break; }
      sizes.push(s);
    }
  } else if (lacing === 3) { /* EBML */
    var first = readElement(buf, at, end);
    if (!first) return null;
    var prev = first.size;
    sizes.push(prev);
    at = first.dataStart;
    for (j = 1; j < count - 1; j++) {
      var el = readElement(buf, at, end);
      if (!el) return null;
      var raw = el.size, bits = (el.dataStart - at) * 7;
      var delta = raw - (Math.pow(2, bits - 1) - 1);
      prev += delta;
      sizes.push(prev);
      at = el.dataStart;
    }
  } else { /* fixed */
    var each = Math.floor((end - at) / count);
    for (j = 0; j < count - 1; j++) sizes.push(each);
  }
  var frames = [], pos = at;
  sizes.forEach(function (s) {
    frames.push(buf.slice(pos, Math.min(pos + s, end)));
    pos += s;
  });
  frames.push(buf.slice(pos, end));
  return { track: track, timecode: timecode, frames: frames };
}
function cueFromBlock(buf, start, end, ctx, durationTicks) {
  var block = blockFrames(buf, start, end);
  if (!block || block.track !== ctx.track.number) return null;
  var texts = [];
  block.frames.forEach(function (frame) {
    var payload = frame;
    if (ctx.track.compressed) {
      try { payload = zlib.inflateSync(frame); }
      catch (e) { return; }
    }
    var text = cleanCueText(payload.toString('utf8'), ctx.codec);
    if (text) texts.push(text);
  });
  if (!texts.length) return null;
  /* A cue-anchored range starts at a block whose absolute time
     the cue index already gave us: anchor on it and derive the
     cluster base for the blocks that follow in the range. */
  var startTicks;
  if (ctx.anchorTime !== undefined && ctx.anchorTime !== null &&
      !ctx.anchored) {
    startTicks = ctx.anchorTime;
    ctx.clusterTime = ctx.anchorTime - block.timecode;
    ctx.anchored = true;
  } else startTicks = ctx.clusterTime + block.timecode;
  var startMs = Math.round(startTicks *
    ctx.timestampScale / 1000000);
  var durMs = durationTicks
    ? Math.round(durationTicks * ctx.timestampScale / 1000000) : 0;
  return { startMs: Math.max(0, startMs),
    endMs: durMs ? startMs + durMs : 0, text: texts.join('\n') };
}
/* Scan a buffer for subtitle cues (0.6.48 rewrite).
   0.6.47 resynced byte-by-byte through EVERY unknown element:
   inside a real cluster that means scanning video payload, where
   a random 0xA3 byte parses as a SimpleBlock with a huge size and
   the walk jumps megabytes past the real subtitle blocks — tracks
   found, cues 0. Now: aligned walking trusts element sizes and
   skips unknown elements (Position/PrevSize/...) by size; resync
   (range landed mid-element) only accepts candidates that
   validate — block track is a real track, size sane, and a
   subtitle candidate must decode to mostly-printable text.
   ctx: {track, codec, timestampScale, clusterTime, anchorTime,
   trackNumbers:[...], aligned:bool}. Sets ctx.incompleteAt to
   the buffer offset of the first element truncated by the range
   end, so a streaming caller can refetch from exactly there. */
function printableRatio(text) {
  if (!text) return 0;
  var good = 0;
  for (var i = 0; i < text.length; i++) {
    var c = text.charCodeAt(i);
    if (c === 10 || c === 13 || c === 9 || (c >= 32 && c !== 0xfffd))
      good++;
  }
  return good / text.length;
}
function scanBlocks(buf, ctx) {
  var cues = [];
  var knownTracks = {};
  (ctx.trackNumbers || [ctx.track.number]).forEach(function (n) {
    knownTracks[n] = 1;
  });
  knownTracks[ctx.track.number] = 1;
  ctx.incompleteAt = -1;
  function markIncomplete(at) {
    if (ctx.incompleteAt < 0 || at < ctx.incompleteAt)
      ctx.incompleteAt = at;
  }
  function blockInfo(start, end) {
    var block = blockFrames(buf, start, end);
    if (!block || !knownTracks[block.track]) return null;
    return block;
  }
  /* A resync candidate must prove itself: real track, sane size,
     and subtitle payloads are small printable text. */
  function validResync(el) {
    if (el.id === ID.cluster)
      return el.unknown || el.size > 16;
    if (el.id === ID.timestamp)
      return !el.unknown && el.size >= 1 && el.size <= 8 &&
        el.dataEnd <= buf.length;
    if (el.id === ID.simpleBlock) {
      if (el.unknown || el.size < 4 || el.size > 16 * 1024 * 1024 ||
          el.dataEnd > buf.length) return false;
      var block = blockInfo(el.dataStart, el.dataEnd);
      if (!block) return false;
      if (block.track !== ctx.track.number) return true;
      if (el.size > 16384) return false;
      var cue = cueFromBlock(buf, el.dataStart, el.dataEnd, ctx, 0);
      return !!cue && printableRatio(cue.text) > 0.9;
    }
    if (el.id === ID.blockGroup) {
      if (el.unknown || el.size < 8 || el.size > 1024 * 1024 ||
          el.dataEnd > buf.length) return false;
      var ok = false;
      eachChild(buf, el.dataStart, el.dataEnd, function (f) {
        if (f.id === ID.block && blockInfo(f.dataStart,
            Math.min(f.dataEnd, buf.length))) ok = true;
      });
      return ok;
    }
    return false;
  }
  function handle(el) {
    if (el.id === ID.cluster) {
      walk(el.dataStart, Math.min(el.dataEnd, buf.length), true);
    } else if (el.id === ID.timestamp) {
      if (el.size >= 1 && el.size <= 8) {
        ctx.clusterTime = uintOf(buf, el);
        ctx.anchored = true;
      }
    } else if (el.id === ID.simpleBlock) {
      var cue = cueFromBlock(buf, el.dataStart,
        Math.min(el.dataEnd, buf.length), ctx, 0);
      if (cue && printableRatio(cue.text) > 0.85) cues.push(cue);
    } else if (el.id === ID.blockGroup) {
      var blockEl = null, duration = 0;
      eachChild(buf, el.dataStart, el.dataEnd, function (f) {
        if (f.id === ID.block) blockEl = f;
        else if (f.id === ID.blockDuration) duration = uintOf(buf, f);
      });
      if (blockEl) {
        var c2 = cueFromBlock(buf, blockEl.dataStart,
          Math.min(blockEl.dataEnd, buf.length), ctx, duration);
        if (c2 && printableRatio(c2.text) > 0.85) cues.push(c2);
      }
    }
  }
  function plausible(el, at) {
    if (vintLength(buf[at]) > 4) return false;
    if (el.unknown)
      return el.id === ID.cluster || el.id === ID.segment;
    return el.size >= 0 && el.size <= 512 * 1024 * 1024;
  }
  function walk(start, end, aligned) {
    var at = start;
    end = Math.min(end, buf.length);
    while (at < end) {
      var el = readElement(buf, at, end);
      if (!el || el.dataStart > end) {
        if (aligned && at > start) { markIncomplete(at); return; }
        aligned = false; at += 1; continue;
      }
      if (aligned) {
        if (!plausible(el, at)) { aligned = false; at += 1; continue; }
        if (!el.unknown && el.dataEnd > buf.length) {
          /* Truncated by the range end: a subtitle block cut in
             half still parses, anything else is refetched whole
             by the streaming caller from incompleteAt. */
          if (el.id === ID.simpleBlock || el.id === ID.blockGroup)
            handle(el);
          markIncomplete(el.start);
          return;
        }
        handle(el);
        if (el.unknown) return;
        at = el.dataEnd;
        if (at <= el.start) return;
      } else {
        if (!validResync(el)) { at += 1; continue; }
        handle(el);
        if (el.unknown) return;
        at = el.dataEnd;
        aligned = true;
        if (at <= el.start) return;
      }
    }
  }
  walk(0, buf.length, ctx.aligned !== false);
  return cues;
}
function vttTime(ms) {
  ms = Math.max(0, Math.round(ms));
  var h = Math.floor(ms / 3600000), m = Math.floor(ms % 3600000 / 60000),
    s = Math.floor(ms % 60000 / 1000), milli = ms % 1000;
  function pad(n, w) {
    var out = String(n);
    while (out.length < w) out = '0' + out;
    return out;
  }
  return pad(h, 2) + ':' + pad(m, 2) + ':' + pad(s, 2) + '.' +
    pad(milli, 3);
}
function cuesToVtt(cues, offsetMs) {
  var offset = offsetMs || 0;
  var sorted = (cues || []).map(function (c) {
    return { startMs: Math.max(0, c.startMs - offset),
      endMs: c.endMs ? Math.max(0, c.endMs - offset) : 0,
      text: c.text };
  }).filter(function (c) { return c.text; })
    .sort(function (a, b) { return a.startMs - b.startMs; });
  var seen = {}, out = [];
  sorted.forEach(function (cue, i) {
    var key = cue.startMs + '|' + cue.text;
    if (seen[key]) return;
    seen[key] = 1;
    var end = cue.endMs;
    if (!end || end <= cue.startMs) {
      var next = sorted[i + 1];
      end = next && next.startMs > cue.startMs
        ? Math.min(next.startMs, cue.startMs + 7000)
        : cue.startMs + 3000;
    }
    out.push(vttTime(cue.startMs) + ' --> ' + vttTime(end) + '\n' +
      cue.text);
  });
  return 'WEBVTT\n\n' + out.join('\n\n') + '\n';
}
function textTracks(tracks) {
  return (tracks || []).filter(function (t) {
    return t.type === 0x11 && TEXT_CODECS[t.codec];
  }).map(function (t) {
    var language = subtitleLib.langOf(t.language || t.name);
    return { number: t.number, codec: TEXT_CODECS[t.codec],
      language: language,
      label: t.name || subtitleLib.labelOf(language, t.language),
      isDefault: t.isDefault, forced: t.forced,
      compressed: t.compressed };
  });
}

module.exports = { ID: ID, TEXT_CODECS: TEXT_CODECS,
  readElement: readElement, parseHead: parseHead,
  parseElementAt: parseElementAt, parseCues: parseCues,
  scanBlocks: scanBlocks, cuesToVtt: cuesToVtt,
  textTracks: textTracks, cleanAssText: cleanAssText };
