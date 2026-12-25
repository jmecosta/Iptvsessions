/* Kanalisto subtitles (pure): language normalisation + preference.
   Default preference is Portuguese, then English; a language the
   user picks in the picker becomes the stored preference, Off
   stays off. Embedded (textTracks) and external (sidecar) tracks
   share this shape: {language,label,external?,track?,urlTemplate?}. */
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
  var api = { langOf: langOf, labelOf: labelOf, sortTracks: sortTracks,
    pickPreferred: pickPreferred, LABELS: LABELS };
  global.KanalistoSubtitles = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
