'use strict';
/* Samsung Tizen platform + AVPlay adapters, driven through injected
   fakes (no real tizen/webapis globals, no real stream URLs). */
const assert = require('node:assert');
const platformModule = require('../../tizen/js/platform.js');
const avplayModule = require('../../tizen/js/avplay.js');
const { createPlatform } = platformModule;
const { createAvPlay } = avplayModule;

/* ---------- platform.js ---------- */

// Default instance: identity fields + window-global export.
{
  assert.equal(platformModule.deviceName, 'Samsung TV');
  assert.equal(platformModule.platform, 'tizen');
  assert.equal(platformModule.plainSourceTypes, true);
  assert.equal(globalThis.KanalistoPlatform, platformModule);
}

// No tizen global (desktop browser): no registration, exit falls back
// to window.close.
{
  let closed = 0;
  const p = createPlatform({ window: { close() { closed++; } } });
  assert.equal(p.isTizen, false);
  assert.deepEqual(p.registerKeys(), []);
  assert.equal(p.exitApp(), true);
  assert.equal(closed, 1);
}

// With tizen: batch registration of the media/channel/colour keys and
// exit through the application API.
{
  const batches = [];
  let exited = 0;
  const p = createPlatform({
    tizen: {
      tvinputdevice: { registerKeyBatch(keys) { batches.push(keys); } },
      application: {
        getCurrentApplication() { return { exit() { exited++; } }; },
      },
    },
    window: { close() { throw new Error('must not fall back'); } },
  });
  assert.equal(p.isTizen, true);
  const registered = p.registerKeys();
  assert.equal(batches.length, 1);
  for (const key of ['MediaPlay', 'MediaPause', 'MediaPlayPause',
    'MediaFastForward', 'MediaRewind', 'MediaStop', 'ChannelUp',
    'ChannelDown', 'Info', 'ColorF0Red', 'ColorF1Green',
    'ColorF2Yellow', 'ColorF3Blue']) {
    assert.ok(batches[0].includes(key), `registers ${key}`);
    assert.ok(registered.includes(key), `returns ${key}`);
  }
  assert.equal(p.exitApp(), true);
  assert.equal(exited, 1);
}

// Batch rejected (a key the model lacks): fall back to per-key
// registration and return only the keys that stuck.
{
  const p = createPlatform({
    tizen: {
      tvinputdevice: {
        registerKeyBatch() { throw new Error('unsupported key'); },
        registerKey(key) {
          if (key === 'Info') throw new Error('unsupported key');
        },
      },
    },
  });
  const registered = p.registerKeys();
  assert.ok(registered.includes('MediaPlay'));
  assert.ok(!registered.includes('Info'));
}

// Tizen present but application exit throws: still falls back.
{
  let closed = 0;
  const p = createPlatform({
    tizen: {
      application: {
        getCurrentApplication() { throw new Error('no app'); },
      },
    },
    window: { close() { closed++; } },
  });
  assert.equal(p.exitApp(), true);
  assert.equal(closed, 1);
}

/* ---------- avplay.js ---------- */

/* Fake webapis.avplay: records every call, walks the AVPlay state
   machine (NONE -> IDLE -> READY -> PLAYING/PAUSED), and lets tests
   drive prepareAsync success/failure. */
function fakeAvPlay(options = {}) {
  const calls = [];
  const fake = {
    calls,
    listener: null,
    state: options.state || 'NONE',
    currentMs: options.currentMs || 0,
    durationMs: options.durationMs || 0,
    trackInfo: options.trackInfo || [],
    prepareError: options.prepareError || null,
    record(name, ...args) { calls.push([name, ...args]); },
    open(url) { this.record('open', url); this.state = 'IDLE'; },
    setListener(listener) { this.record('setListener'); this.listener = listener; },
    setDisplayRect(...args) { this.record('setDisplayRect', ...args); },
    setDisplayMethod(method) { this.record('setDisplayMethod', method); },
    prepareAsync(ok, err) {
      this.record('prepareAsync');
      if (this.prepareError) { err(this.prepareError); return; }
      this.state = 'READY';
      ok();
    },
    play() { this.record('play'); this.state = 'PLAYING'; },
    pause() { this.record('pause'); this.state = 'PAUSED'; },
    stop() { this.record('stop'); this.state = 'IDLE'; },
    close() { this.record('close'); this.state = 'NONE'; },
    seekTo(ms, ok) { this.record('seekTo', ms); this.currentMs = ms; if (ok) ok(); },
    jumpForward(ms) { this.record('jumpForward', ms); this.currentMs += ms; },
    jumpBackward(ms) { this.record('jumpBackward', ms); this.currentMs -= ms; },
    getDuration() { return this.durationMs; },
    getCurrentTime() { return this.currentMs; },
    getState() { return this.state; },
    getTotalTrackInfo() { return this.trackInfo; },
    setSelectTrack(type, index) { this.record('setSelectTrack', type, index); },
    setSilentSubtitle(silent) { this.record('setSilentSubtitle', silent); },
  };
  return fake;
}
const names = (fake) => fake.calls.map((c) => c[0]);

async function main() {
  assert.equal(globalThis.KanalistoAvPlay, avplayModule);

  // Unavailable without webapis: play rejects and reports via onError,
  // every other call is a safe no-op.
  {
    const player = createAvPlay({});
    assert.equal(player.available(), false);
    let error = null;
    await assert.rejects(
      player.play('https://example.invalid/movie.mp4',
        { onError(msg) { error = msg; } }),
      /AVPlay unavailable/);
    assert.match(error, /AVPlay unavailable/);
    assert.equal(player.stop(), false);
    assert.equal(player.pause(), false);
    assert.equal(player.resume(), false);
    assert.equal(player.seekTo(10), false);
    assert.equal(player.currentTime(), 0);
    assert.equal(player.duration(), 0);
    assert.deepEqual(player.tracks(), []);
    assert.equal(player.selectTextTrack(0), false);
    assert.equal(player.selectAudioTrack(0), false);
  }

  // Play flow order + listener event mapping.
  {
    const fake = fakeAvPlay({ durationMs: 3600000 });
    const player = createAvPlay({ webapis: { avplay: fake } });
    assert.equal(player.available(), true);
    const events = [];
    await player.play('https://example.invalid/movie.mp4', {
      onPlaying() { events.push(['playing']); },
      onBuffering(b) { events.push(['buffering', b]); },
      onTime(sec) { events.push(['time', sec]); },
      onSubtitleText(text) { events.push(['subtitle', text]); },
      onEnded() { events.push(['ended']); },
      onError(msg) { events.push(['error', msg]); },
    });
    assert.deepEqual(names(fake),
      ['open', 'setListener', 'setDisplayRect', 'setDisplayMethod',
       'prepareAsync', 'play']);
    assert.deepEqual(fake.calls[0], ['open', 'https://example.invalid/movie.mp4']);
    assert.deepEqual(fake.calls[2], ['setDisplayRect', 0, 0, 1920, 1080]);
    assert.deepEqual(fake.calls[3],
      ['setDisplayMethod', 'PLAYER_DISPLAY_MODE_AUTO_ASPECT_RATIO']);
    assert.deepEqual(events, [['playing']]);
    assert.equal(player.state(), 'PLAYING');
    assert.equal(player.paused(), false);
    assert.equal(player.duration(), 3600);

    fake.listener.onbufferingstart();
    fake.listener.onbufferingprogress(50);
    fake.listener.onbufferingcomplete();
    fake.listener.oncurrentplaytime(90500);
    fake.listener.onsubtitlechange(2000, 'Hello');
    fake.listener.onstreamcompleted();
    assert.deepEqual(events.slice(1), [
      ['buffering', true], ['buffering', true], ['buffering', false],
      ['time', 90.5], ['subtitle', 'Hello'], ['ended'],
    ]);

    // Pause/resume respect state; seek converts seconds to ms.
    assert.equal(player.pause(), true);
    assert.equal(player.paused(), true);
    assert.equal(player.pause(), false); // already paused
    assert.equal(player.resume(), true);
    assert.equal(player.paused(), false);
    assert.equal(player.seekTo(120), true);
    assert.equal(player.currentTime(), 120);
    assert.equal(player.seekTo(-5), true); // clamped to 0
    assert.equal(player.currentTime(), 0);
    assert.equal(player.seekBy(30), true);
    assert.equal(player.seekBy(-10), true);
    assert.deepEqual(fake.calls.filter((c) => c[0].startsWith('jump')),
      [['jumpForward', 30000], ['jumpBackward', 10000]]);

    // Stop from PLAYING: stop + close, back to NONE.
    fake.calls.length = 0;
    assert.equal(player.stop(), true);
    assert.deepEqual(names(fake), ['stop', 'close']);
    assert.equal(player.state(), 'NONE');
    assert.equal(player.stop(), false); // already NONE: no native calls
    assert.deepEqual(names(fake), ['stop', 'close']);
  }

  // Live/unknown duration reports 0 (documented), never Infinity.
  {
    const fake = fakeAvPlay({ durationMs: 0 });
    const player = createAvPlay({ webapis: { avplay: fake } });
    assert.equal(player.duration(), 0);
  }

  // Playing a second stream closes the previous one first; stop from
  // IDLE closes without an (invalid) stop call.
  {
    const fake = fakeAvPlay();
    const player = createAvPlay({ webapis: { avplay: fake } });
    await player.play('https://example.invalid/one.mp4', {});
    fake.calls.length = 0;
    await player.play('https://example.invalid/two.mp4', {});
    assert.deepEqual(names(fake).slice(0, 3), ['stop', 'close', 'open']);

    fake.state = 'IDLE';
    fake.calls.length = 0;
    assert.equal(player.stop(), true);
    assert.deepEqual(names(fake), ['close']);
  }

  // prepareAsync failure: promise rejects, onError fires once.
  {
    const fake = fakeAvPlay({ prepareError: 'PLAYER_ERROR_CONNECTION_FAILED' });
    const player = createAvPlay({ webapis: { avplay: fake } });
    const errors = [];
    await assert.rejects(
      player.play('https://example.invalid/movie.mp4',
        { onError(msg) { errors.push(msg); } }),
      /PLAYER_ERROR_CONNECTION_FAILED/);
    assert.deepEqual(errors, ['PLAYER_ERROR_CONNECTION_FAILED']);
    assert.ok(!names(fake).includes('play'));
  }

  // Tracks: VIDEO filtered out, extra_info JSON parsed, malformed
  // extra_info tolerated.
  {
    const fake = fakeAvPlay({
      trackInfo: [
        { type: 'VIDEO', index: 0, extra_info: '{"width":1920}' },
        { type: 'AUDIO', index: 1,
          extra_info: '{"track_lang":"eng","track_title":"English"}' },
        { type: 'TEXT', index: 2, extra_info: '{"track_lang":"fin"}' },
        { type: 'TEXT', index: 3, extra_info: 'not json' },
        { type: 'TEXT', index: 4 },
      ],
    });
    const player = createAvPlay({ webapis: { avplay: fake } });
    assert.deepEqual(player.tracks(), [
      { type: 'AUDIO', index: 1, language: 'eng', label: 'English' },
      { type: 'TEXT', index: 2, language: 'fin', label: 'fin' },
      { type: 'TEXT', index: 3, language: '', label: '' },
      { type: 'TEXT', index: 4, language: '', label: '' },
    ]);

    // Subtitle select unsilences; -1 silences without selecting.
    assert.equal(player.selectTextTrack(2), true);
    assert.deepEqual(fake.calls.slice(-2),
      [['setSelectTrack', 'TEXT', 2], ['setSilentSubtitle', false]]);
    assert.equal(player.selectTextTrack(-1), true);
    assert.deepEqual(fake.calls.slice(-1), [['setSilentSubtitle', true]]);
    assert.equal(player.selectAudioTrack(1), true);
    assert.deepEqual(fake.calls.slice(-1), [['setSelectTrack', 'AUDIO', 1]]);
  }

  console.log('tizen-platform.test.js: all assertions passed');
}

main().catch((err) => { console.error(err); process.exit(1); });
