'use strict';
const test=require('node:test');const assert=require('node:assert/strict');
const fs=require('node:fs');const path=require('node:path');
const root=path.join(__dirname,'..','..','..');
const read=p=>fs.readFileSync(path.join(root,p),'utf8');
const app=read('apps/webos/js/app.js');
test('version 0.6.82',()=>{
 assert.equal(JSON.parse(read('apps/webos/appinfo.json')).version,'0.6.91');});
test('chunked indexing/merge with yields, no sync full-catalogue pass',()=>{
 assert.match(app,/function indexRowsChunked/);
 assert.match(app,/function yieldUi/);
 assert.match(app,/indexRows\(list\.slice\(0,1000\)\)/);
 assert.match(app,/mergeQueue/);
 assert.match(app,/current\.slice\(i,i\+1500\)/);
 assert.doesNotMatch(app,/var unseen=catalogueIndex\.unseenRows\(rows\);/);});
test('snapshot slimming + stringify chunked, async getRows',async()=>{
 const snap=require(path.join(root,'apps/webos/js/catalogue-snapshot.js'));
 assert.equal(typeof snap.slimRowsAsync,'function');
 const rows=Array.from({length:3000},(_,i)=>({name:'Ch '+i,group:'G',kind:'live'}));
 const slim=await snap.slimRowsAsync(rows,{});
 assert.equal(slim.length,3000);
 const payload=await snap.buildPayload(slim,{});
 assert.equal(payload.rowCount,3000);
 assert.match(app,/slimRowsAsync\(catalogue/);});
test('source refresh 2 workers + yield between feeds',()=>{
 assert.match(app,/Math\.min\(2,configs\.length\)/);
 assert.match(app,/\.then\(yieldUi\)\.then\(worker\)/);});
test('cached sorts: recent-first cache, VOD year/titleKey precomputed',()=>{
 assert.match(app,/recentSortCache/);
 const ci=read('apps/webos/js/catalogue-index.js');
 assert.match(ci,/c\._year = yearOf\(c\); c\._titleKey = titleKey\(c\);/);
 assert.match(ci,/function groups\(key, collect, hint\)/);});
test('logo merge incremental, start-cache select breaks early',()=>{
 assert.doesNotMatch(app,/rebuildLogoIndex\(\);persistLocalLogos/);
 const sc=require(path.join(root,'apps/webos/js/start-cache.js'));
 const rows=Array.from({length:5000},(_,i)=>({name:'PT '+i,country:'PT',kind:'live'}));
 assert.equal(sc.selectRows(rows,{defaultCountry:'PT'},null,600).length,600);});
test('trending normalize chunked',()=>{
 assert.match(read('apps/webos/js/trending.js'),/normalizeStep/);});
test('pairing code loop: pending code never regenerated, single poll chain, cooldown',()=>{
 assert.match(app,/creatingPairing\|\|pendingPairing\)return/);
 assert.match(app,/lastPairingCreatedAt<60000/);
 assert.match(app,/pairingExpiresAt>Date\.now\(\)\+30000/);
 assert.match(app,/onboardingPolling/);
 assert.match(app,/createPairing\(true\)/);});
test('dead pairing code never stays displayed: lost/expired pending refreshes',()=>{
 assert.match(app,/function refreshDeadPairCode/);
 assert.match(app,/isLostDevice\(e\)\)\{pendingPairingPolling=false;\s*refreshDeadPairCode/);
 assert.match(app,/Date\.now\(\)>pendingPairing\.expiresAt\)\{\s*pendingPairingPolling=false;refreshDeadPairCode/);
 assert.match(app,/pairCode'\)\.textContent='------'/);
 // Anti-berserk cooldown still applies to the refresh.
 assert.match(app,/60000-\(Date\.now\(\)-lastPairingCreatedAt\)/);});
