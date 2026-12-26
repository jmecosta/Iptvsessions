'use strict';
const test=require('node:test');const assert=require('node:assert/strict');
const fs=require('node:fs');const path=require('node:path');
const root=path.join(__dirname,'..','..','..');
const read=p=>fs.readFileSync(path.join(root,p),'utf8');
/* Regression (0.6.86): #homeRails{min-height:60vh} was unscoped.
   Outside Home the container is emptied, so Live/Movies/Series/
   Videos showed a huge blank gap with Recent/grid below the fold. */
for(const css of ['apps/webos/css/style.css','apps/tizen/css/style.css']){
 test(css+': homeRails min-height is Home-only',()=>{
  const t=read(css);
  assert.match(t,/#view-browse\.homeOnly #homeRails\{min-height:60vh\}/);
  assert.match(t,/#homeRails:empty\{display:none\}/);
  assert.doesNotMatch(t,/(^|\n)#homeRails\{min-height/);
 });
}
test('section order: homeRails, recentRail, gridSection',()=>{
 const html=read('apps/webos/index.html');
 const at=id=>html.indexOf('id="'+id+'"');
 assert.ok(at('homeRails')<at('recentRail'));
 assert.ok(at('recentRail')<at('gridSection'));
 assert.equal(JSON.parse(read('apps/webos/appinfo.json')).version,'0.6.92');
});
