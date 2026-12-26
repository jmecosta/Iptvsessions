const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const root=path.join(__dirname,'../../..');
const read=p=>fs.readFileSync(path.join(root,p),'utf8');
test('TV picks up relay on loading_playlist / pending',()=>{
 for(const p of ['apps/webos/js/app.js','apps/tizen/js/app.js']){
  const s=read(p);
  assert.match(s,/onboardingStatus==='loading_playlist'/);
  assert.match(s,/credentialRelayPending\|\|/);
  assert.match(s,/Relay pickup FIRST/);
  assert.match(s,/api_timeout/);
  assert.match(s,/onboardingBusySince<90000/);
 }});
test('install binding wipes service data on reinstall',()=>{
 const tv=read('apps/webos/js/tv-service.js');
 assert.match(tv,/kanalisto\.installId/); assert.match(tv,/installId: installId\(\)/);
 const svc=read('apps/webos-service/com.kanalisto.app.service/service.js');
 assert.match(svc,/bindInstall\(message\.payload/);
 assert.match(svc,/store\.wipeAll\(\)/);
 const {Store}=require(path.join(root,'apps/webos-service/com.kanalisto.app.service/lib/store'));
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'kanalisto-store-'));
 const store=new Store({dirs:[dir]});
 store.writeJson('credentials.json',{u:'x'}); store.writeJson('install.json',{hash:'a'});
 assert.ok(fs.readdirSync(dir).length>=2);
 store.wipeAll();
 assert.deepEqual(fs.readdirSync(dir),[]);
 assert.equal(store.readJson('credentials.json'),null);
});
