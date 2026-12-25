'use strict';
/* Kanalisto Tizen TV app. Bring-your-own-playlist; no channels included, no video proxying.
   Credentials are stripped to {username}/{password} placeholders on import and never stored. */

var state = {
  channels: (window.KANALISTO_SAMPLE || []).slice(),
  group: 'All',
  query: '',
  results: [],
  focusIndex: 0,          // index into focusables()
  view: 'main',           // main | player | panel
  source: 'Sample catalogue (fake channels)',
  apiBase: localStorage.getItem('kanalisto.apiBase') || '',
  // Credential-free pairing: credentials + provider base live ONLY on this TV.
  deviceId: localStorage.getItem('kanalisto.deviceId') || '',
  deviceToken: localStorage.getItem('kanalisto.deviceToken') || '',
  providerBase: localStorage.getItem('kanalisto.providerBase') || '',
  username: localStorage.getItem('kanalisto.username') || '',
  password: localStorage.getItem('kanalisto.password') || '',
  favourites: JSON.parse(localStorage.getItem('kanalisto.favourites') || '[]'),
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

/* ---- M3U parsing ---- */
function parseM3U(text){
  var out=[], cur=null, lines=String(text||'').split(/\r?\n/);
  for(var i=0;i<lines.length;i++){
    var line=lines[i].trim();
    if(line.indexOf('#EXTINF')===0){
      var g=/group-title="([^"]*)"/.exec(line), id=/tvg-id="([^"]*)"/.exec(line);
      cur={ name: line.indexOf(',')>=0 ? line.slice(line.indexOf(',')+1).trim() : 'Channel',
            group: g?g[1]:'Other', tvgId: id?id[1]:'' };
    } else if(line && line[0]!=='#' && cur){
      cur.url=templatize(line); out.push(cur); cur=null;
    }
  }
  return out;
}
function dedupe(channels){
  var seen={}, out=[];
  channels.forEach(function(c){
    var k=(c.tvgId||fold(c.name)+'|'+fold(c.group));
    if(!seen[k]){ seen[k]=1; out.push(c); }
  });
  return out;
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
  $('searchMs').textContent=state.results.length+' hits · '+ms.toFixed(1)+' ms';
  $('stats').innerHTML=esc(state.source)+'<br>'+state.channels.length+' channels cached';
  renderResults();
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
function renderResults(){
  $('results').innerHTML=state.results.length ? state.results.map(function(c,i){
    return '<article class="card focusable" data-i="'+i+'" tabindex="0"><div class="name">'+esc(c.name)+'</div>'+
           '<div class="group">'+esc(c.group)+'</div><div class="play">▶ OK to play</div></article>';
  }).join('') : '<p style="font-size:30px;color:#9fb0c3">No channels match. Try another search or group.</p>';
  Array.prototype.forEach.call(document.querySelectorAll('.card'),function(el){
    el.addEventListener('click',function(){ play(state.results[Number(el.getAttribute('data-i'))]); });
  });
  applyFocus();
}

/* ---- D-pad focus navigation ---- */
function focusables(){
  var root = state.view==='main' ? document : (state.view==='player' ? $('playerView') : $('panelView'));
  return Array.prototype.slice.call(root.querySelectorAll('.focusable')).filter(function(el){ return el.offsetParent!==null; });
}
function applyFocus(){
  var els=focusables();
  els.forEach(function(el,i){ el.classList.toggle('focused', i===state.focusIndex); });
  if(els[state.focusIndex]) els[state.focusIndex].scrollIntoView({block:'nearest'});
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
  var p=v.play(); if(p&&p.catch) p.catch(function(){ $('playerError').textContent='Stream did not start. Sample channels are fake; import your own playlist to play real streams.'; });
  v.onerror=function(){ $('playerError').textContent='Playback error. Sample channels are fake (example.com); import your own playlist to play.'; };
}
function stopPlayer(){ var v=$('video'); v.pause(); v.removeAttribute('src'); v.load(); reportState('stopped'); show('main'); }


/* ---- credential-free pairing + phone remote ----
   Backend sees only channel metadata/path templates. Credentials and the
   provider hostname are stored only in this TV's localStorage and injected
   locally at play time. NOTE: localStorage is plaintext on the TV;
   production should use platform secure storage where available. */
function api(path, opts){
  opts = opts || {};
  opts.headers = { 'Content-Type': 'application/json' };
  if(state.deviceToken) opts.headers.Authorization = 'Bearer ' + state.deviceToken;
  return fetch(state.apiBase.replace(/\/$/, '') + path, opts)
    .then(function(r){ return r.json().then(function(j){ if(!r.ok) throw new Error(j.error || ('HTTP ' + r.status)); return j; }); });
}
function reportState(status){
  if(!state.deviceId || !state.apiBase) return;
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
    var key = cmd.channel.id || fold(cmd.channel.name);
    var at = state.favourites.indexOf(key);
    if(at >= 0) state.favourites.splice(at, 1); else state.favourites.push(key);
    localStorage.setItem('kanalisto.favourites', JSON.stringify(state.favourites));
    reportState(state.view === 'player' ? 'playing' : 'idle');
  }
}
function pollCommands(){
  if(state.polling || !state.deviceId || !state.apiBase) return;
  state.polling = true;
  api('/devices/' + state.deviceId + '/commands?wait=10000').then(function(data){
    (data.commands || []).forEach(function(cmd){
      executeCommand(cmd);
      api('/devices/' + state.deviceId + '/commands/' + cmd.id + '/ack', { method: 'POST', body: '{}' }).catch(function(){});
    });
  }).catch(function(){}).then(function(){
    state.polling = false;
    setTimeout(pollCommands, 2000); // simple polling; production: WebSocket/SSE
  });
}
function pairPanel(){
  if(!state.apiBase){
    panel('Pair phone', '<p>Set the Kanalisto backend URL in Settings first.</p>'); setFocus(0); return;
  }
  panel('Pair phone', '<p>Getting pairing code…</p>');
  api('/pairing', { method: 'POST', body: JSON.stringify({ deviceName: 'Samsung TV', platform: 'tizen' }) })
  .then(function(data){
    state.deviceId = data.deviceId; state.deviceToken = data.deviceToken;
    localStorage.setItem('kanalisto.deviceId', data.deviceId);
    localStorage.setItem('kanalisto.deviceToken', data.deviceToken);
    panel('Pair phone',
      '<p>On your phone, sign in to Kanalisto → Remote and enter:</p>' +
      '<div class="pairCode">' + esc(data.pairingCode) + '</div>' +
      '<p>Code expires in 5 minutes, works once. No password typing on this TV — it uses its own device token. Your playlist password never leaves this TV.</p>');
    pollCommands(); reportState('idle'); setFocus(0);
  }).catch(function(e){
    panel('Pair phone', '<p>Pairing failed: ' + esc(e.message) + '</p>'); setFocus(0);
  });
}

function panel(title, html){
  $('panelTitle').textContent=title; $('panelBody').innerHTML=html; show('panel');
}
function importPanel(){
  panel('Import your playlist',
    '<p>Paste your M3U URL. Kanalisto fetches it once, caches the channel catalogue, and strips your username/password to placeholders — credentials are never stored.</p>'+
    '<input class="field focusable" id="importUrl" type="text" placeholder="https://provider.example/get.php?username=…&password=…&type=m3u_plus">'+
    '<button class="btn focusable" id="doImport">Fetch &amp; cache catalogue</button><p id="importMsg"></p>');
  $('doImport').addEventListener('click',function(){
    var url=$('importUrl').value.trim(); if(!url) return;
    $('importMsg').textContent='Fetching…';
    fetch(url).then(function(r){ return r.text(); }).then(function(text){
      var parsed=dedupe(parseM3U(text));
      if(!parsed.length) throw new Error('No channels found in that playlist.');
      state.channels=parsed; state.group='All'; state.query=''; $('searchInput').value='';
      state.source='Your imported catalogue';
      renderGroups(); search(); show('main');
    }).catch(function(e){ $('importMsg').textContent='Import failed: '+e.message+' (CORS/provider may block direct fetch; the Kanalisto cloud service ingests server-side.)'; });
  });
  setFocus(0);
}
function playlistPanel(){
  var list=state.results.slice(0,50);
  var m3u='#EXTM3U\n'+list.map(function(c){
    return '#EXTINF:-1 tvg-id="'+esc(c.tvgId||'')+'" group-title="'+esc(c.group)+'",'+c.name+'\n'+c.url;
  }).join('\n');
  panel('Filtered playlist ('+list.length+' of '+state.channels.length+' channels)',
    '<p>This tiny playlist is what your TV downloads instead of the full list. Credentials stay as {username}/{password} placeholders here and are injected only for you at play/generation time.</p>'+
    '<textarea class="field focusable" readonly>'+esc(m3u)+'</textarea>');
  setFocus(0);
}
function settingsPanel(){
  panel('Settings',
    '<p>Kanalisto cloud API base URL (shared catalogue search / dynamic playlist endpoints):</p>'+
    '<input class="field focusable" id="apiBase" type="text" value="'+esc(state.apiBase)+'" placeholder="https://your-backend.example">'+
    '<p>Provider base URL + login — stored only on this TV, never sent to Kanalisto:</p>'+
    '<input class="field focusable" id="providerBase" type="text" value="'+esc(state.providerBase)+'" placeholder="https://provider.example:8080">'+
    '<input class="field focusable" id="tvUser" type="text" value="'+esc(state.username)+'" placeholder="Playlist username">'+
    '<input class="field focusable" id="tvPass" type="password" value="'+esc(state.password)+'" placeholder="Playlist password">'+
    '<button class="btn focusable" id="saveApi">Save</button>'+
    '<p style="margin-top:18px">Positioning: bring-your-own-playlist accelerator. No channels included, no shared accounts, no video proxying.</p>');
  $('saveApi').addEventListener('click',function(){
    state.apiBase=$('apiBase').value.trim(); localStorage.setItem('kanalisto.apiBase',state.apiBase);
    state.providerBase=$('providerBase').value.trim(); localStorage.setItem('kanalisto.providerBase',state.providerBase);
    state.username=$('tvUser').value.trim(); localStorage.setItem('kanalisto.username',state.username);
    state.password=$('tvPass').value; localStorage.setItem('kanalisto.password',state.password);
    pollCommands(); show('main');
  });
  setFocus(0);
}

/* ---- remote keys: Tizen key codes ---- */
var KEY={LEFT:37,UP:38,RIGHT:39,DOWN:40,ENTER:13,RETURN:10009,BACK:461,ESC:27,PLAY:415,PAUSE:19,PLAYPAUSE:10252};
document.addEventListener('keydown',function(e){
  var typing=document.activeElement===$('searchInput')||document.activeElement.classList.contains('field');
  if(e.keyCode===KEY.RETURN||e.keyCode===KEY.BACK||e.keyCode===KEY.ESC){
    if(state.view==='player'){ stopPlayer(); e.preventDefault(); }
    else if(state.view==='panel'){ show('main'); e.preventDefault(); }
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
$('btnImport').addEventListener('click',importPanel);
$('btnPlaylist').addEventListener('click',playlistPanel);
$('btnSettings').addEventListener('click',settingsPanel);
$('btnPair').addEventListener('click',pairPanel);
$('btnClosePlayer').addEventListener('click',stopPlayer);
$('btnClosePanel').addEventListener('click',function(){ show('main'); });

renderGroups(); search(); setFocus(0); pollCommands();
