/* Kanalisto poster tiles (single responsibility, shared verbatim by
   webOS / Tizen / PWA). Cinematic poster card art without copyrighted
   artwork: the user's own tvg-logo when available, otherwise a generated
   gradient + initial-letter tile (pure CSS, deterministic per title).
   Logo privacy: full logo URLs (which may reveal a provider/CDN host)
   live only on the device. The backend stores logoPathTemplate only
   (path, no host); clients reconstruct providerBase + template locally. */
(function (global) {
  'use strict';
  var PALETTES = [
    ['#7c2d12', '#dc2626'], ['#1e3a8a', '#38bdf8'], ['#14532d', '#22c55e'],
    ['#581c87', '#d946ef'], ['#713f12', '#f59e0b'], ['#134e4a', '#2dd4bf'],
    ['#500724', '#ec4899'], ['#172554', '#818cf8'], ['#3b0764', '#a78bfa'],
    ['#052e16', '#84cc16'], ['#431407', '#fb923c'], ['#082f49', '#22d3ee']
  ];
  function hash(s) {
    var h = 0, str = String(s || '');
    for (var i = 0; i < str.length; i++) h = ((h << 5) - h + str.charCodeAt(i)) | 0;
    return Math.abs(h);
  }
  function palette(name) { return PALETTES[hash(name) % PALETTES.length]; }
  function initials(name) {
    var words = String(name || '?').replace(/[^a-zA-Z0-9 ]/g, ' ').trim().split(/\s+/).filter(Boolean);
    if (!words.length) return '?';
    if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
    return (words[0][0] + words[1][0]).toUpperCase();
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  /* Resolve a displayable logo URL locally. opts: {providerBase,
     username, password, localLogos} where localLogos maps
     "fold(name)|fold(group)" -> full logo URL kept on this device only. */
  function logoUrl(channel, opts) {
    opts = opts || {};
    if (!channel) return '';
    if (channel.logo && /^https?:\/\//i.test(channel.logo)
        && channel.logo.indexOf('example.com') === -1) return channel.logo;
    if (channel.logo && opts.providerBase &&
        String(channel.logo).indexOf('example.com') === -1) {
      var rel = String(channel.logo).trim();
      if (rel.indexOf('//') === 0)
        return (/^(https?):/i.exec(opts.providerBase) || [])[1] + ':' + rel;
      if (rel && !/^data:/i.test(rel))
        return String(opts.providerBase).replace(/\/$/, '') +
          (rel.charAt(0) === '/' ? rel : '/' + rel);
    }
    var key = String(channel.name || '').trim().toLowerCase() + '|' +
      String(channel.group || '').trim().toLowerCase();
    if (opts.localLogos && opts.localLogos[key]) return opts.localLogos[key];
    /* Combined cards carry one variant's name/group; the logo may be
       keyed under another variant. Name-only index catches it. */
    var byName = opts.localLogosByName;
    if (byName && byName[String(channel.name || '').toLowerCase()])
      return byName[String(channel.name || '').toLowerCase()];
    if (byName && channel.variants) {
      for (var i = 0; i < channel.variants.length; i++) {
        var v = channel.variants[i];
        var vk = String(v.name || '').toLowerCase() + '|' +
          String(v.group || '').toLowerCase();
        if (opts.localLogos && opts.localLogos[vk]) return opts.localLogos[vk];
        if (byName[String(v.name || '').toLowerCase()])
          return byName[String(v.name || '').toLowerCase()];
      }
    }
    var tpl = channel.logoPathTemplate || '';
    if (!tpl && channel.variants) {
      for (var j = 0; j < channel.variants.length; j++) {
        if (channel.variants[j].logoPathTemplate) {
          tpl = channel.variants[j].logoPathTemplate; break;
        }
      }
    }
    if (tpl.charAt(0) === '/' && opts.providerBase) {
      return String(opts.providerBase).replace(/\/$/, '') + tpl
        .split('{username}').join(encodeURIComponent(opts.username || ''))
        .split('{password}').join(encodeURIComponent(opts.password || ''));
    }
    return '';
  }
  /* Poster art HTML: with a logo URL the initial tile is hidden
     completely (transparent logos must not show letters through them);
     it only appears as fallback when there is no logo or it errors. */

  /* Premium invented demo artwork: deterministic inline SVG scenes
     for bundled fake channels only. No external image, real logo,
     broadcaster name, poster, face, or provider artwork is used.
     Real user channels never take this path. */
  function isDemo(channel) {
    if (!channel) return false;
    if (channel.sample === true) return true;
    if (/\.fake$/i.test(String(channel.tvgId || ''))) return true;
    var u = String(channel.url || channel.streamUrlTemplate || '');
    var logo = String(channel.logo || '');
    return u.indexOf('example.com') > -1 || logo.indexOf('example.com') > -1;
  }
  function demoScene(group, p, h) {
    var g = String(group || '').toLowerCase();
    var shift = h % 90;
    if (g.indexOf('sport') > -1)
      return '<ellipse cx="400" cy="500" rx="390" ry="150" fill="none" stroke="#ffffff" stroke-opacity=".55" stroke-width="10"/>' +
        '<ellipse cx="400" cy="500" rx="230" ry="82" fill="none" stroke="#ffffff" stroke-opacity=".35" stroke-width="7"/>' +
        '<circle cx="' + (560 + shift) + '" cy="205" r="72" fill="#ffffff" fill-opacity=".92"/>' +
        '<path d="M520 150 L640 285 M640 150 L520 285" stroke="' + p[0] + '" stroke-width="18" stroke-linecap="round"/>';
    if (g.indexOf('movie') > -1 || g.indexOf('film') > -1 || g.indexOf('cinema') > -1)
      return '<path d="M0 470 L210 300 L390 455 L585 275 L800 450 L800 560 L0 560Z" fill="#020617" fill-opacity=".62"/>' +
        '<circle cx="' + (600 - shift) + '" cy="165" r="78" fill="#fde68a" fill-opacity=".95"/>' +
        '<path d="M70 90 h660 M70 130 h660" stroke="#ffffff" stroke-opacity=".28" stroke-width="12" stroke-dasharray="42 30"/>';
    if (g.indexOf('news') > -1)
      return '<circle cx="585" cy="235" r="155" fill="none" stroke="#ffffff" stroke-opacity=".65" stroke-width="9"/>' +
        '<ellipse cx="585" cy="235" rx="72" ry="155" fill="none" stroke="#ffffff" stroke-opacity=".42" stroke-width="7"/>' +
        '<path d="M430 235h310M455 150h260M455 320h260" stroke="#ffffff" stroke-opacity=".42" stroke-width="7"/>' +
        '<path d="M0 500 L120 390 L235 470 L350 350 L500 500 L800 500 L800 560 L0 560Z" fill="#020617" fill-opacity=".55"/>';
    if (g.indexOf('kid') > -1)
      return '<circle cx="170" cy="180" r="82" fill="#fde047" fill-opacity=".95"/>' +
        '<circle cx="610" cy="170" r="58" fill="#ffffff" fill-opacity=".88"/>' +
        '<path d="M0 500 Q180 365 360 475 T800 430 L800 560 L0 560Z" fill="#052e16" fill-opacity=".58"/>' +
        '<path d="M420 105 l24 54 58 7 -43 39 12 58 -51-30 -51 30 12-58 -43-39 58-7z" fill="#ffffff" fill-opacity=".92"/>';
    return '<path d="M0 505 L150 335 L285 460 L430 285 L575 450 L690 345 L800 455 L800 560 L0 560Z" fill="#020617" fill-opacity=".58"/>' +
      '<path d="M0 455 Q210 390 410 445 T800 420" fill="none" stroke="#ffffff" stroke-opacity=".5" stroke-width="9"/>' +
      '<circle cx="' + (610 - shift) + '" cy="155" r="70" fill="#ffffff" fill-opacity=".9"/>' +
      '<path d="M95 455 V300 M95 330 L150 285 M95 365 L45 320" stroke="#ffffff" stroke-opacity=".72" stroke-width="13" stroke-linecap="round"/>';
  }
  function demoArtUrl(channel, opts) {
    if (!isDemo(channel)) return '';
    opts = opts || {};
    var name = displayName(channel) || 'Demo Channel';
    var group = String(channel.group || 'Demo');
    var p = palette(name + '|' + group);
    var h = hash(name + '|' + group);
    var portrait = !!opts.portrait || channel.kind === 'movie' || channel.kind === 'series';
    var w = portrait ? 600 : 800, ht = portrait ? 900 : 450;
    var title = name.length > 24 ? name.slice(0, 23) + '…' : name;
    var svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + w + '" height="' + ht + '" viewBox="0 0 800 560">' +
      '<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">' +
      '<stop offset="0" stop-color="' + p[0] + '"/><stop offset="1" stop-color="' + p[1] + '"/></linearGradient>' +
      '<radialGradient id="glow" cx=".78" cy=".18" r=".75">' +
      '<stop offset="0" stop-color="#ffffff" stop-opacity=".48"/><stop offset="1" stop-color="#ffffff" stop-opacity="0"/></radialGradient>' +
      '<linearGradient id="shade" x1="0" y1="0" x2="0" y2="1">' +
      '<stop offset=".42" stop-color="#000000" stop-opacity="0"/><stop offset="1" stop-color="#000000" stop-opacity=".72"/></linearGradient></defs>' +
      '<rect width="800" height="560" fill="url(#g)"/><rect width="800" height="560" fill="url(#glow)"/>' +
      demoScene(group, p, h) +
      '<rect width="800" height="560" fill="url(#shade)"/>' +
      '<rect x="42" y="40" width="118" height="42" rx="21" fill="#000000" fill-opacity=".42"/>' +
      '<text x="101" y="69" text-anchor="middle" font-family="Arial,sans-serif" font-size="24" font-weight="700" letter-spacing="3" fill="#ffffff">DEMO</text>' +
      '<text x="46" y="455" font-family="Arial,sans-serif" font-size="34" font-weight="700" letter-spacing="4" fill="#ffffff" fill-opacity=".78">' + esc(group.toUpperCase()) + '</text>' +
      '<text x="44" y="518" font-family="Arial,sans-serif" font-size="58" font-weight="900" fill="#ffffff">' + esc(title) + '</text></svg>';
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  }

  function displayName(channel) {
    return (channel && channel.displayName) ||
      (global.KanalistoDisplay ? global.KanalistoDisplay.cleanName(channel && channel.name)
        : String((channel && channel.name) || ''));
  }
  function isLiveLogoCard(channel, opts) {
    if (opts && opts.portrait) return false;
    if (channel && (channel.kind === 'movie' || channel.kind === 'series'))
      return false;
    var t = String((channel &&
      (channel.streamUrlTemplate || channel.url)) || '');
    return t.indexOf('/movie/') < 0 && t.indexOf('/series/') < 0;
  }
  function artHtml(channel, opts) {
    opts = opts || {};
    var p = palette(displayName(channel));
    /* Live channel logos are often dark-on-transparent and vanish
       on the dark card: light/white gradient behind logo cards.
       Movie/series posters keep the cinematic palette unchanged. */
    var demoUrl = demoArtUrl(channel, opts);
    var logoCard = !demoUrl && isLiveLogoCard(channel, opts);
    var url = logoUrl(channel, opts) || demoUrl;
    if (url && opts.brokenLogos && opts.brokenLogos[url]) url = '';
    /* Disk-cache proxy URL (TV service) paints instantly; the
       original stays in data-logo-url for error handling. */
    var displayUrl = url && opts.logoProxyUrls && opts.logoProxyUrls[url]
      ? opts.logoProxyUrls[url] : url;
    /* Known-cached artwork (TV disk proxy or warmed last session)
       paints on first frame: initials hidden + img visible at once,
       no initials flash while onload catches up. A stale cache entry
       still falls back to initials via onerror. */
    var cached = !!url && (displayUrl !== url ||
      !!(opts.warmedLogos && opts.warmedLogos[url]));
    var img = url
      ? '<img class="posterImg' + (cached ? ' loaded' : '') +
        '" src="' + esc(displayUrl) + '" data-logo-url="' +
        esc(url) + '" alt="" decoding="async"' +
        (opts.lazy ? ' loading="lazy" fetchpriority="low"' : '') + ' ' +
        'onload="this.classList.add(\'loaded\');' +
        'this.previousElementSibling.style.display=\'none\'" ' +
        'onerror="if(window.KanalistoLogoError&&KanalistoLogoError(this))return;' +
        'this.parentNode.classList.remove(\'hasLogo\');' +
        'this.previousElementSibling.style.display=\'\';this.remove()">'
      : '';
    return '<span class="posterArt' + (url ? ' hasLogo' : '') + (demoUrl ? ' demoArt' : '') +
      (logoCard ? ' logoCard' : '') +
      '" style="background:' + (logoCard
        ? 'linear-gradient(150deg,#ffffff 0%,#eef2f7 55%,#d7e0ec 100%)'
        : 'linear-gradient(150deg,' + p[0] + ',' + p[1] + ')') + '">' +
      '<span class="posterInitials"' +
      (cached ? ' style="display:none"' : '') + '>' +
      esc(initials(displayName(channel))) + '</span>' + img + '</span>';
  }
  /* Full poster card button. extra: small badge text (e.g. "▶ 1.2k"). */
  function cardHtml(channel, opts) {
    opts = opts || {};
    var quality = channel.qualityLabel ||
      (global.KanalistoDisplay ? global.KanalistoDisplay.qualityOf(channel.name).label : '');
    return '<button class="poster focusable' + (opts.portrait ? ' posterPortrait' : '') + '" data-name="' + esc(displayName(channel)) +
      '" data-key="' + esc(channel.displayKey || '') + '"' +
      (opts.index != null ? ' data-i="' + opts.index + '"' : '') +
      (opts.navRow ? ' data-nav-row="' + esc(opts.navRow) + '" data-nav-order="' +
        Number(opts.navOrder || 0) + '" data-focus-id="' + esc(opts.focusId || '') + '"' : '') + '>' +
      artHtml(channel, opts) +
      '<span class="posterTitle">' + esc(displayName(channel)) + '</span>' +
      '<span class="posterMeta">' + esc(opts.meta || channel.group || '') +
      (quality ? ' <b class="qualityBadge">' + esc(quality) + '</b>' : '') +
      (channel.variants && channel.variants.length > 1
        ? ' <span class="variantCount">' + channel.variants.length + ' ' + esc(opts.variantLabel || 'qualities') + '</span>' : '') +
      (opts.cc ? ' <b class="ccBadge" title="Subtitles available">CC</b>' : '') +
      (opts.badge ? ' <b class="posterBadge">' + esc(opts.badge) + '</b>' : '') + '</span></button>';
  }
  function formatPlays(n) {
    n = Number(n) || 0;
    if (n >= 1000) return (n / 1000).toFixed(1).replace(/\.0$/, '') + 'k';
    return String(Math.round(n));
  }
  var api = { palette: palette, initials: initials, logoUrl: logoUrl,
    artHtml: artHtml, cardHtml: cardHtml, isDemo: isDemo, demoArtUrl: demoArtUrl, isLiveLogoCard: isLiveLogoCard, displayName: displayName, formatPlays: formatPlays, esc: esc };
  global.KanalistoPoster = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
