/* Kanalisto device-to-device sync bundle (single responsibility).
   Sources, playlist login, favourites, hidden items and customize
   preferences travel between the user's own devices only: TV ->
   phone encrypted to the phone key, phone -> TV encrypted to that
   TV's key. The backend relays ciphertext and deletes it on ack;
   it never stores the bundle. The phone keeps the canonical copy
   in its encrypted local store, so a new TV can be restored after
   the user approves on the phone. If every device is gone there
   is nothing to restore from — by design, nothing readable (or
   even encrypted-at-rest) lives on Kanalisto servers.
   Pure functions only: build / sanitize / merge / summarize. */
(function (global) {
  'use strict';
  var BUNDLE_VERSION = 1;
  var MAX_SOURCES = 400;
  var MAX_FAVOURITES = 2000;
  var SOURCE_TYPES = ['youtube', 'twitch', 'plex', 'jellyfin', 'emby',
    'fast', 'rss', 'dlna'];

  function str(value, max) {
    return typeof value === 'string' ? value.slice(0, max || 2048) : '';
  }
  function strList(value, maxItems, maxLen) {
    if (!Array.isArray(value)) return [];
    var out = [], seen = {};
    value.forEach(function (item) {
      var s = str(item, maxLen || 300);
      if (s && !seen[s]) { seen[s] = 1; out.push(s); }
    });
    return out.slice(0, maxItems);
  }
  function isoOrNull(value) {
    var t = Date.parse(value || '');
    return Number.isFinite(t) ? new Date(t).toISOString() : null;
  }

  function sanitizeSource(raw) {
    if (!raw || typeof raw !== 'object') return null;
    var type = str(raw.type, 20).toLowerCase();
    if (SOURCE_TYPES.indexOf(type) < 0) return null;
    var url = str(raw.url, 2048);
    if (!url) return null;
    var cfg = {
      type: type,
      name: str(raw.name, 120),
      url: url,
      username: str(raw.username, 300),
      password: str(raw.password, 300),
      token: str(raw.token, 1024)
    };
    if (raw.id) cfg.id = str(raw.id, 200);
    if (raw.provider) cfg.provider = str(raw.provider, 40);
    if (raw.clientId) cfg.clientId = str(raw.clientId, 200);
    if (raw.userId) cfg.userId = str(raw.userId, 100);
    return cfg;
  }
  function sourceKey(cfg) {
    return cfg.id || (cfg.type + '|' + cfg.url.toLowerCase());
  }

  function sanitizePrefs(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    var prefs = {};
    prefs.defaultCountry = str(raw.defaultCountry, 8) || null;
    prefs.visibleCountries = Array.isArray(raw.visibleCountries)
      ? strList(raw.visibleCountries, 300, 8) : null;
    prefs.countryOrder = strList(raw.countryOrder, 300, 8);
    prefs.hideOtherCountries = !!raw.hideOtherCountries;
    prefs.hiddenGroups = strList(raw.hiddenGroups, 2000, 300);
    prefs.groupOrder = strList(raw.groupOrder, 2000, 300);
    prefs.hiddenTopics = strList(raw.hiddenTopics, 200, 100);
    prefs.topicOrder = strList(raw.topicOrder, 200, 100);
    prefs.hiddenProviders = strList(raw.hiddenProviders, 50, 50);
    prefs.hiddenAuthors = strList(raw.hiddenAuthors, 5000, 300);
    prefs.hiddenItems = strList(raw.hiddenItems, 10000, 300);
    prefs.favourites = strList(raw.favourites, MAX_FAVOURITES, 300);
    return prefs;
  }

  /* Normalize any bundle-shaped object; returns null when it carries
     nothing worth syncing. Never throws on hostile input. */
  function sanitizeBundle(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    var bundle = {
      version: BUNDLE_VERSION,
      updatedAt: isoOrNull(raw.updatedAt) || new Date(0).toISOString(),
      originDeviceId: str(raw.originDeviceId, 100) || null,
      originName: str(raw.originName, 80) || null,
      playlist: null,
      sourceConfigs: [],
      prefs: sanitizePrefs(raw.prefs),
      favourites: strList(raw.favourites, MAX_FAVOURITES, 300)
    };
    var pl = raw.playlist;
    if (pl && typeof pl === 'object') {
      var playlist = {
        playlistUrl: str(pl.playlistUrl, 4096),
        providerBase: str(pl.providerBase, 2048),
        username: str(pl.username, 300),
        password: str(pl.password, 300)
      };
      if (playlist.playlistUrl || playlist.username) bundle.playlist = playlist;
    }
    var seen = {};
    (Array.isArray(raw.sourceConfigs) ? raw.sourceConfigs : [])
      .forEach(function (rawCfg) {
        var cfg = sanitizeSource(rawCfg);
        if (!cfg) return;
        var key = sourceKey(cfg);
        if (seen[key]) return;
        seen[key] = 1;
        bundle.sourceConfigs.push(cfg);
      });
    bundle.sourceConfigs = bundle.sourceConfigs.slice(0, MAX_SOURCES);
    if (!bundle.favourites.length && bundle.prefs &&
        bundle.prefs.favourites.length) {
      bundle.favourites = bundle.prefs.favourites.slice();
    }
    if (bundle.prefs) bundle.prefs.favourites = bundle.favourites.slice();
    if (!hasContent(bundle)) return null;
    return bundle;
  }

  function hasContent(bundle) {
    return !!bundle && !!(bundle.playlist ||
      (bundle.sourceConfigs && bundle.sourceConfigs.length) ||
      (bundle.favourites && bundle.favourites.length) ||
      bundle.prefs);
  }
  function hasSources(bundle) {
    return !!bundle && !!(bundle.playlist ||
      (bundle.sourceConfigs && bundle.sourceConfigs.length));
  }

  function buildBundle(input) {
    input = input || {};
    return sanitizeBundle({
      updatedAt: input.updatedAt || new Date().toISOString(),
      originDeviceId: input.originDeviceId || null,
      originName: input.originName || null,
      playlist: input.playlist || null,
      sourceConfigs: input.sourceConfigs || [],
      prefs: input.prefs || null,
      favourites: input.favourites ||
        (input.prefs && input.prefs.favourites) || []
    });
  }

  /* Last-write-wins by updatedAt: the newer bundle replaces the
     older wholesale (sources are authoritative per sync, exactly
     like Connect YouTube/Twitch pruning). Equal timestamps keep
     local, so applying a bundle never echoes back as "newer". */
  function mergeBundles(local, remote) {
    var a = sanitizeBundle(local);
    var b = sanitizeBundle(remote);
    if (!b) return { bundle: a, changed: false };
    if (!a) return { bundle: b, changed: true };
    if (b.updatedAt > a.updatedAt) {
      /* A TV bundle carries the playlist login but not always the
         original M3U URL; never let it erase a playlist the phone
         captured when the user added it. Playlist removal is an
         explicit phone-side update, not an absence in a TV bundle. */
      if (!b.playlist && a.playlist) b.playlist = a.playlist;
      else if (b.playlist && !b.playlist.playlistUrl &&
          a.playlist && a.playlist.playlistUrl) {
        b.playlist.playlistUrl = a.playlist.playlistUrl;
      }
      return { bundle: b, changed: true };
    }
    return { bundle: a, changed: false };
  }

  /* Phone-side partial update (one source batch / playlist /
     customize save) folded into the canonical bundle. replaceTypes
     mirrors the TV authoritative-sync semantics. */
  function applyPhoneUpdate(bundle, update, nowIso) {
    var base = sanitizeBundle(bundle) || {
      version: BUNDLE_VERSION, updatedAt: new Date(0).toISOString(),
      originDeviceId: null, originName: 'Phone', playlist: null,
      sourceConfigs: [], prefs: null, favourites: []
    };
    update = update || {};
    if (update.playlist !== undefined) base.playlist = update.playlist;
    if (Array.isArray(update.sourceConfigs)) {
      var replace = {};
      (update.replaceTypes || []).forEach(function (t) {
        replace[String(t).toLowerCase()] = 1;
      });
      var incoming = update.sourceConfigs.map(sanitizeSource).filter(Boolean);
      var ids = {};
      incoming.forEach(function (c) { ids[sourceKey(c)] = 1; });
      base.sourceConfigs = base.sourceConfigs.filter(function (c) {
        return !ids[sourceKey(c)] && !replace[c.type];
      }).concat(incoming);
    }
    if (update.removeSourceId) {
      base.sourceConfigs = base.sourceConfigs.filter(function (c) {
        return sourceKey(c) !== update.removeSourceId &&
          c.id !== update.removeSourceId;
      });
    }
    if (update.prefs) base.prefs = sanitizePrefs(update.prefs);
    if (Array.isArray(update.favourites)) {
      base.favourites = strList(update.favourites, MAX_FAVOURITES, 300);
    } else if (base.prefs && base.prefs.favourites.length) {
      base.favourites = base.prefs.favourites.slice();
    }
    if (base.prefs) base.prefs.favourites = base.favourites.slice();
    base.updatedAt = isoOrNull(nowIso) || new Date().toISOString();
    base.originName = update.originName || base.originName || 'Phone';
    if (update.originDeviceId !== undefined) {
      base.originDeviceId = update.originDeviceId;
    }
    return sanitizeBundle(base);
  }

  function summary(bundle) {
    var b = sanitizeBundle(bundle);
    if (!b) return null;
    var byType = {};
    b.sourceConfigs.forEach(function (c) {
      byType[c.type] = (byType[c.type] || 0) + 1;
    });
    return {
      updatedAt: b.updatedAt,
      originName: b.originName,
      hasPlaylist: !!b.playlist,
      sourceCount: b.sourceConfigs.length,
      byType: byType,
      favouriteCount: b.favourites.length,
      hiddenCount: b.prefs ? (b.prefs.hiddenItems.length +
        b.prefs.hiddenAuthors.length + b.prefs.hiddenProviders.length) : 0,
      hasPrefs: !!b.prefs
    };
  }

  var api = {
    BUNDLE_VERSION: BUNDLE_VERSION,
    SOURCE_TYPES: SOURCE_TYPES,
    sanitizeBundle: sanitizeBundle,
    sanitizePrefs: sanitizePrefs,
    sanitizeSource: sanitizeSource,
    buildBundle: buildBundle,
    mergeBundles: mergeBundles,
    applyPhoneUpdate: applyPhoneUpdate,
    hasContent: hasContent,
    hasSources: hasSources,
    summary: summary
  };
  global.KanalistoDeviceSync = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
