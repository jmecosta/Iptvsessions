'use strict';
/* Kanalisto Tizen TV app. Phone-first onboarding: TV shows a pairing code,
   phone adds the playlist, credentials arrive encrypted to this TV only.
   No typing/import on the TV. No channels included, no video proxying. */

var state = {
  channels: (window.KANALISTO_SAMPLE || []).slice(),
  group: 'All',
  query: '',
  results: [],
  focusIndex: 0,          // index into focusables()
  view: 'pair',           // pair | main | player | panel
  source: 'Sample catalogue (fake channels)',
  apiBase: localStorage.getItem('kanalisto.apiBase') || '',
  defaultApi: (window.KANALISTO_CONFIG && window.KANALISTO_CONFIG.apiBaseDefault) || 'https://kanalisto.onrender.com',
  onboardingBusy: false,
  pairingExpiresAt: 0,
  hasPairCode: false,
  recovering: false,
  creatingPairing: false,
  // Credential-free pairing: credentials + provider base live ONLY on this TV.
  deviceId: localStorage.getItem('kanalisto.deviceId') || '',
  deviceToken: localStorage.getItem('kanalisto.deviceToken') || '',
  providerBase: localStorage.getItem('kanalisto.providerBase') || '',
  username: localStorage.getItem('kanalisto.username') || '',
  password: localStorage.getItem('kanalisto.password') || '',
  favourites: JSON.parse(localStorage.getItem('kanalisto.favourites') || '[]'),
  recent: JSON.parse(localStorage.getItem('kanalisto.recent') || '[]'),
  localLogos: JSON.parse(localStorage.getItem('kanalisto.localLogos') || '{}'),
  trending: [],
  shareTrending: localStorage.getItem('kanalisto.shareTrending') !== '0',
  current: null,
  polling: false
};

function $(id){ return document.getElementById(id); }
function fold(s){ return (s||'').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,''); }
function esc(s){ return String(s==null?'':s).replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];}); }

/* ---- credential templatizing: never store real credentials ---- */
function templatize(url){
  return String(url||'')
    .replace(/(\/live\/)[^\/]+\/[^\/]+\//i,'$1{username}/{password}/')
    .replace(/([?&]username=)[^&]+/i,'$1{username}')
    .replace(/([?&]password=)[^&]+/i,'$1{password}')
    .replace(/^(https?:\/\/)[^:@\/]+:[^@\/]+@/i,'$1{username}:{password}@');
}
function inject(url, username, password){
  return String(url||'').split('{username}').join(encodeURIComponent(username||''))
                        .split('{password}').join(encodeURIComponent(password||''));
}

/* ---- search ---- */
function search(){
  var t0=performance.now(), q=fold(state.query.trim()), tokens=q.split(/\s+/).filter(Boolean);
  var scored=[];
  state.channels.forEach(function(c){
    if(state.group!=='All' && c.group!==state.group) return;
    if(!tokens.length){ scored.push({c:c,score:1}); return; }
    var name=fold(c.name), group=fold(c.group), score=0, ok=true;
    tokens.forEach(function(t){
      if(name===t) score+=100;
      else if(name.indexOf(t)===0) score+=80;
      else if(name.split(/\s+/).some(function(w){return w.indexOf(t)===0;})) score+=60;
      else if(name.indexOf(t)>=0) score+=40;
      else if(group.indexOf(t)>=0) score+=10;
      else ok=false;
    });
    if(ok) scored.push({c:c,score:score});
  });
  scored.sort(function(a,b){ return b.score-a.score || a.c.name.localeCompare(b.c.name); });
  state.results=scored.slice(0,48).map(function(s){return s.c;});
  var ms=performance.now()-t0;
  $('searchMs').textContent=state.results.length+' · '+ms.toFixed(1)+' ms';
  $('stats').textContent=state.channels.length+' channels';
  if(!q && state.group==='All') renderHome();
  else { $('home').classList.add('hidden'); $('results').classList.remove('hidden'); renderResults(); }
}

function groups(){
  var set={All:state.channels.length};
  state.channels.forEach(function(c){ set[c.group]=(set[c.group]||0)+1; });
  return Object.keys(set).sort(function(a,b){ return a==='All'?-1:b==='All'?1:a.localeCompare(b); })
    .map(function(g){ return {name:g,count:set[g]}; });
}
function renderGroups(){
  $('groups').innerHTML=groups().map(function(g){
    return '<button class="chip focusable'+(state.group===g.name?' active':'')+'" data-group="'+esc(g.name)+'">'+esc(g.name)+' ('+g.count+')</button>';
  }).join('');
  Array.prototype.forEach.call(document.querySelectorAll('.chip'),function(el){
    el.addEventListener('click',function(){ state.group=el.getAttribute('data-group'); search(); renderGroups(); setFocus(1); });
  });
}
function posterOpts(extra){ var o={providerBase:state.providerBase,username:state.username,
  password:state.password,localLogos:state.localLogos}; for(var k in extra) o[k]=extra[k]; return o; }
function findChannel(name,grp){ var found=null;
  state.channels.forEach(function(c){ if(fold(c.name)===fold(name)&&(!grp||fold(c.group)===fold(grp))) found=c; });
  if(!found) state.channels.forEach(function(c){ if(fold(c.name)===fold(name)) found=c; });
  return found; }
function railHtml(title,items){
  if(!items.length) return '';
  return '<section class="rail"><h2 class="railTitle">'+esc(title)+'</h2><div class="railRow">'+
    items.map(function(it){ return KanalistoPoster.cardHtml(it.channel,
      posterOpts({meta:it.meta,badge:it.badge})); }).join('')+'</div></section>'; }
function bindPosters(root){
  Array.prototype.forEach.call(root.querySelectorAll('.poster'),function(el){
    el.addEventListener('click',function(){
      var c=findChannel(el.getAttribute('data-name'));
      if(c) play(c); else $('stats').textContent='Not in your playlist';
    });
  }); }
function toggleFavourite(c){ var key=channelKey(c), at=state.favourites.indexOf(key);
  if(at>=0) state.favourites.splice(at,1); else state.favourites.push(key);
  localStorage.setItem('kanalisto.favourites',JSON.stringify(state.favourites));
  reportState(state.view==='player'?'playing':'idle'); }
function renderHome(){
  $('results').classList.add('hidden'); $('home').classList.remove('hidden');
  var trendItems=state.trending.map(function(t){ var c=findChannel(t.title,t.group);
    return {channel:c||{name:t.title,group:t.group},meta:t.group,
      badge:'\u25b6 '+KanalistoPoster.formatPlays(t.plays)}; }).slice(0,20);
  var hero=(state.trending[0]&&findChannel(state.trending[0].title,state.trending[0].group))||
    (state.recent[0]&&findChannel(state.recent[0].name,state.recent[0].group))||state.channels[0];
  if(hero){ var isFav=(state.favourites.indexOf(channelKey(hero))>=0||state.favourites.indexOf(fold(hero.name))>=0);
    $('hero').innerHTML=KanalistoPoster.artHtml(hero,posterOpts())+
      '<div class="heroShade"></div><div class="heroBody">'+
      '<div class="heroKicker">'+(state.trending.length?'#1 Trending':'Featured')+'</div>'+
      '<div class="heroTitle">'+esc(hero.name)+'</div>'+
      '<div class="heroMeta">'+esc(hero.group||'')+
      (state.trending[0]?' · \u25b6 '+KanalistoPoster.formatPlays(state.trending[0].plays)+' plays':'')+'</div>'+
      '<div class="heroBtns"><button id="heroPlay" class="focusable heroPlay">\u25b6 Play</button>'+
      '<button id="heroFav" class="focusable heroFav">'+(isFav?'\u2605 My List':'\u2606 My List')+'</button></div></div>';
    $('heroPlay').addEventListener('click',function(){ play(hero); });
    $('heroFav').addEventListener('click',function(){ toggleFavourite(hero); renderHome(); applyFocus(); }); }
  var rails='';
  rails+=railHtml('Trending now',trendItems);
  rails+=railHtml('Continue watching',state.recent.map(function(r){
    var c=findChannel(r.name,r.group); return c?{channel:c,meta:c.group}:null; })
    .filter(Boolean).slice(0,20));
  rails+=railHtml('My List',state.channels.filter(function(c){
    return (state.favourites.indexOf(channelKey(c))>=0||state.favourites.indexOf(fold(c.name))>=0); })
    .map(function(c){ return {channel:c,meta:c.group}; }).slice(0,20));
  var byGroup={}; state.channels.forEach(function(c){ (byGroup[c.group]=byGroup[c.group]||[]).push(c); });
  Object.keys(byGroup).sort(function(a,b){ return byGroup[b].length-byGroup[a].length; })
    .slice(0,6).forEach(function(g){
      rails+=railHtml(g,byGroup[g].slice(0,20).map(function(c){
        return {channel:c,meta:c.group}; })); });
  $('rails').innerHTML=rails; bindPosters($('rails')); applyFocus();
}
function renderResults(){
  $('results').innerHTML=state.results.length ? state.results.map(function(c){
    return KanalistoPoster.cardHtml(c,posterOpts({meta:c.group}));
  }).join('') : '<p style="font-size:30px;color:#9fb0c3">No channels match.</p>';
  bindPosters($('results'));
  applyFocus();
}

/* ---- D-pad focus navigation ---- */
function focusables(){
  var root = state.view==='main' ? document
    : (state.view==='player' ? $('playerView') : (state.view==='pair' ? $('pairView') : $('panelView')));
  return Array.prototype.slice.call(root.querySelectorAll('.focusable')).filter(function(el){ return el.offsetParent!==null; });
}
function applyFocus(){
  var els=focusables();
  els.forEach(function(el,i){ el.classList.toggle('focused', i===state.focusIndex); });
  if(els[state.focusIndex]) els[state.focusIndex].scrollIntoView({block:'nearest',inline:'nearest'});
}
function setFocus(i){
  var els=focusables(); if(!els.length) return;
  state.focusIndex=Math.max(0,Math.min(i,els.length-1)); applyFocus();
}
function move(dx,dy){
  var els=focusables(), cur=els[state.focusIndex]; if(!cur) return;
  var r=cur.getBoundingClientRect(), best=-1, bestScore=1e18;
  els.forEach(function(el,i){
    if(i===state.focusIndex) return;
    var b=el.getBoundingClientRect(), cx=b.left+b.width/2-(r.left+r.width/2), cy=b.top+b.height/2-(r.top+r.height/2);
    if(dx>0&&cx<=10||dx<0&&cx>=-10||dy>0&&cy<=10||dy<0&&cy>=-10) return;
    var score=Math.abs(dx?cx:cy)*2+Math.abs(dx?cy:cx);
    if(score<bestScore){bestScore=score;best=i;}
  });
  if(best>=0) setFocus(best);
}

/* ---- views ---- */
function show(view){
  state.view=view;
  $('mainView').classList.toggle('hidden',view!=='main');
  $('pairView').classList.toggle('hidden',view!=='pair');
  $('playerView').classList.toggle('hidden',view!=='player');
  $('panelView').classList.toggle('hidden',view!=='panel');
  state.focusIndex=0; applyFocus();
}
function buildStreamUrl(channel){
  var tpl = channel.streamUrlTemplate || channel.url || '';
  var url = tpl.charAt(0) === '/' ? state.providerBase.replace(/\/$/, '') + tpl : tpl;
  return inject(url, state.username, state.password);
}
function play(channel){
  if(!channel) return;
  state.current = channel;
  show('player');
  $('playerTitle').textContent=channel.name;
  $('playerMeta').textContent=channel.group+' · stream goes provider → TV directly, Kanalisto never proxies video';
  $('playerError').textContent='';
  var v=$('video');
  /* Native <video> + HLS: Tizen supports HLS in the browser engine on most models;
     production should use Samsung AVPlay (webapis.avplay) for full codec/DRM-free stream support. See README. */
  v.src=buildStreamUrl(channel);
  reportState('playing');
  state.recent=[{name:channel.name,group:channel.group||'',at:Date.now()}].concat(
    state.recent.filter(function(r){ return fold(r.name)!==fold(channel.name); })).slice(0,20);
  localStorage.setItem('kanalisto.recent',JSON.stringify(state.recent));
  if(state.shareTrending && state.deviceId && v.src.indexOf('example.com')===-1){
    api('/devices/'+state.deviceId+'/trending/play',{method:'POST',
      body:JSON.stringify({title:channel.name,group:channel.group||'Other'})}).catch(function(){}); }
  var p=v.play(); if(p&&p.catch) p.catch(function(){ $('playerError').textContent='Stream did not start. Sample channels are fake; add your playlist on your phone to play real streams.'; });
  v.onerror=function(){ $('playerError').textContent='Playback error. Sample channels are fake (example.com); add your playlist on your phone to play.'; };
}
function stopPlayer(){ var v=$('video'); v.pause(); v.removeAttribute('src'); v.load(); reportState('stopped'); search(); show('main'); }


/* ---- credential-free pairing + phone remote ----
   Backend sees only channel metadata/path templates. Credentials and the
   provider hostname are stored only in this TV's localStorage and injected
   locally at play time. NOTE: localStorage is plaintext on the TV;
   production should use platform secure storage where available. */
function apiBase(){ return (state.apiBase || state.defaultApi).replace(/\/$/, ''); }
function setPairStatus(text){ $('pairStatus').textContent = text; }
function api(path, opts){
  opts = opts || {};
  opts.headers = { 'Content-Type': 'application/json' };
  if(state.deviceToken) opts.headers.Authorization = 'Bearer ' + state.deviceToken;
  return fetch(apiBase() + path, opts)
    .then(function(r){ return r.json().then(function(j){
      if(!r.ok){ var e = new Error(j.error || ('HTTP ' + r.status)); e.status = r.status; throw e; }
      return j; }); });
}
/* Backend is in-memory (free tier): a restart wipes this TV's device
   record, so polling returns 401/404 forever. Recover by re-registering
   and showing a fresh pairing code + QR instead of getting stuck. */
function isLostDevice(e){ return e && (e.status === 401 || e.status === 404); }
function recoverLostDevice(){
  if(state.recovering || state.creatingPairing) return;
  state.recovering = true;
  state.deviceId = ''; state.deviceToken = '';
  state.hasPairCode = false; state.pairingExpiresAt = 0;
  localStorage.removeItem('kanalisto.deviceId');
  localStorage.removeItem('kanalisto.deviceToken');
  localStorage.removeItem('kanalisto.ready');
  $('pairCode').textContent = '······'; $('pairQr').innerHTML = '';
  show('pair');
  setPairStatus('Server restarted — new pairing code coming up. Pair your phone again.');
  createPairing().then(function(){ state.recovering = false; },
                       function(){ state.recovering = false; });
}
/* Free-tier server may sleep: retry with a friendly waking state instead of
   ever asking the user for a URL. */
function apiRetry(path, opts, attempt){
  attempt = attempt || 0;
  return api(path, opts).catch(function(e){
    if(e.status === 401 || e.status === 404) throw e;
    if(attempt >= 8) throw e;
    setPairStatus(attempt < 2 ? 'Connecting…' : 'Waking server… (free tier can take a minute)');
    return new Promise(function(r){ setTimeout(r, Math.min(3000 + attempt * 2000, 12000)); })
      .then(function(){ return apiRetry(path, opts, attempt + 1); });
  });
}
function reportState(status){
  if(!state.deviceId) return;
  var now = state.current ? { id: state.current.id || '', name: state.current.name, group: state.current.group || '' } : null;
  api('/devices/' + state.deviceId + '/state', { method: 'POST',
    body: JSON.stringify({ status: status, nowPlaying: now, favourites: state.favourites }) }).catch(function(){});
}
function channelKey(c){ return c.id || (fold(c.name) + '|' + fold(c.group)); }
function executeCommand(cmd){
  var v = $('video');
  if(cmd.type === 'play' && cmd.channel){
    var found = null;
    state.channels.forEach(function(c){ if(channelKey(c) === cmd.channel.id || fold(c.name) === fold(cmd.channel.name)) found = c; });
    play(found || { name: cmd.channel.name, group: cmd.channel.group, streamUrlTemplate: cmd.channel.streamUrlTemplate });
  } else if(cmd.type === 'pause'){ v.pause(); reportState('paused'); }
  else if(cmd.type === 'resume'){ v.play(); reportState('playing'); }
  else if(cmd.type === 'stop'){ stopPlayer(); }
  else if(cmd.type === 'channel_up' || cmd.type === 'channel_down'){
    var list = state.results.length ? state.results : state.channels;
    var i = state.current ? list.indexOf(state.current) : -1;
    i = (i + (cmd.type === 'channel_up' ? 1 : -1) + list.length) % list.length;
    play(list[i]);
  } else if(cmd.type === 'favourite' && cmd.channel){
    toggleFavourite({id:cmd.channel.id,name:cmd.channel.name,group:cmd.channel.group});
  }
}
function pollCommands(){
  if(state.polling || !state.deviceId) return;
  state.polling = true;
  api('/devices/' + state.deviceId + '/commands?wait=10000').then(function(data){
    (data.commands || []).forEach(function(cmd){
      executeCommand(cmd);
      api('/devices/' + state.deviceId + '/commands/' + cmd.id + '/ack', { method: 'POST', body: '{}' }).catch(function(){});
    });
  }).catch(function(e){ if(isLostDevice(e)) recoverLostDevice(); }).then(function(){
    state.polling = false;
    setTimeout(pollCommands, 2000); // simple polling; production: WebSocket/SSE
  });
}
/* ---- phone-first onboarding: pair -> phone adds playlist -> ready ---- */
function createPairing(){
  if(state.creatingPairing) return Promise.resolve();
  state.creatingPairing = true;
  show('pair'); setPairStatus('Connecting…');
  return KanalistoCrypto.ensureTvKeyPair().then(function(record){
    return apiRetry('/pairing', { method: 'POST', body: JSON.stringify({
      deviceName: 'Samsung TV', platform: 'tizen', publicKeyJwk: record.publicJwk }) });
  }).then(function(data){
    state.deviceId = data.deviceId; state.deviceToken = data.deviceToken;
    state.pairingExpiresAt = Date.parse(data.expiresAt) || (Date.now() + 5 * 60 * 1000);
    localStorage.setItem('kanalisto.deviceId', data.deviceId);
    localStorage.setItem('kanalisto.deviceToken', data.deviceToken);
    localStorage.removeItem('kanalisto.ready');
    $('pairCode').textContent = data.pairingCode; state.hasPairCode = true;
    try { $('pairQr').innerHTML = KanalistoQr.svg(
      KanalistoQr.pairUrl(data.pairingCode, state.defaultApi),
      { size: 340, label: 'Scan to pair phone' }); }
    catch(e){ $('pairQr').innerHTML = ''; }
    setPairStatus('Waiting for your phone… Scan the QR or enter the code. Code expires in 5 minutes.');
    pollCommands(); pollOnboarding();
  }).catch(function(e){ setPairStatus(e.message); })
  .then(function(){ state.creatingPairing = false; });
}
function fetchCataloguePages(offset, acc){
  return apiRetry('/devices/' + state.deviceId + '/catalogue?offset=' + offset + '&limit=2000')
  .then(function(page){
    var rows = acc.concat(page.channels || []);
    if(rows.length < page.total) return fetchCataloguePages(rows.length, rows);
    return rows;
  });
}
function storeCredentials(base, user, pass){
  state.providerBase = base || ''; state.username = user || ''; state.password = pass || '';
  localStorage.setItem('kanalisto.providerBase', state.providerBase);
  localStorage.setItem('kanalisto.username', state.username);
  localStorage.setItem('kanalisto.password', state.password);
}
function processPlaylist(){
  if(state.onboardingBusy) return; state.onboardingBusy = true;
  setPairStatus('Playlist received — loading catalogue…');
  var tvFetch = false;
  apiRetry('/devices/' + state.deviceId + '/credential-relay').then(function(relay){
    tvFetch = relay.purpose === 'tv-fetch';
    return KanalistoCrypto.decryptRelay(relay).then(function(payload){
      storeCredentials(payload.providerBase, payload.username, payload.password);
      return apiRetry('/devices/' + state.deviceId + '/credential-relay/ack',
        { method: 'POST', body: JSON.stringify({ relayId: relay.relayId }) }).catch(function(){})
      .then(function(){
        if(!payload.playlistUrl) return null;
        /* Provider blocked the phone browser (CORS): fetch the M3U here on
           the TV, parse locally, upload metadata/templates only. */
        tvFetch = true;
        setPairStatus('Downloading playlist on this TV…');
        return KanalistoPlaylistFetch.fetchAndParse(payload).then(function(result){
          storeCredentials(result.providerBase, result.username, result.password);
          if(result.localLogos){ state.localLogos=result.localLogos;
            try{ localStorage.setItem('kanalisto.localLogos',JSON.stringify(state.localLogos)); }catch(e){} }
          setPairStatus('Sending ' + result.channels.length + ' channels to catalogue…');
          return apiRetry('/devices/' + state.deviceId + '/catalogue', { method: 'POST',
            body: JSON.stringify({ name: 'My playlist', providerHash: result.providerHash,
              channels: result.channels }) });
        });
      });
    });
  }).catch(function(e){
    if(/No credential relay|already delivered/.test(e.message)) return null;
    throw e;
  }).then(function(){ return fetchCataloguePages(0, []); })
  .then(function(rows){
    state.channels = rows; state.group = 'All'; state.query = ''; $('searchInput').value = '';
    state.source = 'Your catalogue';
    try { localStorage.setItem('kanalisto.catalogue', JSON.stringify(rows)); } catch(e) {}
    localStorage.setItem('kanalisto.ready', '1');
    renderGroups(); search(); show('main');
    return apiRetry('/devices/' + state.deviceId + '/onboarding/ready',
      { method: 'POST', body: '{}' }).catch(function(){});
  }).catch(function(e){
    if(isLostDevice(e)){ recoverLostDevice(); return; }
    setPairStatus('Loading failed: ' + e.message);
    if(tvFetch){ /* tell the phone; it offers upload/paste instead */
      api('/devices/' + state.deviceId + '/onboarding/error', { method: 'POST',
        body: JSON.stringify({ message: e.message }) }).catch(function(){});
    }
  }).then(function(){ state.onboardingBusy = false; });
}
function pollOnboarding(){
  if(!state.deviceId) return;
  api('/devices/' + state.deviceId + '/onboarding').then(function(st){
    if(st.onboardingStatus === 'waiting_pair'){
      if(!state.hasPairCode || (state.pairingExpiresAt && Date.now() > state.pairingExpiresAt)){ createPairing(); return; }
      setPairStatus('Waiting for your phone…');
    } else if(st.onboardingStatus === 'paired_waiting_playlist'){
      $('pairCode').textContent = '✓';
      setPairStatus(st.onboardingError ? ('Playlist failed: ' + st.onboardingError)
      : 'Phone paired. Add your playlist on the phone: Remote → Add playlist.');
    } else if(st.onboardingStatus === 'loading_catalogue'){
      processPlaylist();
    } else if(st.onboardingStatus === 'ready'){
      if(localStorage.getItem('kanalisto.ready') !== '1') processPlaylist();
    }
  }).catch(function(e){
    if(isLostDevice(e)) recoverLostDevice();
    else setPairStatus('Connecting… waking server if needed.');
  })
  .then(function(){ setTimeout(pollOnboarding, 3000); });
}
function showDemo(){
  state.channels = (window.KANALISTO_SAMPLE || []).slice();
  state.source = 'Demo catalogue (fake channels)'; state.group = 'All';
  renderGroups(); search(); show('main');
}

function panel(title, html){
  $('panelTitle').textContent=title; $('panelBody').innerHTML=html; show('panel');
}
function settingsPanel(){
  panel('Settings',
    '<p>Add or change your playlist on your phone: Remote → Add playlist. Nothing to type here.</p>' +
    '<button class="btn focusable" id="demoBtn">Browse demo channels</button>' +
    '<button class="btn focusable" id="trendingToggle">Share trending: ' + (state.shareTrending?'on':'off') + '</button>' +
    '<p>Trending shares only anonymous counts (title + group). No account, credentials, provider or stream address is ever sent.</p>' +
    '<button class="btn focusable" id="resetPair">Unpair / reset this TV</button>' +
    '<p style="margin-top:24px">Advanced (development only): backend API override. Leave empty — the built-in server is used automatically.</p>' +
    '<input class="field focusable" id="apiBase" type="text" value="' + esc(state.apiBase) + '" placeholder="Built-in server">' +
    '<button class="btn focusable" id="saveApi">Save override</button>' +
    '<p style="margin-top:18px">Bring-your-own-playlist accelerator. No channels included, no shared accounts, no video proxying. Playlist credentials live only on this TV.</p>');
  $('demoBtn').addEventListener('click', showDemo);
  $('trendingToggle').addEventListener('click', function(){
    state.shareTrending=!state.shareTrending;
    localStorage.setItem('kanalisto.shareTrending', state.shareTrending?'1':'0');
    settingsPanel();
  });
  $('resetPair').addEventListener('click', function(){
    ['kanalisto.deviceId','kanalisto.deviceToken','kanalisto.ready','kanalisto.catalogue',
     'kanalisto.providerBase','kanalisto.username','kanalisto.password','kanalisto.tvKeyJwk','kanalisto.localLogos','kanalisto.recent']
     .forEach(function(k){ localStorage.removeItem(k); });
    state.deviceId = ''; state.deviceToken = ''; state.hasPairCode = false;
    $('pairQr').innerHTML = '';
    state.providerBase = ''; state.username = ''; state.password = '';
    createPairing();
  });
  $('saveApi').addEventListener('click', function(){
    state.apiBase = $('apiBase').value.trim();
    if(state.apiBase) localStorage.setItem('kanalisto.apiBase', state.apiBase);
    else localStorage.removeItem('kanalisto.apiBase');
    show('main');
  });
  setFocus(0);
}

/* ---- remote keys: Tizen key codes ---- */
var KEY={LEFT:37,UP:38,RIGHT:39,DOWN:40,ENTER:13,RETURN:10009,BACK:461,ESC:27,PLAY:415,PAUSE:19,PLAYPAUSE:10252};
document.addEventListener('keydown',function(e){
  var typing=document.activeElement===$('searchInput')||document.activeElement.classList.contains('field');
  if(e.keyCode===KEY.RETURN||e.keyCode===KEY.BACK||e.keyCode===KEY.ESC){
    if(state.view==='player'){ stopPlayer(); e.preventDefault(); }
    else if(state.view==='panel'){ show(localStorage.getItem('kanalisto.ready')==='1' ? 'main' : 'pair'); e.preventDefault(); }
    else if(window.tizen&&tizen.application){ try{tizen.application.getCurrentApplication().exit();}catch(err){} }
    return;
  }
  if(typing && [KEY.LEFT,KEY.RIGHT].indexOf(e.keyCode)>=0) return; // let cursor move in text fields
  if(e.keyCode===KEY.LEFT){ move(-1,0); e.preventDefault(); }
  else if(e.keyCode===KEY.RIGHT){ move(1,0); e.preventDefault(); }
  else if(e.keyCode===KEY.UP){ move(0,-1); e.preventDefault(); }
  else if(e.keyCode===KEY.DOWN){ move(0,1); e.preventDefault(); }
  else if(e.keyCode===KEY.ENTER){
    var els=focusables(), el=els[state.focusIndex];
    if(el&&document.activeElement!==el){ el.focus(); if(el.tagName!=='INPUT'&&el.tagName!=='TEXTAREA') el.click(); e.preventDefault(); }
  }
  else if(e.keyCode===KEY.PLAY||e.keyCode===KEY.PAUSE||e.keyCode===KEY.PLAYPAUSE){
    var v=$('video'); if(state.view==='player'){ v.paused?v.play():v.pause(); e.preventDefault(); }
  }
});

/* Register media keys with Tizen when available */
try{
  if(window.tizen&&tizen.tvinputdevice){
    ['MediaPlay','MediaPause','MediaPlayPause','MediaStop'].forEach(function(k){
      try{tizen.tvinputdevice.registerKey(k);}catch(err){}
    });
  }
}catch(err){}

$('searchInput').addEventListener('input',function(){ state.query=this.value; search(); });
$('btnDemo').addEventListener('click',showDemo);
$('btnDemo2').addEventListener('click',showDemo);
$('btnNewCode').addEventListener('click',createPairing);
$('btnSettings').addEventListener('click',settingsPanel);
$('btnPair').addEventListener('click',function(){
  if(state.deviceId && localStorage.getItem('kanalisto.ready')==='1'){ show('pair'); pollOnboarding(); }
  else createPairing();
});
$('btnClosePlayer').addEventListener('click',stopPlayer);
$('btnClosePanel').addEventListener('click',function(){ show('main'); });

try {
  var savedCatalogue = JSON.parse(localStorage.getItem('kanalisto.catalogue') || 'null');
  if(savedCatalogue && savedCatalogue.length){
    state.channels = savedCatalogue; state.source = 'Your catalogue';
  }
} catch(e) {}
renderGroups(); search();
function fetchTrending(){ api('/trending?limit=20').then(function(d){
  state.trending=d.trending||[];
  if(!state.query && state.group==='All' && state.view==='main') renderHome();
}).catch(function(){}); }
fetchTrending(); setInterval(fetchTrending, 5*60*1000);
if(localStorage.getItem('kanalisto.ready') === '1' && state.deviceId){
  show('main'); setFocus(0); pollCommands(); pollOnboarding();
} else {
  show('pair'); setFocus(0);
  if(state.deviceId && state.deviceToken){ pollCommands(); pollOnboarding(); }
  else createPairing();
}
