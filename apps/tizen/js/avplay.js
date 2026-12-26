'use strict';
/* Kanalisto Samsung AVPlay adapter (webapis.avplay).
 *
 * Single responsibility: translate the app's small player interface to
 * Samsung's AVPlay state machine. No UI, no catalogue, no URL policy —
 * callers hand in one plain stream URL and event handlers.
 *
 *   play(url, { onPlaying, onError(msg), onEnded, onBuffering(bool),
 *               onTime(sec), onSubtitleText(text) }) -> Promise
 *     Resolves once prepareAsync succeeded and playback was started;
 *     rejects (and calls onError) if opening/preparing fails. Errors
 *     after playback started only reach onError.
 *   stop() / pause() / resume() / seekBy(sec) / seekTo(sec)
 *   currentTime() / duration()  — seconds; duration() is 0 when AVPlay
 *     reports 0/unknown (live streams), never Infinity, so UI progress
 *     math stays finite; callers treat 0 as "live / unknown".
 *   paused() / available() / state()
 *   tracks() -> [{ type:'TEXT'|'AUDIO', index, language, label }]
 *   selectTextTrack(index | -1 for off) / selectAudioTrack(index)
 *
 * AVPlay is looked up lazily on every call: webapis.js is provided by
 * the TV ($WEBAPIS/webapis/webapis.js) and may load after this file.
 * Every native call is guarded — AVPlay throws on invalid state
 * transitions, and a player error must never take the app down.
 *
 * UMD: window.KanalistoAvPlay in the TV app, module.exports under Node.
 * The exported object is the default instance (real global) with
 * createAvPlay(env) attached so tests inject a fake webapis.
 */
(function (global) {
  var DISPLAY_WIDTH = 1920;
  var DISPLAY_HEIGHT = 1080;
  var DISPLAY_METHOD = 'PLAYER_DISPLAY_MODE_AUTO_ASPECT_RATIO';

  function createAvPlay(env) {
    var root = env || global;
    var handlers = {};
    var pausedFlag = false;

    function av() {
      if (root.webapis && root.webapis.avplay) return root.webapis.avplay;
      return root.avplay || null;
    }
    function available() {
      var a = av();
      return !!(a && typeof a.open === 'function' &&
                typeof a.play === 'function');
    }
    function state() {
      var a = av();
      if (!a || typeof a.getState !== 'function') return 'NONE';
      try { return String(a.getState() || 'NONE'); } catch (e) { return 'NONE'; }
    }
    function emit(name, arg) {
      var fn = handlers[name];
      if (typeof fn !== 'function') return;
      try { fn(arg); } catch (e) { /* app handler must not break playback */ }
    }
    function tryCall(fn) {
      try { fn(); return true; } catch (e) { return false; }
    }

    /* AVPlay allows open() only from NONE/IDLE. From anything else,
       stop (when playing/paused/ready) and close first. */
    function closeIfNeeded(a) {
      var s = state();
      if (s === 'NONE' || s === 'IDLE') return;
      if (s === 'PLAYING' || s === 'PAUSED' || s === 'READY') {
        tryCall(function () { a.stop(); });
      }
      tryCall(function () { a.close(); });
    }

    function play(url, nextHandlers) {
      handlers = nextHandlers || {};
      pausedFlag = false;
      return new Promise(function (resolve, reject) {
        var settled = false;
        function fail(err) {
          var msg = err && err.message ? err.message : String(err || 'Playback error');
          emit('onError', msg);
          if (!settled) { settled = true; reject(new Error(msg)); }
        }
        var a = av();
        if (!available()) { fail(new Error('AVPlay unavailable')); return; }
        if (!url) { fail(new Error('No stream URL')); return; }

        var listener = {
          onbufferingstart: function () { emit('onBuffering', true); },
          onbufferingprogress: function () { emit('onBuffering', true); },
          onbufferingcomplete: function () { emit('onBuffering', false); },
          oncurrentplaytime: function (ms) { emit('onTime', (Number(ms) || 0) / 1000); },
          onstreamcompleted: function () { emit('onEnded'); },
          onevent: function () { /* informational only */ },
          onerror: function (eventType) { fail(eventType); },
          onerrormsg: function (eventType, eventMsg) {
            fail(eventMsg || eventType);
          },
          onsubtitlechange: function (duration, text) {
            emit('onSubtitleText', text == null ? '' : String(text));
          }
        };

        try {
          closeIfNeeded(a);
          a.open(String(url));
          a.setListener(listener);
          a.setDisplayRect(0, 0, DISPLAY_WIDTH, DISPLAY_HEIGHT);
          /* Not every model year supports display methods; aspect-ratio
             handling is a nicety, never a reason to fail playback. */
          if (typeof a.setDisplayMethod === 'function') {
            tryCall(function () { a.setDisplayMethod(DISPLAY_METHOD); });
          }
          a.prepareAsync(function () {
            try {
              a.play();
            } catch (e) { fail(e); return; }
            pausedFlag = false;
            emit('onPlaying');
            if (!settled) { settled = true; resolve(); }
          }, fail);
        } catch (e) {
          fail(e);
        }
      });
    }

    /* stop() is only valid from PLAYING/PAUSED/READY; close() returns
       the player to NONE so the next open() is legal. */
    function stop() {
      var a = av();
      handlers = {};
      pausedFlag = false;
      if (!a) return false;
      var s = state();
      if (s === 'NONE') return false;
      if (s === 'PLAYING' || s === 'PAUSED' || s === 'READY') {
        tryCall(function () { a.stop(); });
      }
      return tryCall(function () { a.close(); });
    }

    function pause() {
      var a = av();
      if (!a) return false;
      var s = state();
      if (s !== 'PLAYING' && s !== 'NONE') return false;
      if (!tryCall(function () { a.pause(); })) return false;
      pausedFlag = true;
      return true;
    }

    function resume() {
      var a = av();
      if (!a) return false;
      var s = state();
      if (s !== 'PAUSED' && s !== 'READY' && s !== 'NONE') return false;
      if (!tryCall(function () { a.play(); })) return false;
      pausedFlag = false;
      return true;
    }

    /* Mini player (0.6.92): AVPlay is a hardware plane, so PiP is a
       display-rect move, not CSS. Fullscreen rect restored on expand
       and on every play(). */
    function setDisplayRect(x, y, w, h) {
      var a = av();
      if (!a || typeof a.setDisplayRect !== 'function') return false;
      return tryCall(function () {
        a.setDisplayRect(Math.round(x), Math.round(y),
          Math.round(w), Math.round(h));
      });
    }

    function paused() {
      var s = state();
      if (s === 'PAUSED') return true;
      if (s === 'PLAYING') return false;
      return pausedFlag;
    }

    function seekable() {
      var s = state();
      return s === 'PLAYING' || s === 'PAUSED' || s === 'READY' || s === 'NONE';
    }
    function seekTo(sec) {
      var a = av();
      if (!a || typeof a.seekTo !== 'function' || !seekable()) return false;
      var ms = Math.max(0, Math.round((Number(sec) || 0) * 1000));
      return tryCall(function () {
        a.seekTo(ms, function () {}, function (err) { emit('onError', String(err)); });
      });
    }
    function seekBy(sec) {
      var a = av();
      var delta = Number(sec) || 0;
      if (!a || !delta || !seekable()) return false;
      var ms = Math.round(Math.abs(delta) * 1000);
      if (delta > 0 && typeof a.jumpForward === 'function') {
        return tryCall(function () { a.jumpForward(ms); });
      }
      if (delta < 0 && typeof a.jumpBackward === 'function') {
        return tryCall(function () { a.jumpBackward(ms); });
      }
      return seekTo(currentTime() + delta);
    }

    function currentTime() {
      var a = av();
      if (!a || typeof a.getCurrentTime !== 'function') return 0;
      try { return Math.max(0, (Number(a.getCurrentTime()) || 0) / 1000); }
      catch (e) { return 0; }
    }
    function duration() {
      var a = av();
      if (!a || typeof a.getDuration !== 'function') return 0;
      try {
        var ms = Number(a.getDuration()) || 0;
        return ms > 0 ? ms / 1000 : 0; /* 0 = live / unknown */
      } catch (e) { return 0; }
    }

    /* getTotalTrackInfo(): [{ type, index, extra_info }] where
       extra_info is a JSON string, e.g.
       '{"track_lang":"eng","track_title":"English"}'. It is missing or
       malformed on some models — tolerate both. VIDEO tracks are not
       selectable through this interface and are filtered out. */
    function tracks() {
      var a = av();
      if (!a || typeof a.getTotalTrackInfo !== 'function') return [];
      var raw;
      try { raw = a.getTotalTrackInfo() || []; } catch (e) { return []; }
      var out = [];
      raw.forEach(function (track) {
        if (!track || (track.type !== 'TEXT' && track.type !== 'AUDIO')) return;
        var extra = {};
        if (track.extra_info) {
          if (typeof track.extra_info === 'object') extra = track.extra_info;
          else {
            try { extra = JSON.parse(track.extra_info) || {}; } catch (e) { extra = {}; }
          }
        }
        var language = extra.track_lang || extra.language || extra.lang || '';
        out.push({
          type: track.type,
          index: track.index,
          language: String(language),
          label: String(extra.track_title || extra.title || extra.label || language || '')
        });
      });
      return out;
    }

    /* index -1 (or null/undefined) turns subtitles off: AVPlay has no
       "select none", setSilentSubtitle(true) hides them instead. */
    function selectTextTrack(index) {
      var a = av();
      if (!a) return false;
      if (index == null || Number(index) < 0) {
        if (typeof a.setSilentSubtitle !== 'function') return false;
        return tryCall(function () { a.setSilentSubtitle(true); });
      }
      if (typeof a.setSelectTrack !== 'function') return false;
      var ok = tryCall(function () { a.setSelectTrack('TEXT', Number(index)); });
      if (ok && typeof a.setSilentSubtitle === 'function') {
        tryCall(function () { a.setSilentSubtitle(false); });
      }
      return ok;
    }

    function selectAudioTrack(index) {
      var a = av();
      if (!a || typeof a.setSelectTrack !== 'function' || index == null) return false;
      return tryCall(function () { a.setSelectTrack('AUDIO', Number(index)); });
    }

    return {
      available: available,
      play: play,
      stop: stop,
      pause: pause,
      resume: resume,
      paused: paused,
      seekBy: seekBy,
      seekTo: seekTo,
      currentTime: currentTime,
      duration: duration,
      state: state,
      tracks: tracks,
      selectTextTrack: selectTextTrack,
      selectAudioTrack: selectAudioTrack,
      setDisplayRect: setDisplayRect
    };
  }

  var api = createAvPlay(global);
  api.createAvPlay = createAvPlay;

  global.KanalistoAvPlay = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
