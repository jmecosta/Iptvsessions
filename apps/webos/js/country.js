/* Country detection for IPTV catalogues (single responsibility).
   Providers prefix groups/channels like "FI: ...", "|UK| ...",
   "[PT] ...", "US - ..." or use full names ("Finland", "Suomi").
   Shared verbatim: TV apps, PWA, webOS service, backend. */
(function (global) {
  'use strict';
  var NAMES = {
    FI:'Finland',SE:'Sweden',NO:'Norway',DK:'Denmark',IS:'Iceland',EE:'Estonia',
    GB:'United Kingdom',IE:'Ireland',US:'United States',CA:'Canada',AU:'Australia',
    NZ:'New Zealand',PT:'Portugal',ES:'Spain',FR:'France',DE:'Germany',IT:'Italy',
    NL:'Netherlands',BE:'Belgium',CH:'Switzerland',AT:'Austria',PL:'Poland',
    CZ:'Czechia',SK:'Slovakia',HU:'Hungary',RO:'Romania',BG:'Bulgaria',GR:'Greece',
    HR:'Croatia',RS:'Serbia',BA:'Bosnia',SI:'Slovenia',AL:'Albania',MK:'North Macedonia',
    ME:'Montenegro',XK:'Kosovo',TR:'Turkey',RU:'Russia',UA:'Ukraine',BY:'Belarus',
    LT:'Lithuania',LV:'Latvia',BR:'Brazil',MX:'Mexico',AR:'Argentina',CL:'Chile',
    CO:'Colombia',PE:'Peru',IN:'India',PK:'Pakistan',BD:'Bangladesh',LK:'Sri Lanka',
    CN:'China',JP:'Japan',KR:'South Korea',TH:'Thailand',VN:'Vietnam',ID:'Indonesia',
    MY:'Malaysia',PH:'Philippines',SG:'Singapore',HK:'Hong Kong',TW:'Taiwan',
    AE:'UAE',SA:'Saudi Arabia',QA:'Qatar',KW:'Kuwait',EG:'Egypt',MA:'Morocco',
    DZ:'Algeria',TN:'Tunisia',ZA:'South Africa',NG:'Nigeria',KE:'Kenya',IL:'Israel',
    IR:'Iran',IQ:'Iraq',AF:'Afghanistan',NP:'Nepal',MM:'Myanmar',KH:'Cambodia',
    LU:'Luxembourg',MT:'Malta',CY:'Cyprus',MD:'Moldova',GE:'Georgia',AM:'Armenia',
    AZ:'Azerbaijan',KZ:'Kazakhstan',UZ:'Uzbekistan'
  };
  var ALIASES = { UK:'GB', USA:'US', ENGLAND:'GB', SCOTLAND:'GB', WALES:'GB',
    SUOMI:'FI', SVERIGE:'SE', NORGE:'NO', DANMARK:'DK', EESTI:'EE',
    DEUTSCHLAND:'DE', ESPANA:'ES', ITALIA:'IT', PORTUGAL:'PT', FRANCE:'FR',
    NEDERLAND:'NL', POLSKA:'PL', CESKO:'CZ', MAGYARORSZAG:'HU',
    HRVATSKA:'HR', SRBIJA:'RS', TURKIYE:'TR', LIETUVA:'LT', LATVIJA:'LV',
    BRASIL:'BR', HOLLAND:'NL', BRITAIN:'GB', AMERICA:'US' };
  Object.keys(NAMES).forEach(function (code) {
    ALIASES[NAMES[code].toUpperCase().replace(/[^A-Z]/g, '')] = code;
  });
  function fold(s) {
    s = String(s || '');
    if (s.normalize) s = s.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    return s.toUpperCase();
  }
  function flag(code) {
    if (!code || code.length !== 2) return '\uD83C\uDF10';
    return String.fromCodePoint(0x1F1E6 + code.charCodeAt(0) - 65,
      0x1F1E6 + code.charCodeAt(1) - 65);
  }
  /* Flag emoji support (0.6.24): LG webOS / Windows fonts render
     regional-indicator pairs as tofu boxes or bare letters. Canvas
     measure: a real flag is ONE glyph wide; unsupported pairs
     measure ~2x a single regional indicator. Cached; no DOM
     (backend/service/tests) assumes supported. */
  var flagSupport = null;
  function supportsFlagEmoji() {
    if (flagSupport !== null) return flagSupport;
    flagSupport = true;
    try {
      if (typeof document === 'undefined' || !document.createElement) {
        return flagSupport;
      }
      var ctx = document.createElement('canvas').getContext('2d');
      if (!ctx || !ctx.measureText) return flagSupport;
      ctx.font = '32px sans-serif';
      var pair = ctx.measureText(flag('PT')).width;
      var single = ctx.measureText(
        String.fromCodePoint(0x1F1F5)).width;
      if (pair > 0 && single > 0) flagSupport = pair < single * 1.5;
    } catch (e) { flagSupport = false; }
    return flagSupport;
  }
  /* Flag when it renders, plain code when it would be tofu —
     callers wrap the code in their badge styling. */
  function flagOrCode(code) {
    if (!code || code.length !== 2 || code === 'OTHER') return 'ALL';
    return supportsFlagEmoji() ? flag(code) : code;
  }
  function fromToken(token) {
    if (!token) return null;
    var t = fold(token).replace(/[^A-Z]/g, '');
    if (ALIASES[t]) return ALIASES[t];
    if (t.length === 2 && NAMES[t]) return t;
    return null;
  }
  /* Detect from one label: leading bracket/pipe/code prefix, or a
     country name/code as the first word(s). */
  function detectIn(text) {
    var s = String(text || '').trim();
    if (!s) return null;
    var m = /^[\[|({]\s*([A-Za-z]{2,3})\s*[\]|)}]/.exec(s);
    if (m && fromToken(m[1])) return fromToken(m[1]);
    m = /^([A-Za-z]{2,3})\s*(?:[:\-–—|/])/.exec(s);
    if (m && fromToken(m[1])) return fromToken(m[1]);
    var words = fold(s).split(/[^A-Z]+/).filter(Boolean);
    for (var n = Math.min(3, words.length); n >= 1; n--) {
      var code = fromToken(words.slice(0, n).join(''));
      if (code && (n > 1 || words[0].length >= 3 || /^[A-Z]{2}\b/.test(fold(s)))) return code;
    }
    return null;
  }
  function detect(channel) {
    if (!channel) return null;
    if (channel.country && NAMES[channel.country]) return channel.country;
    return detectIn(channel.group) || detectIn(channel.name) || null;
  }
  function annotate(channel) {
    var code = detect(channel);
    channel.country = code || '';
    channel.countryName = code ? NAMES[code] : 'Other';
    channel.flag = flag(code);
    return channel;
  }
  function summarize(channels) {
    var counts = {};
    (channels || []).forEach(function (c) {
      var code = detect(c) || 'OTHER';
      counts[code] = (counts[code] || 0) + 1;
    });
    return Object.keys(counts).map(function (code) {
      return { code: code, name: code === 'OTHER' ? 'Other' : NAMES[code],
        flag: flag(code === 'OTHER' ? null : code), count: counts[code] };
    }).sort(function (a, b) {
      if (a.code === 'OTHER') return 1;
      if (b.code === 'OTHER') return -1;
      return b.count - a.count || a.name.localeCompare(b.name);
    });
  }
  var api = { NAMES: NAMES, flag: flag, supportsFlagEmoji: supportsFlagEmoji,
    flagOrCode: flagOrCode, detect: detect, detectIn: detectIn,
    annotate: annotate, summarize: summarize };
  global.KanalistoCountry = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
