'use strict';
/* Kanalisto Tizen TV app. Phone-first onboarding: TV shows a pairing code,
   phone adds the playlist, credentials arrive encrypted to this TV only.
   No typing/import on the TV. No channels included, no video proxying. */

var state = {
  channels: (window.KANALISTO_SAMPLE || []).slice(),
  group: 'All',
  query: '',
  results: [],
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
  shareTrending: localStorage.getItem('kanalisto.shareTrending') === '1',
  current: null,
  polling: false,
  searchEditing: false
};
/* Explicit spatial navigation: header -> toolbar -> hero -> rails.
   Search is a button; keyboard opens only when user selects it.
   Initial main focus is hero Play, never search. */
var nav=new KanalistoFocus.FocusManager({roots:function(){
  if(state.view==='main') return [document.querySelector('header'),$('mainView')];
  if(state.view==='player') return [$('playerView')];
  if(state.view==='panel') return [$('panelView')];
  return [$('pairView')];}});
function refreshNav(preferred){ if(state.searchEditing) return;
  nav.refresh(preferred||nav.currentId()); }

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
  $('searchLabel').textContent=state.query.trim()||'Search…';
  $('stats').textContent=state.channels.length+' channels';
  if(!q && state.group==='All') renderHome();
  else { $('home').classList.add('hidden'); $('results').classList.remove('hidden'); renderResults(); }
  refreshNav();
}

function groups(){
  var set={All:state.channels.length};
  state.channels.forEach(function(c){ set[c.group]=(set[c.group]||0)+1; });
  return Object.keys(set).sort(function(a,b){ return a==='All'?-1:b==='All'?1:a.localeCompare(b); })
    .map(function(g){ return {name:g,count:set[g]}; });
}
function renderGroups(){
  $('groups').innerHTML=groups().map(function(g){
    return '<button class="chip focusable'+(state.group===g.name?' active':'')+'" data-group="'+esc(g.name)+'" data-nav-row="toolbar" data-nav-order="10" data-focus-id="chip-'+esc(g.name)+'">'+esc(g.name)+' ('+g.count+')</button>';
  }).join('');
  Array.prototype.forEach.call(document.querySelectorAll('.chip'),function(el){
    el.addEventListener('click',function(){ state.group=el.getAttribute('data-group'); renderGroups(); search(); refreshNav('chip-'+state.group); });
  });
}
function posterOpts(extra){ var o={providerBase:state.providerBase,username:state.username,
  password:state.password,localLogos:state.localLogos}; for(var k in extra) o[k]=extra[k]; return o; }
function findChannel(name,grp){ var found=null;
  state.channels.forEach(function(c){ if(fold(c.name)===fold(name)&&(!grp||fold(c.group)===fold(grp))) found=c; });
  if(!found) state.channels.forEach(function(c){ if(fold(c.name)===fold(name)) found=c; });
  return found; }
function railHtml(title,items,row){
  if(!items.length) return '';
  return '<section class="rail"><h2 class="railTitle">'+esc(title)+'</h2><div class="railRow">'+
    items.map(function(it,i){ return KanalistoPoster.cardHtml(it.channel,
      posterOpts({meta:it.meta,badge:it.badge,navRow:'rail-'+row,navOrder:30+row,
        focusId:'rail-'+row+'-'+i})); }).join('')+'</div></section>'; }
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
      '<div class="heroBtns"><button id="heroPlay" class="focusable heroPlay" data-nav-row="hero" data-nav-order="20" data-focus-id="heroPlay">\u25b6 Play</button>'+
      '<button id="heroFav" class="focusable heroFav" data-nav-row="hero" data-nav-order="20" data-focus-id="heroFav">'+(isFav?'\u2605 My List':'\u2606 My List')+'</button></div></div>';
    $('heroPlay').addEventListener('click',function(){ play(hero); });
    $('heroFav').addEventListener('click',function(){ toggleFavourite(hero); renderHome(); refreshNav('heroFav'); }); }
  var railDefs=[['Trending now',trendItems],
    ['Continue watching',state.recent.map(function(r){
      var c=findChannel(r.name,r.group); return c?{channel:c,meta:c.group}:null; })
      .filter(Boolean).slice(0,20)],
    ['My List',state.channels.filter(function(c){
      return (state.favourites.indexOf(channelKey(c))>=0||state.favourites.indexOf(fold(c.name))>=0); })
      .map(function(c){ return {channel:c,meta:c.group}; }).slice(0,20)]];
  var byGroup={}; state.channels.forEach(function(c){ (byGroup[c.group]=byGroup[c.group]||[]).push(c); });
  Object.keys(byGroup).sort(function(a,b){ return byGroup[b].length-byGroup[a].length; })
    .slice(0,6).forEach(function(g){
      railDefs.push([g,byGroup[g].slice(0,20).map(function(c){
        return {channel:c,meta:c.group}; })]); });
  var row=0, rails='';
  railDefs.forEach(function(def){ if(def[1].length) rails+=railHtml(def[0],def[1],row++); });
  $('rails').innerHTML=rails; bindPosters($('rails'));
}
function renderResults(){
  $('results').innerHTML=state.results.length ? state.results.map(function(c,i){
    return KanalistoPoster.cardHtml(c,posterOpts({meta:c.group,
      navRow:'results-'+Math.floor(i/5),navOrder:30+Math.floor(i/5),focusId:'result-'+i}));
  }).join('') : '<p style="font-size:30px;color:#9fb0c3">No channels match.</p>';
  bindPosters($('results'));
}

/* ---- D-pad focus navigation: explicit rows via KanalistoFocus ---- */

/* ---- views ---- */
function show(view,preferred){
  state.view=view;
  $('mainView').classList.toggle('hidden',view!=='main');
  $('pairView').classList.toggle('hidden',view!=='pair');
  $('playerView').classList.toggle('hidden',view!=='player');
  $('panelView').classList.toggle('hidden',view!=='panel');
  /* Predictable entry focus; main starts on hero Play, never search. */
  var entry=preferred||(view==='main'
    ?(document.querySelector('#heroPlay')?'heroPlay':'searchBtn')
    :view==='pair'?'btnNewCode':view==='player'?'btnClosePlayer':'btnClosePanel');
  refreshNav(entry);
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
  /* Live Xtream: HLS (.m3u8) first, then .ts, then no extension, each
     as a <source> with proper MIME type. Production should use Samsung
     AVPlay (webapis.avplay) for full codec support. See README. */
  startPlayback(buildStreamUrl(channel));
  reportState('playing');
  state.recent=[{name:channel.name,group:channel.group||'',at:Date.now()}].concat(
    state.recent.filter(function(r){ return fold(r.name)!==fold(channel.name); })).slice(0,20);
  localStorage.setItem('kanalisto.recent',JSON.stringify(state.recent));
  if(state.shareTrending && state.deviceId && v.src.indexOf('example.com')===-1){
    api('/devices/'+state.deviceId+'/trending/play',{method:'POST',
      body:JSON.stringify({title:channel.name,group:channel.group||'Other'})}).catch(function(){}); }
}
var playAttempt=0;
function startPlayback(url){
  var v=$('video'), list=KanalistoStreamUrl.candidates(url), token=++playAttempt, idx=0;
  function attempt(){
    if(token!==playAttempt) return;
    if(idx>=list.length){
      var code=v.error&&v.error.code?' (media error '+v.error.code+')':'';
      $('playerError').textContent='Playback failed'+code+'. Tried '+
        list.map(function(x){return x.label;}).join(', ')+
        '. Sample channels are fake; check real channels in another player.';
      reportState('stopped'); return; }
    var cand=list[idx++],settled=false;
  function fail(){if(!settled){settled=true;attempt();}}v._playFail=fail;
    $('playerError').textContent='Trying '+cand.label+'…';
    v.pause(); v.removeAttribute('src'); v.innerHTML='';
    var src=document.createElement('source'); src.src=cand.url;
    if(cand.type) src.type=cand.type;
    v.appendChild(src); v.load();
    var pr=v.play(); if(pr&&pr.catch) pr.catch(fail); }
  v.onerror=function(){ if(v._playFail) v._playFail(); };
  attempt(); }
function stopPlayer(){ playAttempt++; var v=$('video'); v.pause(); v.removeAttribute('src'); v.innerHTML=''; v.load(); reportState('stopped'); search(); show('main',document.querySelector('#heroPlay')?'heroPlay':'result-0'); }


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
    '<button class="btn focusable" id="demoBtn" data-nav-row="panel" data-nav-order="10" data-focus-id="demoBtn">Browse demo channels</button>' +
    '<button class="btn focusable" id="trendingToggle" data-nav-row="panel" data-nav-order="10" data-focus-id="trendingToggle">Share trending: ' + (state.shareTrending?'on':'off') + '</button>' +
    '<p>Trending shares only anonymous counts (title + group). No account, credentials, provider or stream address is ever sent.</p>' +
    '<button class="btn focusable" id="resetPair" data-nav-row="panel" data-nav-order="10" data-focus-id="resetPair">Unpair / reset this TV</button>' +
    '<p style="margin-top:24px">Advanced (development only): backend API override. Leave empty — the built-in server is used automatically.</p>' +
    '<input class="field focusable" id="apiBase" data-nav-row="panel-advanced" data-nav-order="15" data-focus-id="apiBase" type="text" value="' + esc(state.apiBase) + '" placeholder="Built-in server">' +
    '<button class="btn focusable" id="saveApi" data-nav-row="panel-advanced" data-nav-order="15" data-focus-id="saveApi">Save override</button>' +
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
  refreshNav('demoBtn');
}

/* ---- remote keys: Tizen key codes ---- */
var KEY={LEFT:37,UP:38,RIGHT:39,DOWN:40,ENTER:13,RETURN:10009,BACK:461,ESC:27,PLAY:415,PAUSE:19,PLAYPAUSE:10252};
/* Search editor: keyboard opens only on explicit selection. */
function openSearch(){ state.searchEditing=true;
  $('searchBtn').classList.add('hidden'); $('searchInput').classList.remove('hidden');
  $('searchInput').focus(); }
function closeSearch(focusId){ state.searchEditing=false;
  $('searchInput').blur(); $('searchInput').classList.add('hidden');
  $('searchBtn').classList.remove('hidden');
  $('searchLabel').textContent=state.query.trim()||'Search…';
  refreshNav(focusId||'searchBtn'); }
$('searchBtn').addEventListener('click',openSearch);

document.addEventListener('keydown',function(e){
  var back=e.keyCode===KEY.RETURN||e.keyCode===KEY.BACK||e.keyCode===KEY.ESC;
  if(state.searchEditing){
    if(back){ closeSearch('searchBtn'); e.preventDefault(); }
    else if(e.keyCode===KEY.ENTER){
      var first=document.querySelector('.poster');
      closeSearch(first?first.getAttribute('data-focus-id'):'searchBtn');
      e.preventDefault(); }
    else if(e.keyCode===KEY.DOWN){ closeSearch('chip-'+state.group); e.preventDefault(); }
    else if(e.keyCode===KEY.UP){ closeSearch('searchBtn'); e.preventDefault(); }
    return; /* left/right move the text cursor */
  }
  if(back){
    if(state.view==='player'){ stopPlayer(); e.preventDefault(); }
    else if(state.view==='panel'){ show(localStorage.getItem('kanalisto.ready')==='1' ? 'main' : 'pair'); e.preventDefault(); }
    else if(state.view==='main'&&(state.query||state.group!=='All')){
      state.query=''; $('searchInput').value=''; state.group='All';
      renderGroups(); search(); refreshNav('searchBtn'); e.preventDefault(); }
    else if(window.tizen&&tizen.application){ try{tizen.application.getCurrentApplication().exit();}catch(err){} }
    return;
  }
  if(e.keyCode===KEY.LEFT){ nav.move('left'); e.preventDefault(); }
  else if(e.keyCode===KEY.RIGHT){ nav.move('right'); e.preventDefault(); }
  else if(e.keyCode===KEY.UP){ nav.move('up'); e.preventDefault(); }
  else if(e.keyCode===KEY.DOWN){ nav.move('down'); e.preventDefault(); }
  else if(e.keyCode===KEY.ENTER){
    var el=nav.currentElement();
    if(el){ el.click(); e.preventDefault(); }
  }
  else if(e.keyCode===KEY.PLAY||e.keyCode===KEY.PAUSE||e.keyCode===KEY.PLAYPAUSE){
    var v=$('video'); if(state.view==='player'){ v.paused?v.play():v.pause(); e.preventDefault(); }
  }
});
document.addEventListener('mouseover',function(e){
  if(e.target.classList&&e.target.classList.contains('focusable')&&
     e.target.getAttribute('data-nav-row')) nav.focusElement(e.target); });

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
  show('main','heroPlay'); pollCommands(); pollOnboarding();
} else {
  show('pair','btnNewCode');
  if(state.deviceId && state.deviceToken){ pollCommands(); pollOnboarding(); }
  else createPairing();
}
