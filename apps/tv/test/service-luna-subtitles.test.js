'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..', '..', '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const { MediaSubtitles, parseSourceInfo, mapDemuxToPipeline } =
  require('../../webos-service/com.kanalisto.app.service/' +
    'lib/media-subtitles.js');

function fakeService(sourceInfo) {
  const calls = [];
  return {
    calls,
    call(uri, params, cb) {
      calls.push([uri, params]);
      setTimeout(() => cb({ payload: { returnValue: true } }), 0);
    },
    subscribe(uri, params) {
      calls.push([uri, params]);
      const handlers = {};
      setTimeout(() => {
        if (handlers.response) handlers.response({ payload: {
          returnValue: true, sourceInfo } });
      }, 0);
      return { on(name, fn) { handlers[name] = fn; },
        cancel() {} };
    }
  };
}

test('0.6.53 service-side luna: parse + index mapping', () => {
  const pipe = parseSourceInfo({ sourceInfo: { tracks: [
    { type: 'video', index: 1 },
    { type: 'audio', index: 2, language: 'eng' },
    { type: 'text', index: 3, language: 'por' },
    { type: 'text', index: 4, language: 'eng', label: 'English' },
    { type: 'text', index: 5, language: 'eng', label: 'Forced' },
  ] } });
  /* Stream indexes kept, select index is text ordinal. */
  assert.deepEqual(pipe.map((t) => [t.lunaIndex, t.streamIndex]),
    [[0, 3], [1, 4], [2, 5]]);
  const demux = [
    { trackNumber: 3, language: 'por', label: 'Portuguese' },
    { trackNumber: 4, language: 'eng', label: 'English' },
    { trackNumber: 5, language: 'eng', label: 'Forced' },
  ];
  const mapped = mapDemuxToPipeline(demux, pipe);
  assert.deepEqual(mapped.map((t) => t.lunaIndex), [0, 1, 2]);
  assert.ok(mapped.every((t) => t.mapped));
  /* No sourceInfo (list read while loads): demux order maps. */
  const unmapped = mapDemuxToPipeline(demux, []);
  assert.deepEqual(unmapped.map((t) => t.lunaIndex), [0, 1, 2]);
  assert.ok(unmapped.every((t) => !t.mapped));
});

test('0.6.53 service switches pipeline: enable/select/enable',
  async () => {
    const svc = fakeService({ text: [
      { index: 3, language: 'por' },
      { index: 4, language: 'eng', label: 'English' }] });
    const media = new MediaSubtitles(svc);
    const demux = [
      { trackNumber: 3, language: 'por' },
      { trackNumber: 4, language: 'eng', label: 'English' }];
    const r = await media.selectDemux('media-9', demux,
      { trackNumber: 4 });
    assert.equal(r.ok, true);
    assert.equal(r.index, 1);
    assert.equal(r.pipelineTracks, 2);
    const methods = svc.calls.map((c) => c[0].split('/').pop());
    assert.deepEqual(methods, ['subscribe', 'setSubtitleEnable',
      'selectTrack', 'setSubtitleEnable']);
    const select = svc.calls.find(
      (c) => c[0].endsWith('/selectTrack'))[1];
    assert.deepEqual(select,
      { mediaId: 'media-9', type: 'text', index: 1 });
    assert.equal(await media.disable('media-9'), true);
  });

test('0.6.53 wiring: service methods, app delegation, synthetic',
  () => {
    const svc = read(
      'apps/webos-service/com.kanalisto.app.service/service.js');
    assert.match(svc, /register\('getPipelineSubtitles'/);
    assert.match(svc, /register\('selectPipelineSubtitle'/);
    assert.match(svc, /mediaSubtitles\.attach\(service\)/);
    const services = JSON.parse(read(
      'apps/webos-service/com.kanalisto.app.service/services.json'));
    const names = services.services[0].commands.map((c) => c.name);
    assert.ok(names.includes('selectPipelineSubtitle'));
    assert.ok(names.includes('getEmbeddedSubtitles'));
    const tv = read('apps/webos/js/tv-service.js');
    assert.match(tv, /selectPipelineSubtitle/);
    const media = read('apps/webos/js/media-subtitles.js');
    assert.match(media, /KanalistoTvService\.getPipelineSubtitles/);
    assert.match(media, /KanalistoTvService\.selectPipelineSubtitle/);
    const app = read('apps/webos/js/app.js');
    assert.match(app, /lunaSynthetic:true/);
    assert.match(app, /t\.luna\?'TV'/);
    assert.equal(JSON.parse(read('apps/webos/appinfo.json')).version,
      '0.6.63');
  });
