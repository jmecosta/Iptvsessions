(function(){
'use strict';
var $=function(id){return document.getElementById(id);};
var catalogue=(window.KANALISTO_SAMPLE||[]).slice();
var group='All', filtered=[], source='Sample catalogue';
try{var saved=JSON.parse(localStorage.getItem('kanalisto.catalogue')||'null');
 if(saved&&saved.length){catalogue=saved;source='Imported catalogue (credentials stripped)';}}catch(e){}
$('apiBase').value=localStorage.getItem('kanalisto.apiBase')||'';
/* Credential-free pairing: credentials + provider base live ONLY on this TV. */
var deviceId=localStorage.getItem('kanalisto.deviceId')||'',
 deviceToken=localStorage.getItem('kanalisto.deviceToken')||'',
 current=null, polling=false,
 favourites=JSON.parse(localStorage.getItem('kanalisto.favourites')||'[]');
$('providerBase').value=localStorage.getItem('kanalisto.providerBase')||'';
$('tvUser').value=localStorage.getItem('kanalisto.username')||'';
$('tvPass').value=localStorage.getItem('kanalisto.password')||'';

function fold(s){return (s||'').toLowerCase().normalize? (s||'').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,''):(s||'').toLowerCase();}
function groups(){var seen={},out=['All'];catalogue.forEach(function(c){if(!seen[c.group]){seen[c.group]=1;out.push(c.group);}});return out;}
function renderGroups(){var box=$('groups');box.innerHTML='';
 groups().forEach(function(g){var b=document.createElement('button');b.className='focusable chip'+(g===group?' on':'');b.textContent=g;
  b.onclick=function(){group=g;renderGroups();search();};box.appendChild(b);});}
function score(c,q){var n=fold(c.name),g=fold(c.group);if(!q)return 1;
 if(n===q)return 100;if(n.indexOf(q)===0)return 80;
 var toks=n.split(/[^a-z0-9]+/);for(var i=0;i<toks.length;i++)if(toks[i].indexOf(q)===0)return 60;
 if(n.indexOf(q)>-1)return 40;if(g.indexOf(q)>-1)return 20;return 0;}
function search(){var t0=performance.now(),q=fold($('search').value.trim());
 filtered=catalogue.filter(function(c){return group==='All'||c.group===group;})
  .map(function(c){return{c:c,s:score(c,q)};}).filter(function(x){return x.s>0;})
  .sort(function(a,b){return b.s-a.s||a.c.name.localeCompare(b.c.name);})
  .map(function(x){return x.c;});
 var ms=(performance.now()-t0).toFixed(1);
 $('timing').textContent=filtered.length+' channels · '+ms+' ms';
 $('stats').textContent=source+' · '+catalogue.length+' channels cached';
 renderResults();}
function renderResults(){var box=$('results');box.innerHTML='';
 filtered.slice(0,48).forEach(function(c){var b=document.createElement('button');
  b.className='focusable card';b.innerHTML='<b></b><small></small>';
  b.querySelector('b').textContent=c.name;
  b.querySelector('small').textContent=c.group+(c.url&&c.url.indexOf('example.com')>-1?' · sample':'');
  b.onclick=function(){play(c);};box.appendChild(b);});
 if(!filtered.length)box.innerHTML='<p>No channels match. Try another search or group.</p>';}
function inject(url,u,p){return (url||'').split('{username}').join(encodeURIComponent(u||''))
 .split('{password}').join(encodeURIComponent(p||''));}
function buildStreamUrl(c){var tpl=c.streamUrlTemplate||c.url||'';
 var url=tpl.charAt(0)==='/'?$('providerBase').value.replace(/\/$/,'')+tpl:tpl;
 return inject(url,$('tvUser').value||$('plUser').value,$('tvPass').value||$('plPass').value);}
function play(c){current=c;var url=buildStreamUrl(c);reportState('playing');
 $('player').classList.remove('hidden');$('nowPlaying').textContent=c.name;
 $('playNote').textContent=(url.indexOf('example.com')>-1)
  ?'Sample stream (example.com) — import your own playlist for real playback.'
  :'Playing direct from provider. Back returns to channels.';
 var v=$('video');v.src=url;var pr=v.play();if(pr&&pr.catch)pr.catch(function(){
  $('playNote').textContent='Playback failed. Check stream format/credentials. webOS plays HLS (.m3u8) natively; some providers/codecs may not be supported.';});
 $('closePlayer').focus();}
function closePlayer(){var v=$('video');v.pause();v.removeAttribute('src');v.load();reportState('stopped');
 $('player').classList.add('hidden');var f=document.querySelector('#results .card');if(f)f.focus();}
$('closePlayer').onclick=closePlayer;
$('video').addEventListener('error',function(){
 $('playNote').textContent='Stream error. Sample URLs do not play; real HLS should play natively on webOS.';});

/* Credential stripping: never store username/password */
function templatize(url){if(!url)return '';
 url=url.replace(/(\/live\/|\/movie\/|\/series\/)[^\/]+\/[^\/]+\//i,'$1{username}/{password}/');
 url=url.replace(/([?&](?:username|user)=)[^&]*/i,'$1{username}');
 url=url.replace(/([?&](?:password|pass)=)[^&]*/i,'$1{password}');
 url=url.replace(/^(https?:\/\/)[^\/@]+@/i,'$1{username}:{password}@');
 url=url.replace(/\/[A-Za-z0-9._-]{3,}\/[A-Za-z0-9._-]{3,}\/(\d+\.(?:m3u8|ts|mp4))/i,'/{username}/{password}/$1');
 return url;}
function parseM3U(text){var out=[],cur=null,lines=text.split(/\r?\n/);
 lines.forEach(function(line){line=line.trim();
  if(line.indexOf('#EXTINF')===0){var name=line.substring(line.lastIndexOf(',')+1);
   var g=/group-title="([^"]*)"/.exec(line),t=/tvg-id="([^"]*)"/.exec(line);
   cur={name:name||'Channel',group:g?g[1]:'Other',tvgId:t?t[1]:''};}
  else if(line&&line[0]!=='#'&&cur){cur.url=templatize(line);out.push(cur);cur=null;}});
 var seen={},dedup=[];out.forEach(function(c){var k=(c.tvgId||c.name+'|'+c.group).toLowerCase();
  if(!seen[k]){seen[k]=1;dedup.push(c);}});return dedup;}
function setCatalogue(list,label){if(!list.length)throw new Error('No channels found in that M3U.');
 catalogue=list;source=label;group='All';
 try{localStorage.setItem('kanalisto.catalogue',JSON.stringify(list));}catch(e){}
 renderGroups();search();showView('browse');}
$('importBtn').onclick=function(){var url=$('m3uUrl').value.trim();if(!url)return;
 $('importStatus').textContent='Fetching playlist…';
 fetch(url).then(function(r){if(!r.ok)throw new Error('HTTP '+r.status);return r.text();})
 .then(function(t){var list=parseM3U(t);setCatalogue(list,'Imported catalogue (credentials stripped)');
  $('m3uUrl').value='';})
 .catch(function(e){$('importStatus').textContent='Import failed: '+e.message+
  ' (provider may block TV/CORS; try paste import or backend sync)';});};
$('pasteBtn').onclick=function(){try{setCatalogue(parseM3U($('m3uText').value),
 'Imported catalogue (credentials stripped)');$('m3uText').value='';}
 catch(e){$('importStatus').textContent=e.message;}};
$('sampleBtn').onclick=function(){localStorage.removeItem('kanalisto.catalogue');
 setCatalogue((window.KANALISTO_SAMPLE||[]).slice(),'Sample catalogue');};

$('genBtn').onclick=function(){var limit=Math.max(1,parseInt($('plLimit').value,10)||100);
 var rows=filtered.slice(0,limit),u=$('plUser').value,p=$('plPass').value;
 var out='#EXTM3U\n'+rows.map(function(c){
  return '#EXTINF:-1 tvg-id="'+(c.tvgId||'')+'" group-title="'+c.group+'",'+c.name+'\n'+inject(c.url,u,p);}).join('\n');
 $('plOut').value=out;
 $('plMeta').textContent=rows.length+' of '+catalogue.length+' channels · '+
  (new Blob([out]).size/1024).toFixed(1)+' KB · credentials injected only here, not stored';
 $('plOut').focus();};

$('saveApi').onclick=function(){localStorage.setItem('kanalisto.apiBase',$('apiBase').value.trim());
 localStorage.setItem('kanalisto.providerBase',$('providerBase').value.trim());
 localStorage.setItem('kanalisto.username',$('tvUser').value.trim());
 localStorage.setItem('kanalisto.password',$('tvPass').value);
 $('apiStatus').textContent='Saved on this TV.';pollCommands();};
$('syncApi').onclick=function(){var base=$('apiBase').value.trim().replace(/\/$/,'');
 if(!base){$('apiStatus').textContent='Set a backend URL first.';return;}
 $('apiStatus').textContent='Syncing…';
 fetch(base+'/catalogues/sample/search?q=&limit=500').then(function(r){
  if(!r.ok)throw new Error('HTTP '+r.status);return r.json();})
 .then(function(data){var rows=data.results||data.channels||data||[];
  var list=rows.map(function(c){return{name:c.name,group:c.group||'Other',tvgId:c.tvgId||c.tvg_id||'',url:templatize(c.url||c.streamUrl||'')};});
  setCatalogue(list,'Backend catalogue');})
 .catch(function(e){$('apiStatus').textContent='Sync failed: '+e.message;});};


/* ---- pairing + phone remote (backend never sees credentials/host) ---- */
function apiBase(){return ($('apiBase').value||'').trim().replace(/\/$/,'');}
function api(path,opts){opts=opts||{};opts.headers={'Content-Type':'application/json'};
 if(deviceToken)opts.headers.Authorization='Bearer '+deviceToken;
 return fetch(apiBase()+path,opts).then(function(r){return r.json().then(function(j){
  if(!r.ok)throw new Error(j.error||('HTTP '+r.status));return j;});});}
function reportState(status){if(!deviceId||!apiBase())return;
 api('/devices/'+deviceId+'/state',{method:'POST',body:JSON.stringify({status:status,
  nowPlaying:current?{id:current.id||'',name:current.name,group:current.group||''}:null,
  favourites:favourites})}).catch(function(){});}
function executeCommand(cmd){var v=$('video');
 if(cmd.type==='play'&&cmd.channel){var found=null;
  catalogue.forEach(function(c){if((c.id&&c.id===cmd.channel.id)||fold(c.name)===fold(cmd.channel.name))found=c;});
  play(found||{name:cmd.channel.name,group:cmd.channel.group,streamUrlTemplate:cmd.channel.streamUrlTemplate});}
 else if(cmd.type==='pause'){v.pause();reportState('paused');}
 else if(cmd.type==='resume'){v.play();reportState('playing');}
 else if(cmd.type==='stop'){closePlayer();}
 else if(cmd.type==='channel_up'||cmd.type==='channel_down'){
  var list=filtered.length?filtered:catalogue,i=current?list.indexOf(current):-1;
  i=(i+(cmd.type==='channel_up'?1:-1)+list.length)%list.length;play(list[i]);}
 else if(cmd.type==='favourite'&&cmd.channel){var key=cmd.channel.id||fold(cmd.channel.name);
  var at=favourites.indexOf(key);if(at>=0)favourites.splice(at,1);else favourites.push(key);
  localStorage.setItem('kanalisto.favourites',JSON.stringify(favourites));
  reportState(current?'playing':'idle');}}
function pollCommands(){if(polling||!deviceId||!apiBase())return;polling=true;
 api('/devices/'+deviceId+'/commands?wait=10000').then(function(data){
  (data.commands||[]).forEach(function(cmd){executeCommand(cmd);
   api('/devices/'+deviceId+'/commands/'+cmd.id+'/ack',{method:'POST',body:'{}'}).catch(function(){});});
 }).catch(function(){}).then(function(){polling=false;setTimeout(pollCommands,2000);});}
$('pairBtn').onclick=function(){if(!apiBase()){$('pairStatus').textContent='Set backend URL in Settings first.';return;}
 $('pairStatus').textContent='Getting code…';
 api('/pairing',{method:'POST',body:JSON.stringify({deviceName:'LG TV',platform:'webos'})})
 .then(function(data){deviceId=data.deviceId;deviceToken=data.deviceToken;
  localStorage.setItem('kanalisto.deviceId',deviceId);
  localStorage.setItem('kanalisto.deviceToken',deviceToken);
  $('pairCode').textContent=data.pairingCode;
  $('pairStatus').textContent='Phone: sign in to Kanalisto → Remote → enter code. Expires in 5 min, works once. No password typing on this TV.';
  pollCommands();reportState('idle');})
 .catch(function(e){$('pairStatus').textContent='Pairing failed: '+e.message;});};

function showView(name){document.querySelectorAll('.view').forEach(function(v){
  v.classList.toggle('active',v.id==='view-'+name);});
 var first=document.querySelector('#view-'+name+' .focusable');if(first)first.focus();}
document.querySelectorAll('.navbtn').forEach(function(b){
 b.onclick=function(){showView(b.getAttribute('data-view'));};});
$('search').addEventListener('input',search);

/* D-pad / Magic Remote focus navigation */
function focusables(){return Array.prototype.slice.call(
 document.querySelectorAll('.player:not(.hidden) .focusable, header .focusable, .view.active .focusable'))
 .filter(function(el){return el.offsetParent!==null;});}
function move(dir){var els=focusables(),cur=document.activeElement,i=els.indexOf(cur);
 if(i<0){if(els[0])els[0].focus();return;}
 var r=cur.getBoundingClientRect(),best=null,bestScore=1e18;
 els.forEach(function(el){if(el===cur)return;var q=el.getBoundingClientRect();
  var dx=(q.left+q.width/2)-(r.left+r.width/2),dy=(q.top+q.height/2)-(r.top+r.height/2);
  var ok=(dir==='left'&&dx<-10)||(dir==='right'&&dx>10)||(dir==='up'&&dy<-10)||(dir==='down'&&dy>10);
  if(!ok)return;var primary=(dir==='left'||dir==='right')?Math.abs(dx):Math.abs(dy);
  var secondary=(dir==='left'||dir==='right')?Math.abs(dy):Math.abs(dx);
  var s=primary+secondary*2.5;if(s<bestScore){bestScore=s;best=el;}});
 if(best){best.focus();if(best.scrollIntoView)best.scrollIntoView({block:'nearest'});}}
document.addEventListener('keydown',function(e){
 var inText=/INPUT|TEXTAREA/.test(document.activeElement.tagName);
 if(e.keyCode===461||e.keyCode===27||e.key==='GoBack'){ /* webOS Back */
  if(!$('player').classList.contains('hidden')){closePlayer();e.preventDefault();}
  else if(!document.querySelector('#view-browse.active')){showView('browse');e.preventDefault();}
  return;}
 if(inText&&(e.keyCode===37||e.keyCode===39))return; /* cursor in text */
 var map={37:'left',38:'up',39:'right',40:'down'};
 if(map[e.keyCode]){move(map[e.keyCode]);e.preventDefault();}
 if(e.keyCode===415)$('video').play();       /* Play */
 if(e.keyCode===19)$('video').pause();       /* Pause */
});
document.addEventListener('mouseover',function(e){
 if(e.target.classList&&e.target.classList.contains('focusable'))e.target.focus();});

renderGroups();search();$('search').focus();pollCommands();
})();
