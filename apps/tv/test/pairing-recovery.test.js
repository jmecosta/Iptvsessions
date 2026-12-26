'use strict';
/* 0.6.70: catalogue local but not paired / prefs All screenshot.
   Vault key flip must not destroy pairing or Portugal prefs. */
const test=require('node:test');const assert=require('node:assert/strict');
const fs=require('node:fs');const path=require('node:path');
const root=path.join(__dirname,'..','..','..');
const read=(p)=>fs.readFileSync(path.join(root,p),'utf8');
test('re-pair is pending when configured even if token missing',()=>{
 for(const p of ['apps/webos/js/app.js','apps/tizen/js/app.js']){
  const app=read(p);
  assert.match(app,/deviceId!==data\.deviceId&&\(deviceId\|\|hasLocalConfig\(\)/);
  assert.doesNotMatch(app,/if\(deviceId&&deviceToken&&deviceId!==data\.deviceId\)/);
  assert.match(app,/kanalisto\.countryPrefs/);
  assert.match(app,/saveCountryPrefs\(\)/);
  assert.match(app,/never overwrite a Portugal/);
  assert.match(app,/catalogue\/settings on this TV are preserved/);
  assert.match(app,/KanalistoSecureStore\.set\('pendingPairing'/);
  assert.doesNotMatch(app,/JSON\.stringify\(pendingPairing\)/);
 }});
test('phone resends saved prefs encrypted after re-pair claim',()=>{
 const html=read('apps/pwa/index.html');
 assert.match(html,/preferences:last/);
 assert.match(html,/Re-pair recovery: backend sync prefs/);
 assert.match(html,/pullSyncPreferences\(\)/);
 assert.match(html,/encryptForTv\(/);
});
test('version 0.6.82 / PWA .66',()=>{
 assert.equal(JSON.parse(read('apps/webos/appinfo.json')).version,'0.6.93');
 assert.match(read('apps/tizen/config.xml'),/version="0\.6\.93"/);
 assert.match(read('apps/pwa/index.html'),/2026\.12\.26\.87/);
});
test('live re-pair code owns Pair screen, stale claimed state cannot overwrite',()=>{
 for(const p of ['apps/webos/js/app.js','apps/tizen/js/app.js']){
  const app=read(p);
  assert.match(app,/function pairingCodeActive\(\)/);
  assert.match(app,/if\(pairingCodeActive\(\)&&st\.onboardingStatus!=='loading_playlist'&&\s*!st\.credentialRelayPending\)return;/);
  /* Code persisted with pending device + redisplayed on boot/press,
     no new orphan device minted while a code is live. */
  assert.match(app,/pairingCode:pendingPairing\.pairingCode\|\|null/);
  assert.match(app,/pairingCode:data\.pairingCode,expiresAt:pairingExpiresAt/);
  assert.match(app,/function showPendingPairCode\(\)/);
  assert.match(app,/if\(showPendingPairCode\(\)\)\{pollPendingPairing\(\);/);
  /* Claim adoption clears code/QR to Paired. */
  assert.match(app,/\$\('pairCode'\)\.textContent='Paired';\$\('pairQr'\)\.innerHTML='';/);
 }});
