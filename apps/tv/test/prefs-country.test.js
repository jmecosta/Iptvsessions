'use strict';
const test=require('node:test');const assert=require('node:assert/strict');
const fs=require('node:fs');const path=require('node:path');
const app=fs.readFileSync(path.join(__dirname,'../../webos/js/app.js'),'utf8');
const pwa=fs.readFileSync(path.join(__dirname,'../../pwa/index.html'),'utf8');
const {sanitize}=require('../../../backend/src/services/preferences-service');
test('0.6.17 Portugal-only sanitize is consistent',()=>{
 assert.deepEqual(sanitize({visibleCountries:['PT','FI'],hideOtherCountries:true,defaultCountry:'PT'}),
  {...sanitize({}),visibleCountries:['PT'],hideOtherCountries:true,defaultCountry:'PT'});
 const single=sanitize({visibleCountries:['pt'],defaultCountry:'FI'});
 assert.equal(single.defaultCountry,'PT');assert.equal(single.hideOtherCountries,true);
 const multi=sanitize({visibleCountries:['PT','ES'],defaultCountry:'FI'});
 assert.equal(multi.defaultCountry,'PT');assert.equal(multi.hideOtherCountries,false);
});
test('0.6.17 TV enforces default/restricted country on merge+apply',()=>{
 for(const n of ['enforceCountrySelection','preferredCountry','countryRestricted',
  'countryRestricted()?list:'])
  assert.ok(app.includes(n),n);
 assert.match(app,/mergeCatalogueBehind[\s\S]*enforceCountrySelection\(\)/);
 assert.match(app,/applyPreferences[\s\S]*enforceCountrySelection\(\)/);
 assert.ok(app.includes("'Country config: '"));
});
test('0.6.17 PWA save re-resolves TV and verifies response',()=>{
 assert.ok(pwa.includes('Re-resolve the account'));
 assert.ok(pwa.includes('customPrefs=saved.preferences'));
 assert.ok(pwa.includes('customPrefs.visibleCountries=[customPrefs.defaultCountry]'));
});
