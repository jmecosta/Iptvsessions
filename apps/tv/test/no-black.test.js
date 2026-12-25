const test=require('node:test'),assert=require('node:assert'),fs=require('node:fs');
const app=fs.readFileSync('apps/webos/js/app.js','utf8');
const html=fs.readFileSync('apps/webos/index.html','utf8');
const css=fs.readFileSync('apps/webos/css/style.css','utf8');
const proxy=fs.readFileSync('apps/webos-service/com.kanalisto.app.service/lib/stream-proxy.js','utf8');
test('freeze+poster inside player above video below overlay',()=>{
 assert.ok(html.indexOf('id="freezeFrame"')>html.indexOf('id="player"'));
 assert.ok(html.indexOf('id="freezeFrame"')<html.indexOf('id="playerOverlay"'));
 assert.match(css,/\.freezeFrame\{[^}]*z-index:2/);
 assert.match(css,/\.playerPoster\{[^}]*z-index:1/);
 assert.match(html,/0\.6\.26/);});
test('snapshot while playing, luminance-validated, cover delayed hide',()=>{
 assert.match(app,/snapTimer=setInterval\(snapshot,4000\)/);
 assert.match(app,/black frame: keep old\/poster/);
 assert.match(app,/hideCoverSoon/);
 assert.match(app,/playerPosterTitle/);});
test('0.6.24 native-first proven profile, MSE fallback only',()=>{
 assert.doesNotMatch(app,/seamless resume'\);\n\s+seekLiveEdge/);
 assert.match(app,/activeHls\.startLoad/);
 assert.match(app,/maxBufferLength:30/);
 assert.match(app,/liveSyncDurationCount:3/);
 const prof=app.slice(app.indexOf('function profileCandidates'));
 assert.ok(prof.indexOf("engine:'native',proxy:true,")<prof.indexOf("engine:'mse',"));
 assert.equal((prof.match(/label:'proxy MSE/g)||[]).length,1);
 assert.match(app,/coverDelayTimer=setTimeout/);
 assert.doesNotMatch(app+html,/Reconnecting\\\\u2026/);});
test('0.6.24 no prefetch competing for connection limit',()=>{
 assert.doesNotMatch(proxy,/self\.prefetchSegments\(text/);
 assert.match(proxy,/prefetchWaiters/);
 assert.match(proxy,/finishPrefetch/);
 assert.match(proxy,/48 \* 1024 \* 1024/);
 assert.match(proxy,/uris\.slice\(-3\)/);});
