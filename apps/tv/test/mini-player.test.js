'use strict';
const test=require('node:test');const assert=require('node:assert/strict');
const fs=require('node:fs');const path=require('node:path');
const root=path.join(__dirname,'..','..','..');
const read=p=>fs.readFileSync(path.join(root,p),'utf8');
/* Mini player (0.6.98): stream keeps playing in the corner while the
   user navigates the TV app and syncs content from the phone. Back
   minimizes instead of stopping; sync deferred in fullscreen flushes
   in mini; Samsung AVPlay moves its hardware plane. */
for(const app of ['apps/webos/js/app.js','apps/tizen/js/app.js']){
 test(app+': back/browse minimizes, stop is explicit',()=>{
  const t=read(app);
  assert.match(t,/function minimizePlayer\(\)/);
  assert.match(t,/function expandPlayer\(\)/);
  assert.match(t,/if\(playerFullscreen\(\)\)\{minimizePlayer\(\);return;\}/);
  assert.doesNotMatch(t,/if\(playerOpen\(\)\)\{closePlayer\(\);return;\}/);
  assert.match(t,/\$\('closePlayer'\)\.onclick=minimizePlayer;/);
  assert.match(t,/\$\('miniStop'\)\.onclick=closePlayer;/);
  assert.match(t,/\$\('miniExpand'\)\.onclick=expandPlayer;/);
  /* 0.6.98 easy maximize: whole-preview target, click-anywhere,
     focus primed to Maximize, Green/Info/F + OK-on-playing-card. */
  assert.match(t,/\$\('miniMaximize'\)\.onclick=expandPlayer;/);
  assert.match(t,/\$\('player'\)\.addEventListener\('click'/);
  assert.match(t,/el\.id==='miniPlayPause'\|\|el\.id==='miniStop'/);
  assert.match(t,/nav\.remember\('mini','miniMaximize'\)/);
  assert.match(t,/e\.keyCode===404\|\|e\.keyCode===457/);
  assert.match(t,/OK on the card that is already playing in mini/);
  /* Remote Stop key stops from mini; play/pause + CH zap work there. */
  assert.match(t,/e\.keyCode===413\)\{closePlayer\(\)/);
 });
 test(app+': sync runs in mini, deferred only in fullscreen',()=>{
  const t=read(app);
  assert.match(t,/function refreshSources\(\)\{\n if\(typeof playerFullscreen==='function'&&playerFullscreen\(\)\)\{/);
  assert.match(t,/function scheduleSnapshotUpload\(\)\{\n if\(typeof playerFullscreen==='function'&&playerFullscreen\(\)\)\{/);
  assert.match(t,/flushPendingSync\(\);/);
  /* Browse re-renders under the PiP; sync must not yank the view. */
  assert.match(t,/!playerFullscreen\(\)&&browseActive/);
  assert.match(t,/if\(!playerMini\|\|document\.querySelector\('#view-browse\.active'\)\)/);
 });
 test(app+': nav roots keep browse live in mini',()=>{
  const t=read(app);
  assert.match(t,/if\(playerOpen\(\)&&!playerMini\)return \[\$\('player'\)\];/);
  assert.match(t,/playerMini\?\$\('player'\):null/);
 });
}
for(const html of ['apps/webos/index.html','apps/tizen/index.html']){
 test(html+': mini bar + Browse button, version',()=>{
  const t=read(html);
  for(const id of ['miniBar','miniTitle','miniPlayPause','miniExpand','miniMaximize',
   'miniStop','playerMiniBtn'])
   assert.ok(t.includes('id="'+id+'"'),id);
  assert.match(t,/v0\.6\.97/);
  assert.match(t,/id="miniMaximize"[^>]*data-nav-row="mini"[^>]*aria-label="Maximize preview"/);
  assert.match(t,/miniExpandBtn[\s\S]*?<span>Maximize<\/span>/);
 });
}
for(const css of ['apps/webos/css/style.css','apps/tizen/css/style.css']){
 test(css+': PiP corner geometry, overlay hidden in mini',()=>{
  const t=read(css);
  assert.match(t,/\.player\.mini\{[^}]*width:560px;height:315px/);
  assert.match(t,/\.player\.mini \.playerOverlay[^{]*\{display:none!important\}/);
  assert.match(t,/body\.miniPlaying \.home\{padding-bottom:400px\}/);
  assert.match(t,/\.player\.mini \.miniMaximize\{[^}]*inset:0;bottom:76px;z-index:12/);
  assert.match(t,/\.miniMaximize\.focused[^{]*\{[^}]*box-shadow:inset 0 0 0 5px #fff/);
  assert.match(t,/\.miniExpandBtn\{[^}]*border-radius:999px/);
 });
}
test('avplay setDisplayRect moves the hardware plane',()=>{
 const {createAvPlay}=require('../../tizen/js/avplay.js');
 const calls=[];
 const fake={webapis:{avplay:{
  getState:()=>'PLAYING',
  setDisplayRect:(x,y,w,h)=>calls.push([x,y,w,h])}}};
 const av=createAvPlay(fake);
 assert.equal(av.setDisplayRect(1324,729,560,315),true);
 assert.deepEqual(calls,[[1324,729,560,315]]);
 assert.equal(createAvPlay({}).setDisplayRect(0,0,1,1),false);
});
test('versions bumped',()=>{
 assert.equal(JSON.parse(read('apps/webos/appinfo.json')).version,'0.6.98');
 assert.match(read('apps/tizen/config.xml'),/version="0\.6\.97"/);
 assert.match(read('apps/webos/js/app.js'),/APP_VERSION='0\.6\.97'/);
});
