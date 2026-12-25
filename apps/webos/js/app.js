(function(){
'use strict';
var $=function(id){return document.getElementById(id);};
var catalogue=(window.KANALISTO_SAMPLE||[]).slice();
var group='All', filtered=[], source='Sample catalogue';
try{var saved=JSON.parse(localStorage.getItem('kanalisto.catalogue')||'null');
 if(saved&&saved.length){catalogue=saved;source='Your catalogue';}}catch(e){}
$('apiBase').value=localStorage.getItem('kanalisto.apiBase')||'';
var DEFAULT_API=(window.KANALISTO_CONFIG&&window.KANALISTO_CONFIG.apiBaseDefault)||'https://kanalisto.onrender.com';
var providerBase=localStorage.getItem('kanalisto.providerBase')||'',
 tvUsername=localStorage.getItem('kanalisto.username')||'',
 tvPassword=localStorage.getItem('kanalisto.password')||'',
 onboardingBusy=false, pairingExpiresAt=0;
/* Credential-free pairing: credentials + provider base live ONLY on this TV. */
var deviceId=localStorage.getItem('kanalisto.deviceId')||'',
 deviceToken=localStorage.getItem('kanalisto.deviceToken')||'',
 current=null, polling=false,
 favourites=JSON.parse(localStorage.getItem('kanalisto.favourites')||'[]');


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
 var url=tpl.charAt(0)==='/'?providerBase.replace(/\/$/,'')+tpl:tpl;
 return inject(url,tvUsername,tvPassword);}
function play(c){current=c;var url=buildStreamUrl(c);reportState('playing');
 $('player').classList.remove('hidden');$('nowPlaying').textContent=c.name;
 $('playNote').textContent=(url.indexOf('example.com')>-1)
  ?'Sample stream (example.com) — add your playlist on your phone for real playback.'
  :'Playing direct from provider. Back returns to channels.';
 var v=$('video');v.src=url;var pr=v.play();if(pr&&pr.catch)pr.catch(function(){
  $('playNote').textContent='Playback failed. Check stream format/credentials. webOS plays HLS (.m3u8) natively; some providers/codecs may not be supported.';});
 $('closePlayer').focus();}
function closePlayer(){var v=$('video');v.pause();v.removeAttribute('src');v.load();reportState('stopped');
 $('player').classList.add('hidden');var f=document.querySelector('#results .card');if(f)f.focus();}
$('closePlayer').onclick=closePlayer;
$('video').addEventListener('error',function(){
 $('playNote').textContent='Stream error. Sample URLs do not play; real HLS should play natively on webOS.';});

/* No playlist import on the TV: the phone adds it (see onboarding below).
   Sample/demo catalogue is secondary only. */
function setCatalogue(list,label){if(!list.length)throw new Error('No channels found.');
 catalogue=list;source=label;group='All';
 try{localStorage.setItem('kanalisto.catalogue',JSON.stringify(list));}catch(e){}
 renderGroups();search();showView('browse');}
function showDemo(){setCatalogue((window.KANALISTO_SAMPLE||[]).slice(),'Demo catalogue (fake channels)');}
$('demoBtn').onclick=showDemo;
$('sampleBtn').onclick=showDemo;

/* ---- pairing + phone remote (backend never sees credentials/host) ---- */
function apiBase(){return (($('apiBase').value||'').trim()||DEFAULT_API).replace(/\/$/,'');}
function setPairStatus(text){$('pairStatus').textContent=text;$('stats').textContent=text;}
/* Free-tier server may sleep: retry with a friendly waking state instead of
   ever asking the user for a URL. */
function apiRetry(path,opts,attempt){attempt=attempt||0;
 return api(path,opts).catch(function(e){
  if(attempt>=8)throw e;
  setPairStatus(attempt<2?'Connecting…':'Waking server… (free tier can take a minute)');
  return new Promise(function(r){setTimeout(r,Math.min(3000+attempt*2000,12000));})
   .then(function(){return apiRetry(path,opts,attempt+1);});});}
function api(path,opts){opts=opts||{};opts.headers={'Content-Type':'application/json'};
 if(deviceToken)opts.headers.Authorization='Bearer '+deviceToken;
 return fetch(apiBase()+path,opts).then(function(r){return r.json().then(function(j){
  if(!r.ok)throw new Error(j.error||('HTTP '+r.status));return j;});});}
function reportState(status){if(!deviceId)return;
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
function pollCommands(){if(polling||!deviceId)return;polling=true;
 api('/devices/'+deviceId+'/commands?wait=10000').then(function(data){
  (data.commands||[]).forEach(function(cmd){executeCommand(cmd);
   api('/devices/'+deviceId+'/commands/'+cmd.id+'/ack',{method:'POST',body:'{}'}).catch(function(){});});
 }).catch(function(){}).then(function(){polling=false;setTimeout(pollCommands,2000);});}
/* ---- phone-first onboarding: pair -> phone adds playlist -> ready ---- */
function createPairing(){
 setPairStatus('Connecting…');
 return KanalistoCrypto.ensureTvKeyPair().then(function(record){
  return apiRetry('/pairing',{method:'POST',body:JSON.stringify({
   deviceName:'LG TV',platform:'webos',publicKeyJwk:record.publicJwk})});
 }).then(function(data){
  deviceId=data.deviceId;deviceToken=data.deviceToken;
  pairingExpiresAt=Date.parse(data.expiresAt)||(Date.now()+5*60*1000);
  localStorage.setItem('kanalisto.deviceId',deviceId);
  localStorage.setItem('kanalisto.deviceToken',deviceToken);
  localStorage.removeItem('kanalisto.ready');
  $('pairCode').textContent=data.pairingCode;
  setPairStatus('Waiting for your phone… Code expires in 5 minutes.');
  pollCommands();pollOnboarding();
 }).catch(function(e){setPairStatus(e.message);});
}
$('pairBtn').onclick=createPairing;

function fetchCataloguePages(offset,acc){
 return apiRetry('/devices/'+deviceId+'/catalogue?offset='+offset+'&limit=2000')
 .then(function(page){
  var rows=acc.concat(page.channels||[]);
  if(rows.length<page.total)return fetchCataloguePages(rows.length,rows);
  return rows;});
}
function storeCredentials(base,user,pass){
 providerBase=base||'';tvUsername=user||'';tvPassword=pass||'';
 localStorage.setItem('kanalisto.providerBase',providerBase);
 localStorage.setItem('kanalisto.username',tvUsername);
 localStorage.setItem('kanalisto.password',tvPassword);}
function processPlaylist(){
 if(onboardingBusy)return;onboardingBusy=true;
 setPairStatus('Playlist received — loading catalogue…');
 var tvFetch=false;
 apiRetry('/devices/'+deviceId+'/credential-relay').then(function(relay){
  tvFetch=relay.purpose==='tv-fetch';
  return KanalistoCrypto.decryptRelay(relay).then(function(payload){
   storeCredentials(payload.providerBase,payload.username,payload.password);
   return apiRetry('/devices/'+deviceId+'/credential-relay/ack',
    {method:'POST',body:JSON.stringify({relayId:relay.relayId})}).catch(function(){})
   .then(function(){
    if(!payload.playlistUrl)return null;
    /* Provider blocked the phone browser (CORS): fetch the M3U here on
       the TV, parse locally, upload metadata/templates only. */
    tvFetch=true;
    setPairStatus('Downloading playlist on this TV…');
    return KanalistoPlaylistFetch.fetchAndParse(payload).then(function(result){
     storeCredentials(result.providerBase,result.username,result.password);
     setPairStatus('Sending '+result.channels.length+' channels to catalogue…');
     return apiRetry('/devices/'+deviceId+'/catalogue',{method:'POST',body:JSON.stringify({
      name:'My playlist',providerHash:result.providerHash,channels:result.channels})});
    });
   });
  });
 }).catch(function(e){
  if(/No credential relay|already delivered/.test(e.message))return null;
  throw e;
 }).then(function(){return fetchCataloguePages(0,[]);})
 .then(function(rows){
  setCatalogue(rows,'Your catalogue');
  localStorage.setItem('kanalisto.ready','1');
  setPairStatus('Ready — '+rows.length+' channels.');
  return apiRetry('/devices/'+deviceId+'/onboarding/ready',{method:'POST',body:'{}'}).catch(function(){});
 }).catch(function(e){
  setPairStatus('Loading failed: '+e.message);
  if(tvFetch){ /* tell the phone; it offers upload/paste instead */
   api('/devices/'+deviceId+'/onboarding/error',{method:'POST',
    body:JSON.stringify({message:e.message})}).catch(function(){});}
 }).then(function(){onboardingBusy=false;});
}
function pollOnboarding(){
 if(!deviceId)return;
 api('/devices/'+deviceId+'/onboarding').then(function(st){
  if(st.onboardingStatus==='waiting_pair'){
   if(Date.now()>pairingExpiresAt&&pairingExpiresAt){createPairing();return;}
   setPairStatus('Waiting for your phone…');
  }else if(st.onboardingStatus==='paired_waiting_playlist'){
   $('pairCode').textContent='✓';
   setPairStatus(st.onboardingError?('Playlist failed: '+st.onboardingError)
    :'Phone paired. Add your playlist on the phone: Remote → Add playlist.');
  }else if(st.onboardingStatus==='loading_catalogue'){
   processPlaylist();
  }else if(st.onboardingStatus==='ready'){
   if(localStorage.getItem('kanalisto.ready')!=='1')processPlaylist();
  }
 }).catch(function(){setPairStatus('Connecting… waking server if needed.');})
 .then(function(){setTimeout(pollOnboarding,3000);});
}
$('saveApi').onclick=function(){
 var v=$('apiBase').value.trim();
 if(v)localStorage.setItem('kanalisto.apiBase',v);else localStorage.removeItem('kanalisto.apiBase');
 $('apiStatus').textContent=v?'Advanced override saved.':'Using built-in server.';};
$('resetPairBtn').onclick=function(){
 ['kanalisto.deviceId','kanalisto.deviceToken','kanalisto.ready','kanalisto.catalogue',
  'kanalisto.providerBase','kanalisto.username','kanalisto.password','kanalisto.tvKeyJwk']
  .forEach(function(k){localStorage.removeItem(k);});
 deviceId='';deviceToken='';providerBase='';tvUsername='';tvPassword='';
 catalogue=(window.KANALISTO_SAMPLE||[]).slice();source='Demo catalogue (fake channels)';
 renderGroups();search();showView('pair');createPairing();};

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
  else if(!document.querySelector('#view-pair.active')){showView(localStorage.getItem('kanalisto.ready')==='1'?'browse':'pair');e.preventDefault();}
  return;}
 if(inText&&(e.keyCode===37||e.keyCode===39))return; /* cursor in text */
 var map={37:'left',38:'up',39:'right',40:'down'};
 if(map[e.keyCode]){move(map[e.keyCode]);e.preventDefault();}
 if(e.keyCode===415)$('video').play();       /* Play */
 if(e.keyCode===19)$('video').pause();       /* Pause */
});
document.addEventListener('mouseover',function(e){
 if(e.target.classList&&e.target.classList.contains('focusable'))e.target.focus();});

renderGroups();search();
if(localStorage.getItem('kanalisto.ready')==='1'&&deviceId){
 showView('browse');$('search').focus();pollCommands();pollOnboarding();
}else{
 showView('pair');
 if(deviceId&&deviceToken){pollCommands();pollOnboarding();}
 else createPairing();
}
})();
