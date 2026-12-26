'use strict';
/* Kanalisto webOS JS service (Node, Luna bus).
   The TV does the heavy lifting: native playlist download (no browser
   CORS), local parse/index/search, credentials + catalogue stored
   TV-only. Nothing catalogue-shaped syncs to the backend.
   Service id must begin with the app id: com.kanalisto.app.service
   Methods: ping, loadPlaylist (subscribable progress), getStatus
   (subscribable), search, getChannels, getLocalLogos, getCredentials,
   clear. Commands are not public: only this app may call them. */
var PlaylistJob = require('./lib/job').PlaylistJob;
var Store = require('./lib/store').Store;
var StreamProxy = require('./lib/stream-proxy').StreamProxy;
var StreamProbe = require('./lib/stream-probe').StreamProbe;
var ProviderQueue = require('./lib/provider-queue').ProviderQueue;
var MediaSubtitles = require('./lib/media-subtitles').MediaSubtitles;
var fetchTextNative = require('./lib/fetcher').fetchText;

var SERVICE_ID = 'com.kanalisto.app.service';
var VERSION = '0.6.94';

var store = new Store();
var job = new PlaylistJob({ store: store });
var streamProxy = new StreamProxy({ store: store });
var streamProbe = new StreamProbe({ store: store });
/* Sequential provider access (0.6.50): probe + subtitle scan/
   extraction never hold provider connections concurrently. */
var providerQueue = new ProviderQueue();
/* Service-side pipeline subtitles (0.6.54, CleanYourTV pattern):
   this service switches com.webos.media tracks for the app. */
var mediaSubtitles = new MediaSubtitles(null);
try { job.restore(); } catch (e) { /* fresh start */ }

var subscriptions = {};
job.onProgress(function (snapshot) {
  Object.keys(subscriptions).forEach(function (token) {
    try { subscriptions[token].respond(snapshot); }
    catch (e) { delete subscriptions[token]; }
  });
});

function trackSubscription(message) {
  if (message.isSubscription) subscriptions[message.uniqueToken] = message;
}

/* Uninstall clearing: service data lives in /media/internal/kanalisto
   (jailed-service writable dir), which webOS does NOT remove on app
   uninstall. Bind it to the app installId (app localStorage, cleared
   on uninstall): a different installId = fresh reinstall -> wipe all
   playlist/user data before answering. Legacy unbound data is wiped
   too when the app reports unconfigured (fresh install), adopted
   when configured (upgrade). */
var crypto = require('crypto');
function installHash(id) {
  return crypto.createHash('sha256').update(String(id)).digest('hex');
}
function bindInstall(payload) {
  if (!payload.installId) return;
  var hash = installHash(payload.installId);
  var bound = store.readJson('install.json');
  if (bound && bound.hash === hash) return;
  var hasData = !!(job.credentials || (job.state && job.state.channels > 0));
  if ((bound && bound.hash !== hash) || (!bound && hasData && !payload.configured)) {
    job.clear();
    try { streamProxy.imageCache.clear(); } catch (e) {}
    try { streamProbe.clearCache(); } catch (e) {}
    store.wipeAll();
  }
  store.writeJson('install.json', { hash: hash });
}

function register(service) {
  mediaSubtitles.attach(service);
  service.register('ping', function (message) {
    bindInstall(message.payload || {});
    message.respond({
      returnValue: true, service: SERVICE_ID, version: VERSION,
      status: job.state.status, channels: job.state.channels,
      combined: job.combined ? job.combined.length : 0,
      catalogueVersion: job.catalogueVersion,
      logos: Object.keys(job.localLogos || {}).length,
      hasCredentials: !!job.credentials,
      imageCache: streamProxy.imageCache.stats()
    });
  });

  var load = service.register('loadPlaylist');
  load.on('request', function (message) {
    trackSubscription(message);
    var payload = message.payload || {};
    job.load(payload).then(function (snapshot) {
      message.respond(Object.assign({}, snapshot, {
        credentials: job.credentials || undefined
      }));
    }).catch(function (err) {
      message.respond({
        returnValue: false, status: 'error', stage: 'error',
        error: job.state.error || String(err && err.message || err),
        code: job.state.code || 'network'
      });
    });
    /* No initial respond: one-shot callers settle on the final result;
       progress arrives via the getStatus subscription. */
  });
  load.on('cancel', function (message) {
    delete subscriptions[message.uniqueToken];
  });

  var status = service.register('getStatus');
  status.on('request', function (message) {
    trackSubscription(message);
    message.respond(job.snapshot());
  });
  status.on('cancel', function (message) {
    delete subscriptions[message.uniqueToken];
  });

  service.register('search', function (message) {
    var p = message.payload || {};
    var started = Date.now();
    var results = job.search(p.query || '', p.group || 'All', p.limit || 60);
    message.respond({
      returnValue: true, channels: results,
      total: job.index ? job.index.channels.length : 0,
      searchMs: Date.now() - started
    });
  });

  service.register('getChannels', function (message) {
    var p = message.payload || {};
    var page = job.channelsPage(p.offset, p.limit, p.filter);
    message.respond(Object.assign({ returnValue: true }, page));
  });

  service.register('getLocalLogos', function (message) {
    var p = message.payload || {};
    var page = Array.isArray(p.keys) ? job.localLogosFor(p.keys)
      : job.localLogosPage(p.offset, p.limit);
    message.respond(Object.assign({ returnValue: true }, page));
  });

  /* Same-device only (command not public): the app needs provider base
     + credentials to build playable URLs locally. */
  service.register('getCredentials', function (message) {
    message.respond({
      returnValue: !!job.credentials,
      credentials: job.credentials || undefined
    });
  });

  /* TV-local stream proxy: app plays a 127.0.0.1 URL, this service
     fetches the provider stream natively (player-like headers,
     redirects, HLS rewrite). Backend never sees the stream. */
  /* Provider stream-access probe: user_info + variant/UA/header
     combos, winning combo cached TV-local per provider. Safe
     diagnostics only; profile applied to the proxy UA/headers. */
  service.register('probeStream', function (message) {
    var p = message.payload || {};
    providerQueue.run(function () {
      return streamProbe.probe(p.url, { force: !!p.force, kind: p.kind });
    }).then(function (result) {
      if (result.profile) streamProxy.setProfile(result.profile);
      message.respond(Object.assign({ returnValue: true }, result));
    }).catch(function (err) {
      message.respond({
        returnValue: false, code: err.code || 'network',
        error: String(err && err.message || err)
      });
    });
  });

  service.register('prepareStream', function (message) {
    var p = message.payload || {};
    streamProxy.prepare(p.url, p.mode, p.profile).then(function (result) {
      message.respond(result);
    }).catch(function (err) {
      message.respond({
        returnValue: false, code: err.code || 'network',
        error: String(err && err.message || err)
      });
    });
  });

  service.register('prepareImage', function (message) {
    var p = message.payload || {};
    streamProxy.prepareImage(p.url).then(function (result) {
      message.respond(result);
    }).catch(function (err) {
      message.respond({
        returnValue: false, code: err.code || 'network',
        error: String(err && err.message || err)
      });
    });
  });

  service.register('prepareImages', function (message) {
    var p = message.payload || {};
    streamProxy.prepareImages(p.urls).then(function (result) {
      message.respond(result);
    }).catch(function (err) {
      message.respond({
        returnValue: false, code: err.code || 'network',
        error: String(err && err.message || err)
      });
    });
  });

  /* Native text fetch for source feeds (0.6.82): YouTube/RSS feeds
     send no CORS headers, so the TV web app can never read them —
     every feed failed silently and Videos stayed empty. The Node
     service has no CORS. Bounded size/time; URL never logged and
     never leaves the TV (zero backend metadata). */
  service.register('fetchText', function (message) {
    var p = message.payload || {};
    /* Header allowlist (0.6.86): Plex provider hubs need the
       account token header; it stays on this TV, never logged. */
    var headers = {};
    Object.keys(p.headers || {}).forEach(function (k) {
      if (/^(accept|x-plex-[a-z-]+)$/i.test(k))
        headers[k] = String(p.headers[k]).slice(0, 512);
    });
    /* 16 MB / 45 s (0.6.87): Plex provider hubs are metadata-rich
       JSON; the 4 MB cap failed them natively and the browser
       fallback masked it as "Illegal invocation". */
    fetchTextNative(p.url, { maxBytes: 16 * 1024 * 1024,
      timeoutMs: 45000, headers: headers,
      accept: 'application/atom+xml, application/rss+xml, ' +
        'application/xml, text/xml, application/json, text/plain, */*'
    }).then(function (text) {
      message.respond({ returnValue: true, text: text });
    }).catch(function (err) {
      message.respond({ returnValue: false,
        code: err.code || 'network',
        error: 'Source feed could not be downloaded on the TV.' });
    });
  });

  service.register('getStreamDiagnostics', function (message) {
    message.respond(streamProxy.getDiagnostics());
  });

  service.register('refreshPlaylist', function (message) {
    trackSubscription(message);
    job.refresh(message.payload || {}).then(function (snapshot) {
      message.respond(Object.assign({}, snapshot, {
        credentials: job.credentials || undefined
      }));
    }).catch(function (err) {
      message.respond({
        returnValue: false, status: 'error', stage: 'error',
        error: job.state.error || String(err && err.message || err),
        code: job.state.code || err.code || 'network'
      });
    });
  });

  service.register('getSeriesInfo', function (message) {
    var p = message.payload || {};
    job.getSeriesInfo(p.seriesId).then(function (result) {
      message.respond(Object.assign({ returnValue: true }, result));
    }).catch(function (err) {
      message.respond({
        returnValue: false, code: err.code || 'network',
        error: String(err && err.message || err)
      });
    });
  });

  service.register('getSubtitles', function (message) {
    var p = message.payload || {};
    providerQueue.run(function () { return job.getSubtitles(p.kind, p.refId); }).then(function (result) {
      message.respond(Object.assign({ returnValue: true }, result));
    }).catch(function () {
      message.respond({ returnValue: true, subtitles: [] });
    });
  });

  service.register('getSubtitleText', function (message) {
    var p = message.payload || {};
    providerQueue.run(function () { return job.getSubtitleText(p.urlTemplate); }).then(function (result) {
      message.respond(Object.assign({ returnValue: true }, result));
    }).catch(function (err) {
      message.respond({
        returnValue: false, code: err.code || 'network',
        error: 'Subtitle file could not be loaded.'
      });
    });
  });

  service.register('getEmbeddedSubtitles', function (message) {
    var p = message.payload || {};
    providerQueue.run(function () {
      return job.getEmbeddedSubtitles(p.urlTemplate);
    }).then(function (result) {
      message.respond(Object.assign({ returnValue: true }, result));
    }).catch(function () {
      message.respond({ returnValue: true, subtitles: [] });
    });
  });

  service.register('getEmbeddedSubtitleText', function (message) {
    var p = message.payload || {};
    providerQueue.run(function () {
      return job.getEmbeddedSubtitleText(p.urlTemplate, p.trackNumber,
        p.atSeconds, p.durationSeconds, p.maxMs);
    })
      .then(function (result) {
        message.respond(Object.assign({ returnValue: true }, result));
      }).catch(function (err) {
        message.respond({
          returnValue: false, code: err.code || 'network',
          error: 'Embedded subtitles could not be loaded.'
        });
      });
  });

  /* Pipeline subtitles via com.webos.media, service-side. */
  service.register('getPipelineSubtitles', function (message) {
    var p = message.payload || {};
    mediaSubtitles.discover(p.mediaId, 8000).then(function (tracks) {
      message.respond({ returnValue: true, subtitles: tracks,
        diag: tracks.length ? 'found ' + tracks.length : 'no_tracks' });
    }).catch(function () {
      message.respond({ returnValue: true, subtitles: [],
        diag: 'luna_error' });
    });
  });
  service.register('selectPipelineSubtitle', function (message) {
    var p = message.payload || {};
    var done = function (r) {
      message.respond(Object.assign({ returnValue: true }, r));
    };
    if (Array.isArray(p.demuxTracks) && p.demuxTracks.length) {
      mediaSubtitles.selectDemux(p.mediaId, p.demuxTracks,
        p.chosen || {}).then(done).catch(function () {
          done({ ok: false, index: -1, pipelineTracks: 0 });
        });
    } else {
      mediaSubtitles.select(p.mediaId, p.index).then(function (ok) {
        done({ ok: ok, index: Number(p.index), pipelineTracks: 0 });
      });
    }
  });
  service.register('disablePipelineSubtitles', function (message) {
    var p = message.payload || {};
    mediaSubtitles.disable(p.mediaId).then(function (ok) {
      message.respond({ returnValue: true, ok: ok });
    });
  });

  service.register('clear', function (message) {
    streamProxy.stop();
    streamProxy.imageCache.clear();
    streamProbe.clearCache();
    var cleared = job.clear(); store.wipeAll(); message.respond(cleared);
  });
}

var service = null;
try {
  var Service = require('webos-service');
  service = new Service(SERVICE_ID);
  register(service);
} catch (e) {
  /* Off-TV (tests/dev): handlers stay importable, no Luna bus. */
  service = null;
}

module.exports = {
  register: register, job: job, streamProxy: streamProxy,
  streamProbe: streamProbe, providerQueue: providerQueue,
  mediaSubtitles: mediaSubtitles,
  SERVICE_ID: SERVICE_ID, VERSION: VERSION
};
