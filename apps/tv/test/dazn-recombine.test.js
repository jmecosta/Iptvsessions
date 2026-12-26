const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const root=path.join(__dirname,'..','..','..');
const d=require(path.join(root,'apps/webos/js/channel-display.js'));
const tpl=n=>`/live/{username}/{password}/${n}.ts`;
test('DAZN 1/HD 1/RAW 1 one card across countries/groups',()=>{
 const out=d.dedupe([
  {name:'DAZN 1',country:'PT',group:'PT| DESPORTO',streamUrlTemplate:tpl(1)},
  {name:'DAZN HD 1',country:'OTHER',group:'VODAFONE',streamUrlTemplate:tpl(2)},
  {name:'DAZN RAW 1',country:'OTHER',group:'GENERALISTAS',streamUrlTemplate:tpl(3)},
  {name:'DAZN 2',country:'PT',group:'PT| DESPORTO',streamUrlTemplate:tpl(4)}]);
 assert.equal(out.length,2);assert.equal(out[0].displayName,'DAZN 1');
 assert.equal(out[0].country,'PT');assert.equal(out[0].variants.length,3);});
test('split pre-combined start-cache rows force recombine, no dup variants',()=>{
 const split=['DAZN 1','DAZN HD 1','DAZN RAW 1'].map((name,i)=>({name,displayName:name,displayKey:'pt|live|old'+i,country:'PT',group:'G'+i,streamUrlTemplate:tpl(i+1),variants:[{name,country:'PT',group:'G'+i,streamUrlTemplate:tpl(i+1)}]}));
 const out=d.dedupe(split.concat(split));
 assert.equal(out.length,1);assert.equal(out[0].variants.length,3);});
test('cache bust wiring v2 start, v5 combined, unseen recomputes key',()=>{
 const sc=fs.readFileSync(path.join(root,'apps/webos/js/start-cache.js'),'utf8');
 const job=fs.readFileSync(path.join(root,'apps/webos-service/com.kanalisto.app.service/lib/job.js'),'utf8');
 const idx=fs.readFileSync(path.join(root,'apps/webos/js/catalogue-index.js'),'utf8');
 assert.match(sc,/startCache\.v2/);assert.match(sc,/VERSION = 2/);
 assert.match(job,/version: 6, rawCount/);assert.match(job,/cached\.version === 6/);
 assert.match(idx,/never trust stale displayKey/);
 assert.equal(JSON.parse(fs.readFileSync(path.join(root,'apps/webos/appinfo.json'),'utf8')).version,'0.6.57');});
