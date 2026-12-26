'use strict';
/* 0.6.37: channel list overlay while a live stream loads/plays —
   stable catalogue order in the overlay (recent-first only on the
   Home/Live main pages), zap from the list, Back closes the list
   only, debug/Timing hidden unless diagnostics/failure. */
const test=require('node:test'),assert=require('node:assert/strict'),
 fs=require('node:fs'),path=require('node:path');
const root=path.join(__dirname,'../../..');
const read=p=>fs.readFileSync(path.join(root,p),'utf8');
const CL=require(path.join(root,'apps/webos/js/channel-list.js'));
const app=read('apps/webos/js/app.js'),html=read('apps/webos/index.html'),
 css=read('apps/webos/css/style.css');
const fold=s=>String(s||'').toLowerCase();

test('window centred on focus, clamped at both ends',()=>{
 assert.deepEqual(CL.windowFor(365,0),{start:0,end:15,total:365});
 assert.deepEqual(CL.windowFor(365,100),{start:93,end:108,total:365});
 assert.deepEqual(CL.windowFor(365,364),{start:350,end:365,total:365});
 assert.deepEqual(CL.windowFor(5,4),{start:0,end:5,total:5});
 assert.deepEqual(CL.windowFor(0,0),{start:0,end:0,total:0});});

test('move clamps, never wraps past the ends',()=>{
 assert.equal(CL.moveIndex(0,-1,365),0);
 assert.equal(CL.moveIndex(364,1,365),364);
 assert.equal(CL.moveIndex(10,10,365),20);
 assert.equal(CL.moveIndex(10,-10,365),0);
 assert.equal(CL.moveIndex(0,1,0),-1);});

test('current lookup identity, displayKey, then name',()=>{
 const a={name:'RTP 1',displayKey:'rtp1|live'},
  b={name:'DAZN 1',displayKey:'dazn1|live'};
 assert.equal(CL.indexOfCurrent([a,b],b,fold),1);
 assert.equal(CL.indexOfCurrent([a,b],
  {name:'RTP 1 HD',displayKey:'rtp1|live'},fold),0);
 assert.equal(CL.indexOfCurrent([a,b],{name:'dazn 1'},fold),1);
 assert.equal(CL.indexOfCurrent([a,b],{name:'SIC'},fold),-1);});

test('panel + Channels button in player, script loaded',()=>{
 assert.match(html,/id="channelList" class="channelList hidden"/);
 assert.match(html,/id="channelListRows"/);
 assert.match(html,/id="playerChannels"/);
 assert.match(html,/js\/channel-list\.js/);
 assert.match(css,/\.channelList\{position:absolute;right:0;top:0;bottom:0;width:420px/);
 assert.match(css,/\.channelRow\.current/);});

test('list auto-opens on live play, zap keeps it, dismissed stays shut',()=>{
 assert.match(app,/channelKind\(c\)==='live'&&!opts\.suppressList/);
 assert.match(app,/openChannelList\(!opts\.keepList\)/);
 assert.match(app,/\{keepList:channelListOpen,suppressList:!channelListOpen\}/);
 assert.match(app,/play\(c,false,null,\{keepList:true\}\)/);
 // VOD never gets the channel list.
 assert.match(app,/else\{closeChannelList\(\);/);});

test('Back closes list before minimizing player; D-pad/OK zap from list',()=>{
 const back=app.slice(app.indexOf('function handleBack()'));
 assert.ok(back.indexOf('if(channelListOpen)')<
  back.indexOf('if(playerFullscreen()){minimizePlayer()'));
 assert.match(app,/e\.keyCode===38\)\{moveChannelList\(-1\)/);
 assert.match(app,/e\.keyCode===40\)\{moveChannelList\(1\)/);
 assert.match(app,/zapFromChannelList\(channelListFocus\)/);
 assert.match(app,/function zapFromChannelList\(i\)/);});

test('auto-hide only when untouched and actually playing',()=>{
 assert.match(app,/channelListAuto&&!channelListTouched&&\s*!v\.paused&&!v\.ended&&v\.readyState>=3/);
 assert.match(app,/channelListTouched=true;/);});

test('recent first only Home/Live main pages, search keeps relevance',()=>{
 assert.match(app,/function sortRecentFirst\(list\)/);
 assert.match(app,/if\(!q&&section==='live'\)\s*filtered=sortRecentFirst\(filtered\.slice\(\)\)/);
 // Overlay must NOT recent-sort: no sortRecentFirst in liveChannelList.
 const list=app.slice(app.indexOf('function liveChannelList()'),
  app.indexOf('function channelListCurrentIndex()'));
 assert.doesNotMatch(list,/sortRecentFirst/);
 assert.match(list,/catalogueIndex\.pool\('live',country\)/); // pool = catalogue order, no sort
 // Current missing from the list is appended, never moved to top.
 assert.match(list,/base=base\.concat\(\[current\]\)/);
 assert.doesNotMatch(list,/\[current\]\.concat\(base\)/);
 // Stable: non-recent channels keep provider order.
 assert.match(app,/\(a\.r-b\.r\)\|\|\(a\.i-b\.i\)/);});

test('stableOrder: catalogue order, unknown keep relative order last',()=>{
 const a={name:'A',displayKey:'a|live'},b={name:'B',displayKey:'b|live'},
  c={name:'C',displayKey:'c|live'},x={name:'X'},y={name:'Y'};
 // Recent-first input (c just watched) returns to catalogue order.
 assert.deepEqual(CL.stableOrder([c,a,b],[a,b,c]),[a,b,c]);
 // displayKey match for a re-merged object.
 const b2={name:'B HD',displayKey:'b|live'};
 assert.deepEqual(CL.stableOrder([c,b2,a],[a,b,c]),[a,b2,c]);
 assert.deepEqual(CL.stableOrder([x,c,y,a],[a,b,c]),[a,c,x,y]);
 assert.deepEqual(CL.stableOrder([a],[]),[a]);
 assert.deepEqual(CL.stableOrder([],[]),[]);});

test('overlay rows frozen while open: zap never re-sorts to top',()=>{
 const open=app.slice(app.indexOf('function openChannelList(auto)'),
  app.indexOf('function closeChannelList(focusId)'));
 assert.match(open,
  /if\(!\(channelListOpen&&channelListItems\.length\)\)\s*channelListItems=liveChannelList\(\);/);
 // Focus/NOW still follow the playing channel in the frozen list.
 assert.match(open,/channelListFocus=cur>=0\?cur:0;/);});

test('debug/Timing hidden unless diagnostics enabled in Settings',()=>{
 const diag=app.slice(app.indexOf('function diag(cand,extra)'),
  app.indexOf('function pollProxy(cand)'));
 assert.doesNotMatch(app,/forceShow/);
 assert.match(diag,/concat\(proxyAttemptLines\)\);\}/);
 // streamDiag shows only with diagnostics on, never empty, and
 // complete failure leaves only the small playNote error.
 assert.match(app,/toggle\('hidden',!el\.textContent\|\|!showDiagnostics\)/);
 assert.match(app,/All attempts failed\.[\s\S]*?player\.'\);/);
 assert.match(app,/playNote'\)\.textContent='Playback failed/);});

test('version 0.6.52',()=>{
 assert.equal(JSON.parse(read('apps/webos/appinfo.json')).version,'0.6.96');
 assert.match(html,/0\.6\.96/);
 assert.match(app,/APP_VERSION='0\.6\.96'/);});

test('Home rails only: Recent, Favourites, Continue, Trending',()=>{
 const order=[app.indexOf("['Recent',recentItems('live')]"),
  app.indexOf("['Favourites',favouriteItems()]"),
  app.indexOf("['Continue watching',recentItems('vod')]"),
  app.indexOf("['Popular in your list',trendItems.slice(0,14)]")];
 assert.ok(order.every(i=>i>=0));
 assert.deepEqual(order,order.slice().sort((a,b)=>a-b));
 // No country/search/chips chrome on Home; Search lands on Live.
 assert.match(app,/classList\.toggle\('homeOnly',home\)/);
 assert.match(css,/#view-browse\.homeOnly \.toolbar/);
 assert.match(css,/#view-browse\.homeOnly \.groupBar/);
 assert.match(app,/section=name==='search'\?'live':name/);
 // No grid/hero on Home; Live/Movies/Series keep the flat grid.
 const home=app.slice(app.indexOf("if(section==='home'){"),
  app.indexOf('/* Live/Movies/Series: flat combined grid'));
 assert.doesNotMatch(home,/flatGrid|heroPlay/);
 assert.match(app,/Live\/Movies\/Series: flat combined grid/);});

test('0.6.36 compact right list, smaller controls, Home hard-hide',()=>{
 assert.match(css,/\.playerBtn\{width:72px;height:72px/);
 assert.match(css,/\.playerBtnMain\{width:88px;height:88px/);
 assert.match(html,/id="view-browse" class="view homeOnly"/);
 assert.match(html,/id="browseToolbar" class="toolbar hidden"/);
 assert.match(html,/id="browseGroupBar" class="groupBar hidden"/);
 assert.match(app,/tb\.classList\.toggle\('hidden',home\)/);
 assert.match(app,/gb\.classList\.toggle\('hidden',home\)/);
 assert.match(css,/homeOnly \.countryRow\{display:none!important\}/);});

test('0.6.36 fast first load: flipped probe early, winner first',()=>{
 const probe=read('apps/webos-service/com.kanalisto.app.service/lib/stream-probe.js');
 const stage=probe.indexOf('[scheme, flipped].forEach');
 assert.ok(stage>=0&&stage<probe.indexOf("UA_ORDER.slice(1)"));
 assert.match(probe,/TIMEOUT_MS = 1800/);
 assert.match(probe,/CACHE_TTL_MS = 30 \*/);
 assert.match(app,/2592000000/);
 // Transformed winner before known-bad original.
 assert.ok(app.indexOf("direct(url,'direct native ('+label+')')")<
  app.indexOf("direct(rawUrl,'direct original native ('+label+')')"));
 assert.match(css,/\.streamDiag\.prominent/);
 const diag=app.slice(app.indexOf('function diag(cand'));
 assert.ok(diag.indexOf('timingLine(),')<diag.indexOf("'Channel: '"));});
