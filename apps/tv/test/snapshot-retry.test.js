'use strict';
/* Snapshot none / phone waiting forever (0.6.84): uploader silently
   gave up on no phone key / empty rows / failed chunk, and a snapshot
   scheduled during playback only flushed on player close. */
const test=require('node:test');const assert=require('node:assert/strict');
const fs=require('node:fs');const path=require('node:path');
const root=path.join(__dirname,'..','..','..');
const read=p=>fs.readFileSync(path.join(root,p),'utf8');
const Snap=require(path.join(root,'apps/webos/js/catalogue-snapshot.js'));

test('uploader retries with backoff until phone key exists',async()=>{
 const timers=[];
 const fakeTimers={setTimeout:(fn,ms)=>{timers.push({fn,ms});return timers.length;},
  clearTimeout:()=>{}};
 let keys=0,posts=0;
 const up=Snap.createUploader({timers:fakeTimers,debounceMs:0,
  getPhoneKey:async()=>{keys++;return keys<3?null:{publicKeyJwk:{kty:'EC'}};},
  getRows:async()=>[{id:'1',name:'Chan',group:'G',country:'PT',kind:'live',logo:null}],
  encrypt:async()=>({algorithm:'x',iv:'i',ciphertext:'abc',ephemeralPublicKeyJwk:{}}),
  postChunk:async()=>{posts++;}});
 await up.uploadNow();
 assert.equal(posts,0);
 assert.deepEqual(timers.map(t=>t.ms),[5000]);
 for(let i=0;i<50&&!posts;i++){
  if(timers.length){const t=timers.shift();t.fn();}
  await new Promise(r=>setTimeout(r,10));}
 assert.equal(keys,3);
 assert.equal(posts,1);
 assert.equal(timers.length,0);
});

test('pending snapshot flushes while playing; phone auto-retries',()=>{
 const app=read('apps/webos/js/app.js');
 assert.match(app,/snapshotPendingTimer=window\.setTimeout/);
 assert.match(app,/45000/);
 const pwa=read('apps/pwa/index.html');
 assert.match(pwa,/snapshotRetryTimer=window\.setTimeout/);
 assert.match(pwa,/registerPhoneKey\(true\)\.catch/);
 assert.match(pwa,/Phone key refreshed/);
 assert.equal(JSON.parse(read('apps/webos/appinfo.json')).version,'0.6.91');
});
