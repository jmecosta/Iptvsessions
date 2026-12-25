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
 onboardingBusy=false, pairingExpiresAt=0, hasPairCode=false, recovering=false, creatingPairing=false;
/* Credential-free pairing: credentials + provider base live ONLY on this TV. */
var deviceId=localStorage.getItem('kanalisto.deviceId')||'',
 deviceToken=localStorage.getItem('kanalisto.deviceToken')||'',
 current=null, polling=false,
 favourites=JSON.parse(localStorage.getItem('kanalisto.favourites')||'[]'),
 recent=JSON.parse(localStorage.getItem('kanalisto.recent')||'[]'),
 localLogos=JSON.parse(localStorage.getItem('kanalisto.localLogos')||'{}'),
 trending=[], shareTrending=localStorage.getItem('kanalisto.shareTrending')!=='0';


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
 $('timing').textContent=filtered.length+' · '+ms+' ms';
 $('stats').textContent=catalogue.length+' channels';
 if(!q&&group==='All'){renderHome();}
 else{$('home').classList.add('hidden');$('results').classList.remove('hidden');renderResults();}}
function posterOpts(extra){var o={providerBase:providerBase,username:tvUsername,
 password:tvPassword,localLogos:localLogos};for(var k in extra)o[k]=extra[k];return o;}
function channelKey(c){return c.id||fold(c.name)+'|'+fold(c.group);}
function findChannel(name,grp){var found=null;
 catalogue.forEach(function(c){if(fold(c.name)===fold(name)&&(!grp||fold(c.group)===fold(grp)))found=c;});
 if(!found)catalogue.forEach(function(c){if(fold(c.name)===fold(name))found=c;});
 return found;}
function railHtml(title,items){ /* items: [{channel,meta,badge}] */
 if(!items.length)return '';
 return '<section class="rail"><h2 class="railTitle">'+KanalistoPoster.esc(title)+'</h2><div class="railRow">'+
  items.map(function(it){return KanalistoPoster.cardHtml(it.channel,
   posterOpts({meta:it.meta,badge:it.badge}));}).join('')+'</div></section>';}
function bindPosters(root){root.querySelectorAll('.poster').forEach(function(b){
 b.onclick=function(){var c=findChannel(b.getAttribute('data-name'));
  if(c)play(c);else $('stats').textContent='Not in your playlist';};});}
function renderHome(){
 $('results').classList.add('hidden');$('home').classList.remove('hidden');
 var trendItems=trending.map(function(t){var c=findChannel(t.title,t.group);
   return {channel:c||{name:t.title,group:t.group},meta:t.group,
    badge:'\u25b6 '+KanalistoPoster.formatPlays(t.plays)};}).slice(0,20);
 var hero=(trendItems[0]&&findChannel(trending[0].title,trending[0].group))||
  (recent[0]&&findChannel(recent[0].name,recent[0].group))||catalogue[0];
 if(hero){var isFav=(favourites.indexOf(channelKey(hero))>=0||favourites.indexOf(fold(hero.name))>=0);
  $('hero').innerHTML=KanalistoPoster.artHtml(hero,posterOpts())+
   '<div class="heroShade"></div><div class="heroBody">'+
   '<div class="heroKicker">'+(trending.length?'#1 Trending':'Featured')+'</div>'+
   '<div class="heroTitle">'+KanalistoPoster.esc(hero.name)+'</div>'+
   '<div class="heroMeta">'+KanalistoPoster.esc(hero.group||'')+
   (trending[0]?' · \u25b6 '+KanalistoPoster.formatPlays(trending[0].plays)+' plays':'')+'</div>'+
   '<div class="heroBtns"><button id="heroPlay" class="focusable heroPlay">\u25b6 Play</button>'+
   '<button id="heroFav" class="focusable heroFav">'+(isFav?'\u2605 My List':'\u2606 My List')+'</button></div></div>';
  $('heroPlay').onclick=function(){play(hero);};
  $('heroFav').onclick=function(){toggleFavourite(hero);renderHome();};}
 var rails='';
 rails+=railHtml('Trending now',trendItems);
 rails+=railHtml('Continue watching',recent.map(function(r){
   var c=findChannel(r.name,r.group);return c?{channel:c,meta:c.group}:null;})
   .filter(Boolean).slice(0,20));
 rails+=railHtml('My List',catalogue.filter(function(c){
   return (favourites.indexOf(channelKey(c))>=0||favourites.indexOf(fold(c.name))>=0);})
   .map(function(c){return {channel:c,meta:c.group};}).slice(0,20));
 var byGroup={};catalogue.forEach(function(c){(byGroup[c.group]=byGroup[c.group]||[]).push(c);});
 Object.keys(byGroup).sort(function(a,b){return byGroup[b].length-byGroup[a].length;})
  .slice(0,6).forEach(function(g){
   rails+=railHtml(g,byGroup[g].slice(0,20).map(function(c){
    return {channel:c,meta:c.group};}));});
 $('rails').innerHTML=rails;bindPosters($('rails'));}
function toggleFavourite(c){var key=channelKey(c),at=favourites.indexOf(key);
 if(at>=0)favourites.splice(at,1);else favourites.push(key);
 localStorage.setItem('kanalisto.favourites',JSON.stringify(favourites));
 reportState(current?'playing':'idle');}
function renderResults(){var box=$('results');
 box.innerHTML=filtered.slice(0,60).map(function(c){
  return KanalistoPoster.cardHtml(c,posterOpts({meta:c.group}));}).join('')||
  '<p>No channels match.</p>';
 bindPosters(box);}
function inject(url,u,p){return (url||'').split('{username}').join(encodeURIComponent(u||''))
 .split('{password}').join(encodeURIComponent(p||''));}
function buildStreamUrl(c){var tpl=c.streamUrlTemplate||c.url||'';
 var url=tpl.charAt(0)==='/'?providerBase.replace(/\/$/,'')+tpl:tpl;
 return inject(url,tvUsername,tvPassword);}
function play(c){current=c;var url=buildStreamUrl(c);reportState('playing');
 recent=[{name:c.name,group:c.group||'',at:Date.now()}].concat(
  recent.filter(function(r){return fold(r.name)!==fold(c.name);})).slice(0,20);
 localStorage.setItem('kanalisto.recent',JSON.stringify(recent));
 if(shareTrending&&deviceId&&url.indexOf('example.com')===-1){
  api('/devices/'+deviceId+'/trending/play',{method:'POST',
   body:JSON.stringify({title:c.name,group:c.group||'Other'})}).catch(function(){});}
 $('player').classList.remove('hidden');$('nowPlaying').textContent=c.name;
 $('playNote').textContent=(url.indexOf('example.com')>-1)
  ?'Sample stream (example.com) — add your playlist on your phone for real playback.'
  :'Playing direct from provider. Back returns to channels.';
 var v=$('video');v.src=url;var pr=v.play();if(pr&&pr.catch)pr.catch(function(){
  $('playNote').textContent='Playback failed. Check stream format/credentials. webOS plays HLS (.m3u8) natively; some providers/codecs may not be supported.';});
 $('closePlayer').focus();}
function closePlayer(){var v=$('video');v.pause();v.removeAttribute('src');v.load();reportState('stopped');
 $('player').classList.add('hidden');search();var f=document.querySelector('#heroPlay,.poster');if(f)f.focus();}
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
  if(e.status===401||e.status===404)throw e;
  if(attempt>=8)throw e;
  setPairStatus(attempt<2?'Connecting…':'Waking server… (free tier can take a minute)');
  return new Promise(function(r){setTimeout(r,Math.min(3000+attempt*2000,12000));})
   .then(function(){return apiRetry(path,opts,attempt+1);});});}
function api(path,opts){opts=opts||{};opts.headers={'Content-Type':'application/json'};
 if(deviceToken)opts.headers.Authorization='Bearer '+deviceToken;
 return fetch(apiBase()+path,opts).then(function(r){return r.json().then(function(j){
  if(!r.ok){var e=new Error(j.error||('HTTP '+r.status));e.status=r.status;throw e;}
  return j;});});}
/* Backend is in-memory (free tier): a restart wipes this TV's device
   record, so polling returns 401/404 forever. Recover by re-registering
   and showing a fresh pairing code + QR instead of getting stuck.
   Local catalogue/credentials stay on the TV; phone re-pairs + re-syncs. */
function isLostDevice(e){return e&&(e.status===401||e.status===404);}
function recoverLostDevice(){
 if(recovering||creatingPairing)return;recovering=true;
 deviceId='';deviceToken='';hasPairCode=false;pairingExpiresAt=0;
 localStorage.removeItem('kanalisto.deviceId');
 localStorage.removeItem('kanalisto.deviceToken');
 localStorage.removeItem('kanalisto.ready');
 $('pairCode').textContent='······';$('pairQr').innerHTML='';
 showView('pair');
 setPairStatus('Server restarted — new pairing code coming up. Pair your phone again.');
 createPairing().then(function(){recovering=false;},function(){recovering=false;});
}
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
 else if(cmd.type==='favourite'&&cmd.channel){
  toggleFavourite({id:cmd.channel.id,name:cmd.channel.name,group:cmd.channel.group});}}
function pollCommands(){if(polling||!deviceId)return;polling=true;
 api('/devices/'+deviceId+'/commands?wait=10000').then(function(data){
  (data.commands||[]).forEach(function(cmd){executeCommand(cmd);
   api('/devices/'+deviceId+'/commands/'+cmd.id+'/ack',{method:'POST',body:'{}'}).catch(function(){});});
 }).catch(function(e){if(isLostDevice(e))recoverLostDevice();})
 .then(function(){polling=false;setTimeout(pollCommands,2000);});}
/* ---- phone-first onboarding: pair -> phone adds playlist -> ready ---- */
function createPairing(){
 if(creatingPairing)return Promise.resolve();
 creatingPairing=true;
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
  $('pairCode').textContent=data.pairingCode;hasPairCode=true;
  try{$('pairQr').innerHTML=KanalistoQr.svg(
   KanalistoQr.pairUrl(data.pairingCode,DEFAULT_API),{size:340,label:'Scan to pair phone'});}
  catch(e){$('pairQr').innerHTML='';}
  setPairStatus('Waiting for your phone… Scan the QR or enter the code. Code expires in 5 minutes.');
  pollCommands();pollOnboarding();
 }).catch(function(e){setPairStatus(e.message);})
 .then(function(){creatingPairing=false;});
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
function fetchServiceLogos(offset,acc){
 return KanalistoTvService.getLocalLogosPage(offset,500).then(function(page){
  Object.keys(page.entries||{}).forEach(function(k){acc[k]=page.entries[k];});
  if(offset+Object.keys(page.entries||{}).length<page.total)
   return fetchServiceLogos(offset+Object.keys(page.entries||{}).length,acc);
  return acc;}).catch(function(){return acc;});
}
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
    tvFetch=true;
    /* TV does the heavy lifting: the packaged Node JS service downloads
       natively (no browser CORS), parses/indexes locally, stores
       credentials TV-only, syncs metadata/templates to the backend.
       Fall back to in-browser fetch only if the service is unavailable
       (older package / non-webOS). */
    setPairStatus('Downloading playlist on this TV…');
    var serviceLoad=(window.KanalistoTvService&&KanalistoTvService.available())
      ?KanalistoTvService.ping().then(function(pong){
         if(!pong)throw new Error('TV service unavailable');
         return KanalistoTvService.loadPlaylist({
          playlistUrl:payload.playlistUrl,providerBase:payload.providerBase,
          username:payload.username,password:payload.password,
          apiBase:apiBase(),deviceId:deviceId,deviceToken:deviceToken
         },function(st){
          if(st.stage==='xtream_auth')setPairStatus('Signing in to provider (Xtream)…');
          else if(st.stage==='xtream_live')setPairStatus('Loading live channels (Xtream)…');
          else if(st.stage==='xtream_vod')setPairStatus('Loading movies… '+st.channels+' so far');
          else if(st.stage==='xtream_series')setPairStatus('Loading series… '+st.channels+' so far');
          else if(st.stage==='downloading')setPairStatus('Downloading playlist on this TV… '+
           Math.round((st.bytes||0)/1048576*10)/10+' MB');
          else if(st.stage==='parsing')setPairStatus('Reading channels on this TV…');
          else if(st.stage==='syncing')setPairStatus('Syncing '+st.channels+' channels…');
         }).then(function(result){
          var creds=result.credentials||payload;
          storeCredentials(creds.providerBase,creds.username,creds.password);
          return fetchServiceLogos(0,{}).then(function(logos){
           if(Object.keys(logos).length){localLogos=logos;
            try{localStorage.setItem('kanalisto.localLogos',JSON.stringify(localLogos));}catch(e){}}
           return null; /* catalogue already synced by the service */
          });
         });
       })
      :Promise.reject(new Error('TV service unavailable'));
    return serviceLoad.catch(function(serviceError){
     if(serviceError&&serviceError.code&&serviceError.code!=='')throw serviceError;
     setPairStatus('Downloading playlist on this TV…');
     return KanalistoPlaylistFetch.fetchAndParse(payload).then(function(result){
     storeCredentials(result.providerBase,result.username,result.password);
     if(result.localLogos){localLogos=result.localLogos;
      try{localStorage.setItem('kanalisto.localLogos',JSON.stringify(localLogos));}catch(e){}}
     setPairStatus('Sending '+result.channels.length+' channels to catalogue…');
     return apiRetry('/devices/'+deviceId+'/catalogue',{method:'POST',body:JSON.stringify({
      name:'My playlist',providerHash:result.providerHash,channels:result.channels})});
     });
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
  if(isLostDevice(e)){recoverLostDevice();return;}
  setPairStatus('Loading failed: '+e.message+(e.code?' (code: '+e.code+')':''));
  if(tvFetch){ /* tell the phone; it offers upload/paste instead */
   api('/devices/'+deviceId+'/onboarding/error',{method:'POST',
    body:JSON.stringify({message:e.message,code:e.code||null})}).catch(function(){});}
 }).then(function(){onboardingBusy=false;});
}
function pollOnboarding(){
 if(!deviceId)return;
 api('/devices/'+deviceId+'/onboarding').then(function(st){
  if(st.onboardingStatus==='waiting_pair'){
   if(!hasPairCode||(Date.now()>pairingExpiresAt&&pairingExpiresAt)){createPairing();return;}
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
 }).catch(function(e){
  if(isLostDevice(e))recoverLostDevice();
  else setPairStatus('Connecting… waking server if needed.');})
 .then(function(){setTimeout(pollOnboarding,3000);});
}
function fetchTrending(){api('/trending?limit=20').then(function(d){
 trending=d.trending||[];if(!$('search').value&&group==='All')renderHome();
}).catch(function(){});}
function renderTrendingToggle(){$('trendingToggle').textContent=
 'Share trending: '+(shareTrending?'on':'off');}
$('trendingToggle').onclick=function(){shareTrending=!shareTrending;
 localStorage.setItem('kanalisto.shareTrending',shareTrending?'1':'0');
 renderTrendingToggle();};
renderTrendingToggle();
$('saveApi').onclick=function(){
 var v=$('apiBase').value.trim();
 if(v)localStorage.setItem('kanalisto.apiBase',v);else localStorage.removeItem('kanalisto.apiBase');
 $('apiStatus').textContent=v?'Advanced override saved.':'Using built-in server.';};
$('resetPairBtn').onclick=function(){
 ['kanalisto.deviceId','kanalisto.deviceToken','kanalisto.ready','kanalisto.catalogue',
  'kanalisto.providerBase','kanalisto.username','kanalisto.password','kanalisto.tvKeyJwk','kanalisto.localLogos','kanalisto.recent']
  .forEach(function(k){localStorage.removeItem(k);});
 deviceId='';deviceToken='';providerBase='';tvUsername='';tvPassword='';hasPairCode=false;$('pairQr').innerHTML='';
 if(window.KanalistoTvService)KanalistoTvService.clear();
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
 if(best){best.focus();if(best.scrollIntoView)best.scrollIntoView({block:'nearest',inline:'nearest'});}}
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

renderGroups();search();fetchTrending();setInterval(fetchTrending,5*60*1000);
if(localStorage.getItem('kanalisto.ready')==='1'&&deviceId){
 showView('browse');var hp=$('heroPlay');if(hp)hp.focus();pollCommands();pollOnboarding();
}else{
 showView('pair');
 if(deviceId&&deviceToken){pollCommands();pollOnboarding();}
 else createPairing();
}
})();
