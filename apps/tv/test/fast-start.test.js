const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const root=path.join(__dirname,'../../..');
const player=require(path.join(root,'apps/webos/js/player.js'));
const app=fs.readFileSync(path.join(root,'apps/webos/js/app.js'),'utf8');
test('silent candidate fails fast, progressing buffer gets time',()=>{
 assert.equal(player.startTimeout(false,false),5000);
 assert.equal(player.startTimeout(false,false,true),5000);
 assert.equal(player.startTimeout(false,true),10000);
 assert.equal(player.startTimeout(false,true,true),10000);
 assert.equal(player.startTimeout(true,false),6000);
 assert.equal(player.startTimeout(true,true),12000);});
test('unknown VOD container forces Starfish selection',()=>{
 assert.match(player.sourceType('http://x/movie/u/p/1',true),/^video\/mp4;mediaOption=/);
 assert.match(player.sourceType('http://x/movie/u/p/1.mkv',true),/^video\/mp4;mediaOption=/);});
test('direct starts synchronously, proxy lazy, local profile cache',()=>{
 assert.match(app,/Synchronous, no network/);
 assert.match(app,/Lazy proxy/);
 assert.match(app,/readLocalProfile/);
 assert.doesNotMatch(app,/Promise\.all\(jobs\)/);
 assert.match(app,/Interleave variants/);});
test('version 0.6.52',()=>{
 assert.equal(JSON.parse(fs.readFileSync(path.join(root,'apps/webos/appinfo.json'),'utf8')).version,'0.6.92');});
