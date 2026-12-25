/* Kanalisto subtitles (pure): language normalisation + preference.
   Default preference is Portuguese, then English; a language the
   user picks in the picker becomes the stored preference, Off
   stays off. Embedded (textTracks) and external (sidecar) tracks
   share this shape: {language,label,external?,track?,urlTemplate?}.
   Cue parsing/rendering is ours (0.6.46): webOS Starfish may
   detect a track and report it showing yet paint no cues over
   the hardware video plane, so app.js draws cues itself. */
(function (global) {
  'use strict';
  var LABELS = { pt: 'Portuguese', en: 'English', es: 'Spanish',
    fr: 'French', de: 'German', it: 'Italian', nl: 'Dutch',
    fi: 'Finnish', sv: 'Swedish', da: 'Danish', no: 'Norwegian' };
  function langOf(raw) {
    var s = String(raw || '').toLowerCase().trim();
    if (/^(pt|por|portuguese|portugues|português|portugu)/.test(s)) return 'pt';
    if (/^(en|eng|english)/.test(s)) return 'en';
    if (/^(es|spa|spanish)/.test(s)) return 'es';
    if (/^(fr|fra|fre|french)/.test(s)) return 'fr';
    if (/^(de|deu|ger|german)/.test(s)) return 'de';
    if (/^(it|ita|italian)/.test(s)) return 'it';
    var m = /^([a-z]{2,3})(?:[-_ ]|$)/.exec(s);
    return m ? m[1].slice(0, 2) : '';
  }
  function labelOf(t) {
    var lang = langOf(t && (t.language || t.label));
    var label = String((t && t.label) || '').trim();
    /* Bare codes ("pt", "por") and generic labels ("Subs 1") read
       as the language name; descriptive labels are kept. */
    if (!label || /^[a-z]{2,3}([-_][a-z]{2})?$/i.test(label) ||
        /^subs?\s*\d*$/i.test(label))
      return LABELS[lang] || (lang ? lang.toUpperCase() : 'Subtitles');
    return label;
  }
  /* PT first, EN second, then the rest A-Z by label. */
  function rank(t) {
    var lang = langOf(t && (t.language || t.label));
    return lang === 'pt' ? 0 : lang === 'en' ? 1 : 2;
  }
  function sortTracks(tracks) {
    return (tracks || []).slice().sort(function (a, b) {
      return rank(a) - rank(b) ||
        (labelOf(a) < labelOf(b) ? -1 : labelOf(a) > labelOf(b) ? 1 : 0);
    });
  }
  /* Stored preference wins, then PT, then EN. 'off' means off.
     No PT/EN and no stored pick: nothing forced on. */
  function pickPreferred(tracks, pref) {
    var list = tracks || [];
    if (!list.length || pref === 'off') return null;
    var order = [];
    if (pref) order.push(langOf(pref));
    ['pt', 'en'].forEach(function (l) {
      if (order.indexOf(l) < 0) order.push(l); });
    for (var i = 0; i < order.length; i++) {
      for (var j = 0; j < list.length; j++) {
        if (langOf(list[j].language || list[j].label) === order[i])
          return list[j];
      }
    }
    return null;
  }

  function cleanCueText(raw) {
    return String(raw || '')
      .replace(/<[^>]*>/g, '')
      .replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&')
      .replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
      .replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'")
      .replace(/[ \t]+\n/g, '\n').trim();
  }
  function cueTime(raw) {
    var m = /(?:(\d+):)?(\d{1,2}):(\d{2})[.,](\d{1,3})/.exec(
      String(raw || ''));
    if (!m) return null;
    return (+(m[1] || 0)) * 3600 + (+m[2]) * 60 + (+m[3]) +
      (+((m[4] + '000').slice(0, 3))) / 1000;
  }
  /* WebVTT (and SRT, just in case) -> [{start,end,text}] sorted. */
  function parseCues(text) {
    var blocks = String(text || '').replace(/^\uFEFF/, '')
      .replace(/\r\n?/g, '\n').split(/\n{2,}/), cues = [];
    blocks.forEach(function (block) {
      var lines = block.split('\n'), at = -1;
      for (var i = 0; i < lines.length; i++)
        if (lines[i].indexOf('-->') >= 0) { at = i; break; }
      if (at < 0) return;
      var parts = lines[at].split('-->');
      var start = cueTime(parts[0]), end = cueTime(parts[1]);
      var body = cleanCueText(lines.slice(at + 1).join('\n'));
      if (start !== null && end !== null && end > start && body)
        cues.push({ start: start, end: end, text: body });
    });
    return cues.sort(function (a, b) { return a.start - b.start; });
  }
  function cuesAt(cues, time) {
    var t = +time || 0, out = [];
    (cues || []).forEach(function (c) {
      if (t >= c.start && t < c.end) out.push(c.text); });
    return out;
  }
  function formatClock(sec) {
    sec = Math.max(0, Math.round(+sec || 0));
    var h = Math.floor(sec / 3600), m = Math.floor(sec % 3600 / 60),
      s = sec % 60;
    return (h ? h + ':' : '') + (m < 10 && h ? '0' : '') + m + ':' +
      (s < 10 ? '0' : '') + s;
  }
  /* Diagnostics Jorge can photograph: how many cues, first/last,
     whether one is active at the playhead, nearest cue distance.
     This separates renderer failure (test cue invisible) from
     demux/timing failure (0 cues, or nearest far from playhead). */
  function cueStats(cues, time) {
    var list = cues || [], t = +time || 0, active = 0, nearest = null;
    list.forEach(function (c) {
      if (t >= c.start && t < c.end) active++;
      var d = t < c.start ? c.start - t : t >= c.end ? t - c.end : 0;
      if (nearest === null || d < nearest) nearest = d;
    });
    return { count: list.length,
      first: list.length ? list[0].start : null,
      last: list.length ? list[list.length - 1].end : null,
      active: active, nearest: nearest, time: t };
  }
  var api = { langOf: langOf, labelOf: labelOf, sortTracks: sortTracks,
    pickPreferred: pickPreferred, LABELS: LABELS,
    cleanCueText: cleanCueText, parseCues: parseCues, cuesAt: cuesAt,
    cueStats: cueStats, formatClock: formatClock };
  global.KanalistoSubtitles = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
