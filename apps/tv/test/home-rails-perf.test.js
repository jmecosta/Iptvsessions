'use strict';
const test=require('node:test');const assert=require('node:assert/strict');
const fs=require('node:fs');const path=require('node:path');
const root=path.join(__dirname,'..','..','..');
const read=p=>fs.readFileSync(path.join(root,p),'utf8');
const app=read('apps/webos/js/app.js');
test('home fast path: no filtered/sort on Home',()=>{
 assert.match(app,/Home fast path/);
 assert.match(app,/if\(section==='home'&&!q\)\{\s*filtered=\[\];/);
});
test('mixed rails scan kind pool with early exit, version cache',()=>{
 assert.match(app,/catalogueIndex\.pool\(kind,country\)/);
 assert.match(app,/catalogueIndex\.version\(\)\+'\|'\+prefsVersion/);
 assert.match(read('apps/webos/js/catalogue-index.js'),/pool: function \(kind, country\)/);
});
test('incremental rail DOM preserves scroll, caps rails/artwork',()=>{
 assert.match(app,/homeRailDom/);
 assert.match(app,/replaceChild\(el,entry\.el\)/);
 assert.match(app,/homeScroll/);
 assert.match(app,/mixedCategoryItems\(def\[1\],14\)/);
 assert.match(app,/slice\(0,8\)/);
 assert.ok(!app.includes("$('homeRails').innerHTML=homeHtml"));
});
test('recent/favourites cached, videos recent exact kind',()=>{
 assert.match(app,/recentItemsCache/);
 assert.match(app,/favouriteItemsCache/);
 assert.match(app,/kind!=='live'&&kind!=='vod'&&k!==kind/);
});
test('source batch one relay + parallel refresh',()=>{
 assert.match(app,/function addSourceConfigs/);
 assert.match(app,/payload\.sourceConfigs/);
 assert.match(app,/Math\.min\(2,configs\.length\)/);
 const pwa=read('apps/pwa/index.html');
 assert.ok(pwa.includes('{ sourceConfigs: configs }'));
 assert.ok(!pwa.includes('sourceConfig: configs[i]'));
});

test('fast synchronous stream start restored, interleaved candidates, background pause',()=>{
 assert.match(app,/Fast path restored/);
 assert.doesNotMatch(app,/deferPlay/);
 assert.match(app,/for\(var i=0;i<max;i\+\+\)perVariant\.forEach/);
 assert.match(app,/sourcesRefreshPending=true/);
 assert.match(app,/if\(!showDiagnostics\)return; \/\* no DOM/);
 assert.match(app,/snapTimer=window\.setInterval\(snapshot,15000\)/);
 assert.match(app,/playerOpen\(\)\)\?6000:250/);
 assert.match(app,/channelListCache/);
});
