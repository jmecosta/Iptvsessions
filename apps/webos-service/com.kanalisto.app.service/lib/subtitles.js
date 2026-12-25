'use strict';
/* External subtitle tracks on the TV (single responsibility).
   Xtream panels expose sidecar subtitles in get_vod_info /
   episode info in several shapes; normalise them to
   {language,label,urlTemplate} with credentials templated out —
   the playable URL is rebuilt on this TV only, never synced.
   SRT sidecars are converted to WebVTT here because <track>
   cannot render SRT. */
var playlist = require('./playlist');

function langOf(raw) {
  var s = String(raw || '').toLowerCase().trim();
  if (/^(pt|por|portuguese|portugues|português|portugu|pt[-_ ]?br|brazilian)/.test(s)) return 'pt';
  if (/^(en|eng|english)/.test(s)) return 'en';
  if (/^(es|spa|spanish|espanol)/.test(s)) return 'es';
  if (/^(fr|fra|fre|french)/.test(s)) return 'fr';
  if (/^(de|deu|ger|german)/.test(s)) return 'de';
  if (/^(it|ita|italian)/.test(s)) return 'it';
  var m = /^([a-z]{2,3})(?:[-_]|$)/.exec(s);
  return m ? m[1].slice(0, 2) : '';
}
var LABELS = { pt: 'Portuguese', en: 'English', es: 'Spanish',
  fr: 'French', de: 'German', it: 'Italian' };
function labelOf(language, raw) {
  return LABELS[language] || String(raw || '').trim() ||
    (language ? language.toUpperCase() : 'Subtitles');
}
function templateOf(url, creds) {
  var raw = String(url || '').trim();
  if (!raw) return '';
  var abs = playlist.absolutizeLogo(raw, creds && creds.providerBase);
  if (!abs) return '';
  var path = playlist.toPathTemplate(abs,
    creds && creds.username, creds && creds.password);
  /* Same-provider sidecars become path templates (host rebuilt on
     TV); a foreign CDN keeps its absolute URL, credentials still
     templated out. */
  var base = String((creds && creds.providerBase) || '')
    .replace(/\/+$/, '');
  if (base && abs.indexOf(base) === 0 && path) return path;
  return playlist.stripCredentials(abs,
    creds && creds.username, creds && creds.password)
    .replace(/%7Busername%7D/gi, '{username}')
    .replace(/%7Bpassword%7D/gi, '{password}');
}
/* Accepts: [{language|lang|label|name, url|file|path|src}],
   {pt: url, en: url}, ["https://.../pt.srt"], or a JSON string. */
function parseExternal(raw, creds) {
  if (typeof raw === 'string') {
    try { raw = JSON.parse(raw); } catch (e) { raw = [raw]; }
  }
  var rows = [];
  if (Array.isArray(raw)) rows = raw;
  else if (raw && typeof raw === 'object')
    rows = Object.keys(raw).map(function (k) {
      var v = raw[k];
      return typeof v === 'string' ? { language: k, url: v }
        : Object.assign({ language: k }, v);
    });
  var seen = {}, out = [];
  rows.forEach(function (r) {
    if (!r) return;
    var url = typeof r === 'string' ? r
      : (r.url || r.file || r.path || r.src || r.link || '');
    var tpl = templateOf(url, creds);
    if (!tpl || seen[tpl]) return;
    var hint = typeof r === 'string' ? '' :
      (r.language || r.lang || r.label || r.name || r.title || '');
    if (!hint) {
      var m = /[-_./](pt|por|en|eng|es|spa|fr|de|it)[-_.]/i
        .exec(String(url));
      hint = m ? m[1] : '';
    }
    var language = langOf(hint);
    seen[tpl] = 1;
    out.push({ language: language,
      label: labelOf(language, typeof r === 'string' ? '' : r.label),
      urlTemplate: tpl, external: true });
  });
  return out;
}
/* get_vod_info shapes: {info:{subtitles:[...]}}, {movie_data:{...}},
   {subtitles:[...]} depending on panel version. */
function fromVodInfo(data, creds) {
  if (!data || typeof data !== 'object') return [];
  var spots = [data.subtitles,
    data.info && data.info.subtitles,
    data.movie_data && data.movie_data.subtitles,
    data.info && data.info.subtitle,
    data.subtitle];
  var seen = {}, merged = [];
  spots.forEach(function (spot) {
    parseExternal(spot, creds).forEach(function (t) {
      if (!seen[t.urlTemplate]) {
        seen[t.urlTemplate] = 1; merged.push(t);
      }
    });
  });
  return merged;
}
function srtToVtt(text) {
  var s = String(text || '').replace(/^\ufeff/, '')
    .replace(/\r\n?/g, '\n');
  if (/^WEBVTT/.test(s)) return s;
  var cues = s.split(/\n{2,}/).map(function (block) {
    var lines = block.split('\n').filter(function (l) { return l.trim(); });
    if (lines.length && /^\d+$/.test(lines[0].trim())) lines.shift();
    if (!lines.length || lines[0].indexOf('-->') < 0) return '';
    lines[0] = lines[0].replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2')
      .replace(/\s+X1:\S+.*$/, '');
    return lines.join('\n');
  }).filter(Boolean);
  return 'WEBVTT\n\n' + cues.join('\n\n') + '\n';
}
module.exports = { parseExternal: parseExternal, fromVodInfo: fromVodInfo,
  srtToVtt: srtToVtt, langOf: langOf, labelOf: labelOf };
