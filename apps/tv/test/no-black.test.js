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
 assert.match(html,/0\.6\.20/);});
test('snapshot while playing, luminance-validated, cover delayed hide',()=>{
 assert.match(app,/snapTimer=setInterval\(snapshot,4000\)/);
 assert.match(app,/black frame: keep old\/poster/);
 assert.match(app,/hideCoverSoon/);
 assert.match(app,/playerPosterTitle/);});
test('soft recovery no seek; MSE first live, larger buffer',()=>{
 assert.doesNotMatch(app,/seamless resume'\);\n\s+seekLiveEdge/);
 assert.match(app,/activeHls\.startLoad/);
 assert.match(app,/maxBufferLength:90/);
 assert.match(app,/liveSyncDurationCount:6/);
 assert.ok(app.indexOf("engine:'mse',proxy:true,\n      label:'proxy MSE")<app.indexOf("engine:'native',proxy:true,"));});
test('proxy coalesces prefetch, 48MB cache, last 3',()=>{
 assert.match(proxy,/prefetchWaiters/);
 assert.match(proxy,/finishPrefetch/);
 assert.match(proxy,/48 \* 1024 \* 1024/);
 assert.match(proxy,/uris\.slice\(-3\)/);});
