'use strict';
/* 0.6.34: streams still took ~a minute and stopped. Research: webOS
   has ONE hardware media pipeline; hls.js/MSE transmuxes TS->fMP4 in
   JS on the TV CPU and feeds the same decoder — a stall source.
   Native HLS only, proper src-swap teardown, bps.start, timing diag. */
const test=require('node:test'),assert=require('node:assert/strict'),
 fs=require('node:fs'),path=require('node:path');
const root=path.join(__dirname,'../../..');
const read=p=>fs.readFileSync(path.join(root,p),'utf8');
const P=require(path.join(root,'apps/webos/js/player.js'));
const app=read('apps/webos/js/app.js'),html=read('apps/webos/index.html');

test('mediaOption bps.start start bitrate',()=>{
 assert.equal(P.START_BPS,2500000);
 const opt=JSON.parse(decodeURI(P.mediaOption('HLS')));
 assert.equal(opt.mediaTransportType,'HLS');
 assert.equal(opt.option.adaptiveStreaming.bps.start,2500000);
 assert.equal(opt.option.adaptiveStreaming.maxWidth,1920);
 assert.ok(!('drm' in opt.option));});

test('no MSE candidates anywhere live/VOD, hls.js not loaded',()=>{
 assert.doesNotMatch(app,/activeHls|destroyHls|new Hls|engine:'mse'|proxy MSE|direct MSE|direct HLS MSE/);
 assert.doesNotMatch(html,/hls\.light/);
 assert.match(app,/native-only/);
 // Native candidates remain for live and VOD.
 assert.match(app,/direct HLS native/);
 assert.match(app,/proxy HLS native/);
 assert.match(app,/direct file native/);
 assert.match(app,/proxy file native/);});

test('one-pipeline teardown src-swap+load every transition',()=>{
 assert.match(app,/function teardownVideo\(v\)\{[\s\S]*?v\.onerror=null[\s\S]*?v\.pause\(\);v\.removeAttribute\('src'\);v\.innerHTML='';v\.load\(\);/);
 // Teardown before candidate handlers attach, then source+load+play.
 const load=app.slice(app.indexOf('function load(isRecovery)'),
  app.indexOf('load(false);}'));
 assert.ok(load.indexOf('teardownVideo(v);')<load.indexOf('v.onprogress='));
 assert.match(load,/appendChild\(src\);v\.load\(\);[\s\S]*?v\.play\(\)/);
 // Zap/start, next-candidate, close, re-probe all teardown.
 assert.ok((app.match(/teardownVideo\(v\)/g)||[]).length>=6);
 // Raw teardown sequence exists only inside teardownVideo itself.
 assert.equal((app.match(/removeAttribute\('src'\)/g)||[]).length,1);});

test('diagnostics timing milestones',()=>{
 assert.match(P.formatTiming({totalMs:900,probeMs:100,candidateMs:120,
  progressMs:300,metadataMs:500,canplayMs:700,playingMs:900}),
  /Timing: total 900ms · probe 100ms · candidate 120ms · progress 300ms · metadata 500ms · canplay 700ms · playing 900ms · start 2\.5Mbps native-only/);
 assert.match(app,/markTiming\('progressMs'\)/);
 assert.match(app,/markTiming\('metadataMs'\)/);
 assert.match(app,/markTiming\('canplayMs'\)/);
 assert.match(app,/markTiming\('playingMs'\)/);
 assert.match(app,/timing\.probeMs=Date\.now\(\)-probeStartedAt/);
 assert.match(app,/timingLine\(\),/);});

test('version 0.6.52',()=>{
 assert.equal(JSON.parse(read('apps/webos/appinfo.json')).version,'0.6.58');
 assert.match(html,/0\.6\.58/);});
