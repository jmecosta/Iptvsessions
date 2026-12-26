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
    /* Repair rows persisted before 0.6.84: YouTube "logo" was the
       watch page (media:content url), never an image. Derive the
       canonical thumbnail from the embed id instead. */
    var yt = /youtube\.com\/embed\/([A-Za-z0-9_-]+)/
      .exec(String(channel.embedUrl || ''));
    if (yt && (!channel.logo ||
        /youtube\.com\/(v\/|watch)/.test(String(channel.logo))))
      return 'https://i.ytimg.com/vi/' + yt[1] + '/hqdefault.jpg';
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

  /* Real-image demo artwork: AI-generated photorealistic generic
     scenes (js/demo-art.js, embedded JPEGs created for Kanalisto;
     no real brands, logos, faces, posters or provider artwork) for
     bundled fake channels only. Real user channels never take this
     path; without demo-art.js loaded, demo cards fall back to the
     gradient + initials tile. */
  function isDemo(channel) {
    if (!channel) return false;
    if (channel.sample === true) return true;
    if (/\.fake$/i.test(String(channel.tvgId || ''))) return true;
    var u = String(channel.url || channel.streamUrlTemplate || '');
    var logo = String(channel.logo || '');
    return u.indexOf('example.com') > -1 || logo.indexOf('example.com') > -1;
  }
  function demoSceneName(channel) {
    /* Bundled demo cards carry their own scene: one unique image per
       card, never a repeat across the demo catalogue. */
    var art = global.KanalistoDemoArt;
    var scene = channel && (channel.scene || channel.demoScene);
    if (scene && art && art.images && art.images[scene]) return scene;
    var g = String((channel && channel.group) || '').toLowerCase();
    var t = String((channel && channel.sourceType) || '').toLowerCase();
    var alt = hash(displayName(channel) + '|' + g) % 2;
    if (t === 'youtube') return 'creator';
    if (t === 'twitch') return 'gameroom';
    if (t === 'plex') return 'homecinema';
    if (t === 'jellyfin' || t === 'emby') return 'library';
    if (t === 'fast') return 'retrofast';
    if (t === 'rss') return 'podcast';
    if (t === 'dlna') return 'nas';
    if (g.indexOf('sport') > -1) return 'stadium';
    if (g.indexOf('movie') > -1 || g.indexOf('film') > -1 ||
        g.indexOf('cinema') > -1) return alt ? 'desert' : 'cinema';
    if (g.indexOf('news') > -1) return 'city';
    if (g.indexOf('kid') > -1) return 'balloons';
    if (g.indexOf('finland') > -1) return 'lake';
    return alt ? 'alpine' : 'coast';
  }
  function demoArtUrl(channel) {
    if (!isDemo(channel)) return '';
    var art = global.KanalistoDemoArt;
    if (!art || !art.images) return '';
    return art.images[demoSceneName(channel)] || '';
  }

  function displayName(channel) {
    return (channel && channel.displayName) ||
      (global.KanalistoDisplay ? global.KanalistoDisplay.cleanName(channel && channel.name)
        : String((channel && channel.name) || ''));
  }
  function isLiveLogoCard(channel, opts) {
    if (opts && opts.portrait) return false;
    if (channel && (channel.kind === 'movie' || channel.kind === 'series' ||
        channel.kind === 'video'))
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
  /* Source badge (0.6.64): provenance only — YouTube/Plex/etc.
     titles sit mixed into Live/Movies/Series/Videos, the badge
     says where a card came from. Playlist is the default, no badge. */
  function sourceLabel(channel) {
    if (global.KanalistoTopics && KanalistoTopics.sourceLabel)
      return KanalistoTopics.sourceLabel(channel);
    return '';
  }

  /* Own-drawn generic glyphs on brand colours (nominative use,
     no copied logo artwork): the badge identifies where a mixed
     Live/Movies/Series/Videos card came from. */
  var SOURCE_GLYPHS = {
    youtube: '<path d="M10 8.2v7.6c0 .8.9 1.3 1.6.9l6-3.8c.6-.4.6-1.4 0-1.8l-6-3.8c-.7-.4-1.6.1-1.6.9Z" fill="#fff"/>',
    plex: '<path d="M8.5 4.5 16 12l-7.5 7.5H5L12.5 12 5 4.5h3.5Z" fill="#e5a00d"/>',
    jellyfin: '<path d="M12 3.5c-4.4 0-8 3-8 6.7 0 1.2.4 2.4 1.1 3.4L4 20.5l3.2-1.7c1.4.9 3 1.4 4.8 1.4s3.4-.5 4.8-1.4l3.2 1.7-1.1-6.9c.7-1 1.1-2.2 1.1-3.4 0-3.7-3.6-6.7-8-6.7Z" fill="rgba(255,255,255,.95)"/>',
    emby: '<path d="M9 5.8v12.4c0 .9 1 1.5 1.8 1l9.4-6.2c.7-.5.7-1.5 0-2L10.8 4.8C10 4.3 9 4.9 9 5.8Z" fill="#fff"/>',
    twitch: '<path d="M5 4.5h14v9.2l-4.2 4.2h-3.6L8.6 20.5H6v-2.6H5V4.5Z" fill="#fff"/><path d="M9.4 8v4.6M14.6 8v4.6" stroke="#6441a5" stroke-width="2.2" stroke-linecap="round"/>',
    fast: '<path d="M12.8 3.5 6.6 13h4l-1.4 7.5L16 11h-4.2l1-7.5Z" fill="#fff"/>',
    rss: '<circle cx="6.2" cy="17.8" r="2.1" fill="#fff"/><path d="M4.5 10.8a8.7 8.7 0 0 1 8.7 8.7M4.5 4.8a14.7 14.7 0 0 1 14.7 14.7" stroke="#fff" stroke-width="2.4" stroke-linecap="round" fill="none"/>',
    dlna: '<path d="m4 11 8-6.5L20 11" stroke="#fff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" fill="none"/><rect x="7" y="13" width="10" height="6.5" rx="1.6" fill="rgba(255,255,255,.18)" stroke="#fff" stroke-width="1.7"/>'
  };
  function sourceType(channel) {
    if (global.KanalistoTopics && KanalistoTopics.sourceType)
      return KanalistoTopics.sourceType(channel);
    return '';
  }
  function sourceBadgeHtml(channel) {
    var t = sourceType(channel);
    if (!t || !SOURCE_GLYPHS[t]) return '';
    return '<b class="sourceBadge sb-' + t + '" title="From ' +
      esc(sourceLabel(channel)) + '"><span class="sourceBadgeIcon" ' +
      'aria-hidden="true"><svg viewBox="0 0 24 24">' +
      SOURCE_GLYPHS[t] + '</svg></span>' +
      esc(sourceLabel(channel)) + '</b>';
  }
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
      (sourceBadgeHtml(channel) ? ' ' + sourceBadgeHtml(channel) : '') +
      (opts.badge ? ' <b class="posterBadge">' + esc(opts.badge) + '</b>' : '') + '</span></button>';
  }
  function formatPlays(n) {
    n = Number(n) || 0;
    if (n >= 1000) return (n / 1000).toFixed(1).replace(/\.0$/, '') + 'k';
    return String(Math.round(n));
  }
  var api = { palette: palette, initials: initials, logoUrl: logoUrl,
    artHtml: artHtml, cardHtml: cardHtml, isDemo: isDemo, demoArtUrl: demoArtUrl, demoSceneName: demoSceneName, isLiveLogoCard: isLiveLogoCard, displayName: displayName, formatPlays: formatPlays, esc: esc,
    sourceLabel: sourceLabel, sourceType: sourceType,
    sourceBadgeHtml: sourceBadgeHtml };
  global.KanalistoPoster = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
