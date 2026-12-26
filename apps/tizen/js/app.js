(function(){
'use strict';
var $=function(id){return document.getElementById(id);};
/* Never seed demo on a configured TV (0.6.26): real catalogue is in
   the TV service (too large for localStorage), so seeding sample
   rows made Home show 150 demo channels mixed with real trending
   while the real catalogue restored. Demo only when truly new. */
var startCacheSnapshot=window.KanalistoStartCache?
 KanalistoStartCache.load(localStorage):null;
var instantStart=false;
var kanalistoConfigured=!!(localStorage.getItem('kanalisto.deviceId')||
 localStorage.getItem('kanalisto.ready')==='1'||
 Number(localStorage.getItem('kanalisto.catalogueCount')||0)>250||
 localStorage.getItem('kanalisto.username')||
 localStorage.getItem('kanalisto.vault.v1'));
var pendingInitialRows=kanalistoConfigured?[]:
 (window.KANALISTO_SAMPLE||[]).slice();
/* Combined catalogue + indexes, built incrementally (0.6.24):
   merging pages behind Home never re-dedupes/rescans earlier pages. */
var catalogueIndex=window.KanalistoCatalogueIndex.create({});
var catalogue=catalogueIndex.list();
var prefsVersion=0;
var group='All', country='All', filtered=[], source=kanalistoConfigured?'Your catalogue':'Sample catalogue', section='home';
/* Flat-grid paging: render one page, expand on D-pad edge / Load
   more / scroll so "All" really reaches every filtered channel. */
var gridLimit=window.KanalistoGridPaging?KanalistoGridPaging.PAGE:60,
 gridKey='', gridStart=0;
/* Perf caches (0.6.5): 38k catalogue must not be rescanned/re-sorted on
   every left-nav pick. Invalidated on catalogue/prefs change only. */
var cache={kindCounts:null,countryList:null,groups:{},filtered:{},
 byKey:null,sectionToken:0};
function invalidateCaches(){cache={kindCounts:null,countryList:null,
 groups:{},filtered:{},byKey:null,sectionToken:cache.sectionToken};
 if(catalogueIndex)catalogueIndex.invalidateFiltered();}
/* Phone customization (encrypted preferences relay): visible
   countries/groups, order, hide-other, default country, favourites. */
var prefs={visibleCountries:null,countryOrder:[],hiddenGroups:[],groupOrder:[],
 hideOtherCountries:false,defaultCountry:null,favourites:[]};
var savedPrefs=null;
try{savedPrefs=JSON.parse(localStorage.getItem('kanalisto.prefs')||'null');
 if(savedPrefs)prefs=savedPrefs;}catch(e){}
var prefsUpdatedAt=localStorage.getItem('kanalisto.prefsUpdatedAt')||'';
/* Instant start (0.6.31): snapshot prefs win when newer, so the
   saved Portugal config applies on the first paint, not after poll. */
if(startCacheSnapshot&&startCacheSnapshot.prefs&&
 (!savedPrefs||(startCacheSnapshot.prefsUpdatedAt||'')>=prefsUpdatedAt)){
 prefs=startCacheSnapshot.prefs;
 prefsUpdatedAt=startCacheSnapshot.prefsUpdatedAt||prefsUpdatedAt;}
/* Country-only prefs redundancy: codes are not catalogue
   metadata/secrets, so this tiny subset survives even if the
   encrypted vault is temporarily locked on an upgrade launch, and
   the same country/topic/order subset syncs via the backend
   (pollSyncPreferences). Full prefs (favourites/groups) stay
   encrypted in the vault / device-local only. */
function saveCountryPrefs(){try{localStorage.setItem(
 'kanalisto.countryPrefs',JSON.stringify({
  defaultCountry:prefs.defaultCountry||null,
  visibleCountries:prefs.visibleCountries||null,
  countryOrder:prefs.countryOrder||[],
  hideOtherCountries:!!prefs.hideOtherCountries,
  updatedAt:prefsUpdatedAt||''}));}catch(e){}}
try{var countryPrefs=JSON.parse(
 localStorage.getItem('kanalisto.countryPrefs')||'null');
 if(countryPrefs&&(countryPrefs.defaultCountry||
   (countryPrefs.visibleCountries&&countryPrefs.visibleCountries.length))&&
  ((countryPrefs.updatedAt||'')>=prefsUpdatedAt||!prefs.defaultCountry)){
  prefs.defaultCountry=countryPrefs.defaultCountry||prefs.defaultCountry;
  prefs.visibleCountries=countryPrefs.visibleCountries;
  prefs.countryOrder=countryPrefs.countryOrder||prefs.countryOrder;
  prefs.hideOtherCountries=!!countryPrefs.hideOtherCountries;
  if(countryPrefs.updatedAt)prefsUpdatedAt=countryPrefs.updatedAt;}}catch(e){}
try{var saved=JSON.parse(localStorage.getItem('kanalisto.catalogue')||'null');
 if(saved&&saved.length){pendingInitialRows=saved;source='Your catalogue';}}catch(e){}
/* Relevant-country live first page from the snapshot renders
   immediately; the full catalogue refreshes behind Home. */
if(kanalistoConfigured&&startCacheSnapshot&&startCacheSnapshot.rows.length){
 pendingInitialRows=startCacheSnapshot.rows.concat(
  startCacheSnapshot.homeRows||[]);instantStart=true;
 source='Your catalogue';}
$('apiBase').value=localStorage.getItem('kanalisto.apiBase')||'';
var DEFAULT_API=(window.KANALISTO_CONFIG&&window.KANALISTO_CONFIG.apiBaseDefault)||'https://kanalisto.onrender.com';
var providerBase='',tvUsername='',tvPassword='',sourceConfigs=[],sourceRows=[],
 onboardingBusy=false, pairingExpiresAt=0, hasPairCode=false, recovering=false, creatingPairing=false;
/* Credential-free pairing: credentials + provider base live ONLY on this TV. */
var deviceId=localStorage.getItem('kanalisto.deviceId')||'',
 deviceToken='',
 current=null, polling=false,
 favourites=JSON.parse(localStorage.getItem('kanalisto.favourites')||'[]'),
 recent=JSON.parse(localStorage.getItem('kanalisto.recent')||'[]'),
 localLogos=JSON.parse(localStorage.getItem('kanalisto.localLogos')||'{}'),
 trending=[], shareTrending=localStorage.getItem('kanalisto.shareTrending')==='1',
 showDiagnostics=localStorage.getItem('kanalisto.showDiagnostics')==='1',
 searchEditing=false, qualityChannel=null,
 qualityChoices=JSON.parse(localStorage.getItem('kanalisto.qualityChoices')||'{}');
if(startCacheSnapshot&&startCacheSnapshot.logos)
 Object.keys(startCacheSnapshot.logos).forEach(function(k){
  if(!localLogos[k])localLogos[k]=startCacheSnapshot.logos[k];});
/* Explicit spatial navigation: header -> toolbar -> hero -> rails.
   Search is a button; the text input (and TV keyboard) opens only when
   the user selects it. Initial browse focus is hero Play, never search. */
var playerMini=false;
var nav=new KanalistoFocus.FocusManager({onFocus:function(el){
 /* Subtitles immediate (0.6.51): dwelling on a movie/episode card
    prefetches tracks + preferred cues before Play, while no stream
    is using the provider connection. */
 if(typeof scheduleSubtitlePrefetchForElement==='function')
  scheduleSubtitlePrefetchForElement(el);},roots:function(){
 if(!$('bootSplash').classList.contains('hidden'))return [$('bootSplash')];
 if(!$('factoryResetConfirm').classList.contains('hidden'))
  return [$('factoryResetConfirm')];
 if(!$('exitConfirm').classList.contains('hidden'))
  return [$('exitConfirm')];
 if(!$('qualityPicker').classList.contains('hidden'))
  return [$('qualityPicker')];
 /* Mini player (0.6.92): stream keeps playing in the corner while
    the user browses/syncs — browse roots stay live, mini controls
    join as the bottom row. Fullscreen traps focus in the player. */
 if(playerOpen()&&!playerMini)return [$('player')];
 return [$('sideNav'),document.querySelector('.view.active'),
  playerMini?$('player'):null];}});
function refreshNav(preferred){if(searchEditing)return;nav.refresh(preferred||nav.currentId());}


function fold(s){return (s||'').toLowerCase().normalize? (s||'').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,''):(s||'').toLowerCase();}
function recentKey(c){return c.displayKey||fold(c.displayName||c.name)+'|'+channelKind(c);}
/* Episodes used to be recorded under their synthetic "Title S1E2"
   name, which is not a catalogue row: strip the suffix so the
   parent series is what lands in Recent / Continue watching. */
function recentLookupName(name){
 return String(name||'').replace(/\s+S\d+E\d+$/i,'');}
/* CC badge (0.6.40): shown only when subtitles are KNOWN — on the
   catalogue row/variant, or learned from movie info / episode list
   / playback tracks and cached on this TV. Unknown = no badge;
   opening the title checks (get_vod_info / episode info / tracks). */
var subtitleKnown={};
try{subtitleKnown=JSON.parse(
 localStorage.getItem('kanalisto.subtitleKnown')||'{}');}catch(e){}
function hasKnownSubtitles(c){
 if(!c||channelKind(c)==='live')return false;
 if(c.subtitles&&c.subtitles.length)return true;
 if(c.variants&&c.variants.some(function(v){
  return v.subtitles&&v.subtitles.length;}))return true;
 /* Provider title says so: "MULTI SUB" / "Legendado" releases
    carry embedded tracks webOS will not expose; the TV service
    demuxes them on open (0.6.42). */
 if(/multi[\s._-]*sub|legendado|subtitul/i.test(
  (c.name||'')+' '+(c.group||'')))return true;
 return !!subtitleKnown[recentKey(c)];}
function markSubtitlesKnown(c){
 var target=(c&&c._episode&&seriesContext&&seriesContext.series)
  ?seriesContext.series:c;
 if(!target||channelKind(target)==='live')return;
 var key=recentKey(target);
 if(subtitleKnown[key])return;
 subtitleKnown[key]=Date.now();
 var keys=Object.keys(subtitleKnown);
 if(keys.length>500){
  keys.sort(function(a,b){return subtitleKnown[a]-subtitleKnown[b];});
  keys.slice(0,keys.length-500).forEach(function(k){
   delete subtitleKnown[k];});}
 try{localStorage.setItem('kanalisto.subtitleKnown',
  JSON.stringify(subtitleKnown));}catch(e){}}
/* Resume positions (0.6.47): Continue Watching must survive app
   restart — position/duration per title on this TV only, capped. */
var resumeStore={};
try{resumeStore=JSON.parse(
 localStorage.getItem('kanalisto.resume')||'{}');}catch(e){}
function resumeKeyFor(c){
 var t=(c&&c._episode&&seriesContext&&seriesContext.series)
  ?seriesContext.series:c;
 return t?recentKey(t):'';}
function saveResumePosition(force){
 if(!current||!playerOpen()||channelKind(current)==='live')return;
 var dur=engineDuration(),pos=engineTime();
 if(!isFinite(dur)||dur<60)return;
 var now=Date.now();
 if(!force&&now-(window._resumeSavedAt||0)<5000)return;
 window._resumeSavedAt=now;
 var key=resumeKeyFor(current);if(!key)return;
 if(pos>30&&dur-pos>60)
  resumeStore[key]={pos:Math.floor(pos),
   dur:Math.floor(dur),at:now,
   ep:current._episode?current.name:''};
 else delete resumeStore[key];
 var keys=Object.keys(resumeStore);
 if(keys.length>100){keys.sort(function(a,b){
   return resumeStore[a].at-resumeStore[b].at;});
  keys.slice(0,keys.length-100).forEach(function(k){
   delete resumeStore[k];});}
 try{localStorage.setItem('kanalisto.resume',
  JSON.stringify(resumeStore));}catch(e){}}
function resumeMeta(c){
 var r=resumeStore[recentKey(c)];
 if(!r||!r.dur)return '';
 var left=Math.max(1,Math.round((r.dur-r.pos)/60));
 return left+' min left';}
var recentMigratedVersion=-1;
function migrateRecent(){
 /* Cached per catalogue version: renderHome used to re-migrate (and
    re-scan the catalogue via findChannel) on every render. */
 if(recentMigratedVersion===catalogueIndex.version())return recent;
 recentMigratedVersion=catalogueIndex.version();
 /* Existing duplicates (RTP 1 HD + RTP 1 SD) collapse to one combined
    entry; stored rows gain the combined displayKey. */
 var seen={},out=[];
 (recent||[]).forEach(function(r){
  var c=findChannel(recentLookupName(r.name),r.group,r.key)||
   findChannel(r.name,r.group,r.key);
  var key=c?recentKey(c):(r.key||fold(r.name));
  if(seen[key])return; seen[key]=1;
  out.push({name:c?c.name:r.name,group:c?c.group:(r.group||''),
   key:key,at:r.at||0});});
 recent=out.slice(0,60);
 try{localStorage.setItem('kanalisto.recent',JSON.stringify(recent));}catch(e){}
 return recent;}
function indexRows(rows){
 var result=catalogueIndex.addRaw(rows);
 catalogue=catalogueIndex.list();
 result.added.forEach(function(c){applyRememberedQuality(c);});
 return result;}
/* Responsiveness rule (0.6.76): NO background job may hold the main
   thread. Indexing/merging/slimming tens of thousands of rows in
   one synchronous pass froze the whole app (remote dead, paint
   stuck) — every heavy loop now runs in <=8ms slices and yields
   to input/paint between slices. Foreground (play, focus) always
   wins; background work just takes a few frames longer. */
function yieldUi(){return new Promise(function(r){window.setTimeout(r,0);});}
function chunkedEach(items,fn){
 items=items||[];var i=0;
 function step(){
  var start=Date.now();
  while(i<items.length){
   fn(items[i],i);i++;
   if((i&63)===0&&Date.now()-start>=8)break;}
  if(i<items.length)return yieldUi().then(step);
  return Promise.resolve();}
 return step();}
var catalogueGen=0;
function indexRowsChunked(rows,gen){
 rows=rows||[];var i=0;
 function step(){
  if(gen!=null&&gen!==catalogueGen)return Promise.resolve(false);
  var start=Date.now();
  while(i<rows.length){
   var slice=rows.slice(i,i+250);i+=slice.length;
   indexRows(slice);
   if(Date.now()-start>=8)break;}
  if(i<rows.length)return yieldUi().then(step);
  return Promise.resolve(true);}
 return step();}
function annotateAll(){
 if(pendingInitialRows){var rows=pendingInitialRows;
  pendingInitialRows=null;indexRows(rows);}
 migrateRecent();}
function variantId(v){return (v.name||'')+'|'+(v.group||'')+'|'+
 (v.streamUrlTemplate||v.url||'');}
function applyRememberedQuality(c){
 if(!c.variants||c.variants.length<2||!window.KanalistoDisplay)return c;
 var wanted=qualityChoices[c.displayKey];if(!wanted)return c;
 for(var i=0;i<c.variants.length;i++)
  if(variantId(c.variants[i])===wanted)
   return KanalistoDisplay.selectVariant(c,i);
 return c;}
function rememberQuality(c){
 if(!c.displayKey)return;
 qualityChoices[c.displayKey]=variantId(c);
 try{localStorage.setItem('kanalisto.qualityChoices',
  JSON.stringify(qualityChoices));}catch(e){}}
function countryBadge(code){
 /* Flag in dropdown/chips when the TV font renders it; code badge
    fallback when flag emoji would be tofu boxes (0.6.24). */
 if(code&&code.length===2&&window.KanalistoCountry&&
    KanalistoCountry.supportsFlagEmoji())
  return '<span class="countryFlag" aria-hidden="true">'+
   KanalistoCountry.flag(code)+'</span>';
 return '<span class="countryBadge">'+escHtml(code==='All'?'ALL':code)+'</span>';}
function countryList(){
 if(cache.countryList)return cache.countryList;
 var list=catalogueIndex.countryList().slice();
 if(prefs.visibleCountries)list=list.filter(function(c){
  return prefs.visibleCountries.indexOf(c.code)>=0;});
 if(prefs.hideOtherCountries)list=list.filter(function(c){
  return c.code===prefs.defaultCountry;});
 if(prefs.countryOrder&&prefs.countryOrder.length){
  var order={};prefs.countryOrder.forEach(function(c,i){order[c]=i;});
  list.sort(function(a,b){return (order[a.code]==null?999:order[a.code])-
   (order[b.code]==null?999:order[b.code])||b.count-a.count;});}
 cache.countryList=list;return list;}
function channelGroups(c){
 if(c._groupsCache&&c._groupsAt===(c.variants?c.variants.length:0))
  return c._groupsCache;
 var seen={},out=[];
 (c.variants&&c.variants.length?c.variants:[c]).forEach(function(v){
  if(v.group&&!seen[v.group]){seen[v.group]=1;out.push(v.group);}});
 var res=out.length?out:[c.group||'Other'];
 c._groupsCache=res;c._groupsAt=c.variants?c.variants.length:0;return res;}
function topicOf(c){
 if(c._topicCache&&c._topicAt===(c.variants?c.variants.length:0))
  return c._topicCache;
 var t=window.KanalistoTopics?KanalistoTopics.topicOf(c):'General';
 c._topicCache=t;c._topicAt=c.variants?c.variants.length:0;return t;}
function isVodSection(){return section==='movies'||section==='series';}
function cleanGenre(g){return window.KanalistoDisplay&&
 KanalistoDisplay.cleanGenre?KanalistoDisplay.cleanGenre(g):g;}
function channelGenres(c){var seen={},out=[];
 channelGroups(c).forEach(function(g){var clean=cleanGenre(g);
  if(clean!=='Other'&&!seen[clean]){seen[clean]=1;out.push(clean);}});
 return out;}
function relativeAge(ms){var s=Math.max(0,(Date.now()-ms)/1000);
 if(s<3600)return Math.max(1,Math.floor(s/60))+'m ago';
 if(s<86400)return Math.floor(s/3600)+'h ago';
 if(s<86400*30)return Math.floor(s/86400)+'d ago';
 if(s<86400*365)return Math.floor(s/(86400*30))+'mo ago';
 return Math.floor(s/(86400*365))+'y ago';}
function formatViews(n){n=Number(n)||0;
 if(n>=1e6)return (n/1e6).toFixed(1).replace(/\.0$/,'')+'M views';
 if(n>=1e3)return (n/1e3).toFixed(1).replace(/\.0$/,'')+'k views';
 return n?n+' views':'';}
function formatDuration(sec){sec=Math.round(Number(sec)||0);if(!sec)return '';
 var h=Math.floor(sec/3600),m=Math.floor(sec%3600/60),s=sec%60;
 return (h?h+':'+('0'+m).slice(-2):m)+':'+('0'+s).slice(-2);}
function cardMeta(c){if(c._cardMeta)return c._cardMeta;
 if(channelKind(c)==='videos'||c.kind==='video'){
  var parts=[];
  if(c.author)parts.push(c.author);
  if(c.publishedAt)parts.push(relativeAge(c.publishedAt));
  var v=formatViews(c.views);if(v)parts.push(v);
  var d=formatDuration(c.duration);if(d)parts.push(d);
  c._cardMeta=parts.length?parts.join(' \u00b7 '):'Video';
  return c._cardMeta;}
 c._cardMeta=channelKind(c)==='live'?topicOf(c):
 (channelGenres(c)[0]||(channelKind(c)==='movies'?'Movie':
  channelKind(c)==='series'?'Series':'Video'));
 return c._cardMeta;}
function updateBrowseChrome(){
 var vod=isVodSection()||section==='videos',home=section==='home';
 $('countryBtn').classList.toggle('hidden',vod);
 if(vod||home)$('countryRow').classList.add('hidden');
 /* Hard-hide Home chrome in JS too (0.6.36): CSS-only hiding let
    country/filters show on Home on the real TV. */
 var tb=$('browseToolbar'),gb=$('browseGroupBar');
 if(tb)tb.classList.toggle('hidden',home);
 if(gb)gb.classList.toggle('hidden',home);
 document.querySelector('.toolbar').classList.toggle('vodToolbar',vod);
 /* Home is rails only: no country/search/chips chrome there. */
 $('view-browse').classList.toggle('homeOnly',home);}
function visibleChannel(c){
 if(c._visAt===prefsVersion)return c._visCache;
 var v=visibleChannelNow(c);c._visAt=prefsVersion;c._visCache=v;return v;}
function providerOf(c){return String(c.sourceType||'playlist').toLowerCase();}
function authorOf(c){
 /* Plex/Jellyfin/Emby author = show title: exempt BEFORE c.author,
    else stale hiddenAuthors plex|<show> hides every episode. */
 if(['plex','jellyfin','emby'].indexOf(providerOf(c))>=0)return '';
 if(c.author)return String(c.author);
 if(providerOf(c)==='twitch')return String(c.displayName||c.name||'');
 /* Every non-playlist provider (0.6.90), matching phone Customize:
    channel/author/group for YouTube/Plex/Jellyfin/Emby/FAST/RSS/
    DLNA. Playlist groups have their own Customize section. */
 /* Plex/Jellyfin/Emby group is genre/library, NOT an author:
    bulk-hiding authors (to hide YouTube channels) hid every Plex
    movie by genre while Customize still showed Plex checked. */
 if(providerOf(c)!=='playlist'&&c.group&&
  ['Videos','Live','Movies','Series','Other'].indexOf(c.group)<0)
  return String(c.group);
 return '';}
function isHiddenItem(c){
 /* Bulk hide from phone Customize (0.6.87): whole provider or
    whole channel/author, without enumerating every title into
    hiddenItems. Author names stay in encrypted prefs only. */
 if(prefs.hiddenProviders&&
  prefs.hiddenProviders.indexOf(providerOf(c))>=0)return true;
 if(prefs.hiddenAuthors&&prefs.hiddenAuthors.length){
  var author=authorOf(c);
  if(author&&prefs.hiddenAuthors.indexOf(
   providerOf(c)+'|'+author.toLowerCase())>=0)return true;}
 var hidden=prefs.hiddenItems;if(!hidden||!hidden.length)return false;
 return hidden.indexOf(c.id)>=0||hidden.indexOf(fold(c.name))>=0||
  hidden.indexOf(fold(c.displayName||''))>=0;}
function visibleChannelNow(c){
 if(isHiddenItem(c))return false;
 /* Playlist group/topic customization must not hide connected
    sources (Plex genre = group, Plex movie topic = Movies):
    provider/author/item hides above govern sources. */
 if(!c.sourceType){
  if(prefs.hiddenGroups&&channelGroups(c).every(function(g){
   return prefs.hiddenGroups.indexOf(g)>=0;}))return false;
  if(prefs.hiddenTopics&&prefs.hiddenTopics.indexOf(topicOf(c))>=0)
   return false;}
 /* Country customization is for live TV: movies/series rarely carry a
    country prefix and must not vanish behind the FI default. */
 if(channelKind(c)!=='live')return true;
 /* User-source live rows (Twitch/Plex Live/FAST) carry country
    OTHER but were explicitly added: Portugal-only customization
    is for playlist channels and must not hide them (0.6.87:
    Twitch synced, nothing on TV). */
 if(c.sourceType)return true;
 var code=c.country||'OTHER';
 if(prefs.visibleCountries&&prefs.visibleCountries.indexOf(code)<0)return false;
 if(prefs.hideOtherCountries&&code!==prefs.defaultCountry)return false;
 return true;}
function countryRestricted(){
 return !!prefs.hideOtherCountries||
  (Array.isArray(prefs.visibleCountries)&&prefs.visibleCountries.length>0);}
function preferredCountry(){
 var def=prefs.defaultCountry||null;
 if(Array.isArray(prefs.visibleCountries)&&prefs.visibleCountries.length&&
  prefs.visibleCountries.indexOf(def)<0)def=prefs.visibleCountries[0];
 return def;}
function catalogueHasCountry(code){
 return catalogue.some(function(c){return c.country===code;});}
/* Enforce phone country config on the selected country. First-page
   boot may contain no PT rows yet, so this runs again on merge and
   on every preferences apply: "All countries" must not survive a
   Portugal-only/default-PT configuration. */
function enforceCountrySelection(forceDefault){
 var def=preferredCountry();
 var hidden=country!=='All'&&
  ((prefs.visibleCountries&&prefs.visibleCountries.indexOf(country)<0)||
   (prefs.hideOtherCountries&&country!==def));
 /* Saved country wins immediately, even before its rows merge in:
    waiting for catalogueHasCountry(def) left country='All' and the
    label fell back to the first summarized country (Finland). */
 if(def&&(hidden||(country==='All'&&(forceDefault||countryRestricted()))))country=def;
 else if(hidden)country='All';
 return country;}
function kindCounts(){return catalogueIndex.kindCounts();}
function channelKind(c){
 if(c.kind==='movie')return 'movies';
 if(c.kind==='series')return 'series';
 if(c.kind==='video')return 'videos';
 if(c.kind==='live')return 'live';
 var t=c.streamUrlTemplate||c.url||'';
 if(t.indexOf('/movie/')>=0)return 'movies';
 if(t.indexOf('/series/')>=0)return 'series';return 'live';}
function countryApplies(){return section==='home'||section==='live';}
function inSection(c){return section==='home'||channelKind(c)===section;}
function groups(){
 var gkey=section+'|'+country+'|'+prefsVersion;
 return catalogueIndex.groups(gkey,function(list){
 var seen={},out=['All'];
 var topicMode=section==='home'||section==='live';
 list.forEach(function(c){if(!visibleChannel(c)||!inSection(c))return;
  if(topicMode&&channelKind(c)!=='live')return;
  if(countryApplies()&&country!=='All'&&!c.sourceType&&
   (c.country||'OTHER')!==country)return;
  (topicMode?[topicOf(c)]:channelGenres(c)).forEach(function(g){
   if(!seen[g]){seen[g]=1;out.push(g);}});});
 /* Provider chips (0.6.93): Plex/Twitch/YouTube titles were buried
    under 18k playlist movies with no way to surface them except
    typing the provider name. Chips filter to that provider. */
 var provSeen={};
 list.forEach(function(c){if(c.sourceType&&visibleChannel(c)&&
   inSection(c))provSeen[SOURCE_LABELS[c.sourceType]||c.sourceType]=1;});
 Object.keys(provSeen).sort().forEach(function(label){
  if(out.indexOf(label)<0)out.splice(1,0,label);});
 var orderList=topicMode?(prefs.topicOrder||[]):(prefs.groupOrder||[]);
 if(orderList.length){
  var order={};orderList.forEach(function(g,i){order[g]=i;});
  out.sort(function(a,b){if(a==='All')return -1;if(b==='All')return 1;
   return (order[a]==null?999:order[a])-(order[b]==null?999:order[b]);});}
 /* Provider chips are guaranteed (0.6.98): topic/group order +
    the 25-chip cap sorted Plex/Twitch (order 999) off the bar,
    so connected content had no way to surface. Reserve them
    right after All, cap only the rest. */
 var provLabels=Object.keys(provSeen).sort();
 var rest=out.filter(function(g){return g!=='All'&&
  provLabels.indexOf(g)<0;});
 return ['All'].concat(provLabels,rest).slice(0,
  Math.max(25,1+provLabels.length));},{kind:section==='home'?'live':section,
  country:country!=='All'?country:null});}
function renderCountries(){var box=$('countryRow');if(!box)return;box.innerHTML='';
 var list=countryList(),current=null;
 enforceCountrySelection();
 var allCount=list.reduce(function(n,c){return n+c.count;},0);
 (countryRestricted()?list:
  [{code:'All',name:'All countries',count:allCount}].concat(list))
 .forEach(function(c){if(c.code===country)current=c;
  var b=document.createElement('button');
  b.className='focusable chip'+(c.code===country?' on':'');
  b.innerHTML=countryBadge(c.code)+escHtml(c.name)+' '+c.count;
  b.setAttribute('data-nav-row','countries');b.setAttribute('data-nav-order','11');
  b.setAttribute('data-focus-id','country-'+c.code);
  b.onclick=function(){country=c.code;group='All';
   $('countryRow').classList.add('hidden');
   renderCountries();renderGroups();search();refreshNav('countryBtn');};
  box.appendChild(b);});
 if(!current)current=country==='All'
  ?{code:'All',name:'All countries'}
  :{code:country,name:(window.KanalistoCountry&&
     KanalistoCountry.NAMES[country])||country};
 $('countryLabel').innerHTML=countryBadge(current.code)+escHtml(current.name);}
function renderGroups(){var box=$('groups');box.innerHTML='';
 groups().forEach(function(g){var b=document.createElement('button');b.className='focusable chip'+(g===group?' on':'');b.textContent=g;
  b.setAttribute('data-nav-row','toolbar');b.setAttribute('data-nav-order','10');
  b.setAttribute('data-focus-id','chip-'+g);
  b.onclick=function(){group=g;renderGroups();search();refreshNav('chip-'+g);};box.appendChild(b);});}
function score(c,q){var n=c._fold||fold(c.name),g=c._gfold||fold(c.group);if(!q)return 1;
 if(n===q)return 100;if(n.indexOf(q)===0)return 80;
 var toks=n.split(/[^a-z0-9]+/);for(var i=0;i<toks.length;i++)if(toks[i].indexOf(q)===0)return 60;
 if(n.indexOf(q)>-1)return 40;if(g.indexOf(q)>-1)return 20;return 0;}
/* Recent channels first (0.6.37): ONLY the Home/Live main pages
   lead with what Jorge actually watches, in most-recent order;
   everything else keeps provider order (stable). The in-player
   channel list never uses this — it stays in stable catalogue
   order so changing channel does not move rows to the top.
   Typed search keeps relevance order. */
function recentRankMap(){var map={};
 (recent||[]).forEach(function(r,i){
  if(r.key&&map[r.key]==null)map[r.key]=i;
  var n=fold(r.name);if(n&&map['name:'+n]==null)map['name:'+n]=i;});
 return map;}
function recentRank(c,map){
 var key=recentKey(c);
 if(map[key]!=null)return map[key];
 var n=map['name:'+fold(c.displayName||c.name)];
 return n==null?Infinity:n;}
var recentSortCache={key:'',list:null,src:null};
function sortRecentFirst(list){
 if(!list||list.length<2||!(recent||[]).length)return list;
 /* Was: map+sort of up to 25k live rows on EVERY search() call,
    even when the filtered list came from cache (0.6.76). */
 var key=catalogueIndex.version()+'|'+list.length+'|'+
  (recent[0]?(recent[0].key||recent[0].name)+'@'+(recent[0].at||0):'');
 if(recentSortCache.key===key&&recentSortCache.src===list)
  return recentSortCache.list;
 var map=recentRankMap();
 var out=list.map(function(c,i){return {c:c,i:i,r:recentRank(c,map)};})
  .sort(function(a,b){return (a.r-b.r)||(a.i-b.i);})
  .map(function(x){return x.c;});
 recentSortCache={key:key,list:out,src:list};
 return out;}
function search(){enforceCountrySelection();
 var q=fold($('search').value.trim());
 var fkey=section+'|'+country+'|'+group+'|'+q;
 if(fkey!==gridKey){gridKey=fkey;gridStart=0;
  gridLimit=window.KanalistoGridPaging?KanalistoGridPaging.PAGE:60;
  /* New section/country/topic/search starts at the top: a stale
     deep scrollTop from the previous list must not strand the
     fresh grid below the fold (0.6.34). */
  if($('home'))$('home').scrollTop=0;
  if($('results'))$('results').scrollTop=0;}
 /* Home "All" is the flat live-channel list for the chosen country
    (Portugal: ~450, not 27,949 with every movie/series mixed in);
    movies/series live in their sections, typed search spans kinds. */
 /* Home fast path (0.6.73): rails never use `filtered`, yet every
    search()/merge/prefs tick filtered+recent-sorted up to 25k live
    rows before rebuilding Home — the "shows stuff, then tucked to
    Recent/Live, slow" jank. Home only needs counts + rails. */
 if(section==='home'&&!q){
  filtered=[];
  var hkc=kindCounts();
  $('timing').textContent=hkc.live.toLocaleString()+' channels';
  $('searchLabel').textContent='Search\u2026';
  $('stats').textContent=hkc.live.toLocaleString()+' live \u00b7 '+
   hkc.movies.toLocaleString()+' movies \u00b7 '+
   hkc.series.toLocaleString()+' series \u00b7 '+
   (hkc.videos||0).toLocaleString()+' videos';
  renderHome();refreshNav();return;}
 var hint=q?null:(isVodSection()||section==='videos')?{kind:section}
  :{kind:'live',country:country!=='All'?country:null};
 filtered=catalogueIndex.query(fkey+'|'+prefsVersion,q,function(c){
  if(!visibleChannel(c)||!inSection(c))return false;
  if(section==='home'&&!q&&channelKind(c)!=='live')return false;
  if(countryApplies()&&country!=='All'&&channelKind(c)==='live'&&
   !c.sourceType&&(c.country||'OTHER')!==country)return false;
  if(group!=='All'&&topicOf(c)!==group&&
   channelGroups(c).indexOf(group)<0&&
   channelGenres(c).indexOf(group)<0&&
   !(c.sourceType&&(SOURCE_LABELS[c.sourceType]||c.sourceType)===group))
   return false;
  return true;},hint);
 if(!q&&section==='live')
  filtered=sortRecentFirst(filtered.slice());
 $('timing').textContent=filtered.length.toLocaleString()+' channels';
 $('searchLabel').textContent=$('search').value.trim()||'Search\u2026';
 var kc=kindCounts();
 /* Counter must match the filtered list on screen, not the whole
    catalogue (PT-only showing "27,949 channels" read as All). */
 $('stats').textContent=filtered.length.toLocaleString()+' shown \u00b7 '+
  kc.live.toLocaleString()+' live \u00b7 '+kc.movies.toLocaleString()+
  ' movies \u00b7 '+kc.series.toLocaleString()+
  ' series \u00b7 '+(kc.videos||0).toLocaleString()+' videos';
 if(section==='home'||(!q&&group==='All')){renderHome();}
 else{$('home').classList.add('hidden');$('results').classList.remove('hidden');renderResults();}
 refreshNav();}
var localLogosByName={};
function rebuildLogoIndex(){localLogosByName={};
 Object.keys(localLogos||{}).forEach(function(k){
  var at=k.indexOf('|');var name=at>=0?k.slice(0,at):k;
  if(name&&!localLogosByName[name])localLogosByName[name]=localLogos[k];});}
rebuildLogoIndex();
/* Persist the instant-start snapshot (relevant live rows + prefs +
   their logos) whenever catalogue/prefs/logos change, coalesced so
   page merges never stringify on every frame. Demo/sample never
   overwrites the real snapshot. */
var startCacheTimer=null;
function persistStartCache(){
 if(!window.KanalistoStartCache||!catalogue.length)return;
 if(/^(Demo|Sample)/.test(source))return;
 var homeRows=[],homeSeen={};
 (recent||[]).forEach(function(r){
  var c=findChannel(recentLookupName(r.name),r.group,r.key);
  if(c&&!homeSeen[recentKey(c)]){
   homeSeen[recentKey(c)]=1;homeRows.push(c);}});
 (favourites||[]).forEach(function(key){
  var c=findChannel(key,null,key);
  if(c&&!homeSeen[recentKey(c)]){
   homeSeen[recentKey(c)]=1;homeRows.push(c);}});
 if(!prefsUpdatedAt&&!preferredCountry()&&startCacheSnapshot&&
  startCacheSnapshot.prefs&&startCacheSnapshot.prefs.defaultCountry){
  /* Prefs lost/locked this launch: never overwrite a Portugal
     snapshot with default All (0.6.64 screenshot). */
  prefs.defaultCountry=startCacheSnapshot.prefs.defaultCountry;
  prefs.visibleCountries=startCacheSnapshot.prefs.visibleCountries;
  prefs.countryOrder=startCacheSnapshot.prefs.countryOrder||[];
  prefs.hideOtherCountries=!!startCacheSnapshot.prefs.hideOtherCountries;
  prefsUpdatedAt=startCacheSnapshot.prefsUpdatedAt||prefsUpdatedAt;
  saveCountryPrefs();}
 var snap=KanalistoStartCache.snapshot({rows:catalogue,prefs:prefs,
  homeRows:homeRows,
  prefsUpdatedAt:prefsUpdatedAt,localLogos:localLogos,
  annotate:function(c){if(window.KanalistoCountry&&!c.country)
   KanalistoCountry.annotate(c);}});
 if(snap.rows.length){
  startCacheSnapshot=snap;
  if(window.KanalistoSecureStore){
   var payload=JSON.stringify(snap);
   KanalistoSecureStore.encryptBlob('startCache',payload)
    .catch(function(){
     var slim=Object.assign({},snap,{logos:{}});
     return KanalistoSecureStore.encryptBlob('startCache',
      JSON.stringify(slim));}).catch(function(){});
   try{localStorage.removeItem(KanalistoStartCache.KEY);}catch(e){}
  }else KanalistoStartCache.save(localStorage,snap);}}
function persistStartCacheSoon(){
 if(startCacheTimer)return;
 /* Never scan/stringify/encrypt the catalogue 250ms after Play:
    that froze the UI while the stream was loading (0.6.73).
    Defer until playback settles; recent itself is already saved. */
 var delay=(typeof playerOpen==='function'&&playerOpen())?6000:250;
 startCacheTimer=window.setTimeout(function(){startCacheTimer=null;
  if(typeof playerOpen==='function'&&playerOpen()&&playbackRecovering){
   persistStartCacheSoon();return;}
  /* Yield first: never piggyback on a click/keypress frame. */
  yieldUi().then(persistStartCache);},delay);}
function startCacheDiagLine(){
 return 'Start cache: '+(startCacheSnapshot?
  startCacheSnapshot.rows.length+' channels \u00b7 '+
  (startCacheSnapshot.country||'All')+' \u00b7 '+
  (startCacheSnapshot.homeRows||[]).length+' home \u00b7 '+
  Object.keys(startCacheSnapshot.logos||{}).length+' logos \u00b7 '+
  fmtDate(startCacheSnapshot.savedAt):'none yet');}
var logoImgErrors=0,logoImgRetries=0;
/* Persistent artwork state on this TV: broken URLs never render an
   <img> again (initials tile instead), warmed URLs were preloaded
   into the service disk cache. Capped + pruned. */
function loadLogoState(key){try{return JSON.parse(
 localStorage.getItem(key)||'{}');}catch(e){return {};}}
var brokenLogos=loadLogoState('kanalisto.brokenLogos');
var warmedLogos=loadLogoState('kanalisto.warmedLogos');
function saveLogoState(key,map,cap){
 cap=cap||600;
 var keys=Object.keys(map);
 if(keys.length>cap){keys.sort(function(a,b){return map[a]-map[b];});
  keys.slice(0,keys.length-cap).forEach(function(k){delete map[k];});}
 try{localStorage.setItem(key,JSON.stringify(map));}catch(e){}}
function markLogoBroken(url){if(!url)return;brokenLogos[url]=Date.now();
 delete warmedLogos[url];
 saveLogoState('kanalisto.brokenLogos',brokenLogos);
 saveLogoState('kanalisto.warmedLogos',warmedLogos,1500);}
function logoFallback(img){
 if(img&&img.parentNode){img.parentNode.classList.remove('hasLogo');
  if(img.previousElementSibling)img.previousElementSibling.style.display='';
  img.remove();}}
window.KanalistoLogoError=function(img){
 if(!img)return true;
 var original=img.getAttribute('data-logo-url')||img.getAttribute('src')||'';
 if(img.getAttribute('data-logo-retry')){
  markLogoBroken(original);logoFallback(img);return true;}
 if(logoProxyUrls[original]&&img.getAttribute('src')===logoProxyUrls[original]){
  delete logoProxyUrls[original];
  img.setAttribute('data-logo-retry','1');img.src=original;return true;}
 logoImgErrors++;
 if(!window.KanalistoTvService||!KanalistoTvService.available()||
  !KanalistoTvService.prepareImage){
  markLogoBroken(original);logoFallback(img);return true;}
 img.setAttribute('data-logo-retry','1');
 KanalistoTvService.prepareImage(original).then(function(r){
  if(r&&r.proxyUrl&&r.code!=='not_image'&&img.parentNode){
   logoImgRetries++;img.src=r.proxyUrl;}
  else{markLogoBroken(original);logoFallback(img);}
 }).catch(function(){markLogoBroken(original);logoFallback(img);});
 return true;};
/* Preload artwork into the TV service disk cache + browser image
   cache: hero/trending/continue first, then ALL relevant-country
   live icons (Portugal: every PT channel), queued 3 at a time so
   447 prepareImage calls never hammer the Luna bus / CDN or compete
   with a playing stream. Cards swap to the localhost disk-cache
   proxy URL as each icon lands, so scrolling paints instantly. */
var logoProxyUrls={},artQueue=[],artQueued={},artActive=0,
 artStats={total:0,done:0,cached:0},artSaveTimer=null;
function saveWarmedSoon(){
 if(artSaveTimer)return;
 artSaveTimer=window.setTimeout(function(){artSaveTimer=null;
  saveLogoState('kanalisto.warmedLogos',warmedLogos,1500);},500);}
function swapVisibleLogo(url){
 var proxy=logoProxyUrls[url];if(!proxy)return;
 document.querySelectorAll('img.posterImg').forEach(function(img){
  if(img.getAttribute('data-logo-url')===url&&
   img.getAttribute('src')&&
   img.getAttribute('src')!==proxy)img.src=proxy;});}
function finishArtwork(url,ok,cached,code){
 artActive--;artStats.done++;
 if(ok){if(cached)artStats.cached++;
  warmedLogos[url]=Date.now();saveWarmedSoon();swapVisibleLogo(url);}
 /* Only a proven non-image is permanently broken; a network blip
    during bulk preload must not blank every PT icon forever. */
 else if(code==='not_image')markLogoBroken(url);
 pumpArtworkQueue();}
function loadArtwork(url){
 artActive++;
 var browserLoad=function(src,cached){
  var im=new Image();
  im.onload=function(){finishArtwork(url,true,cached);};
  im.onerror=function(){
   if(src!==url)browserLoad(url,false);
   else finishArtwork(url,false,false,'network');};
  im.src=src;};
 if(window.KanalistoTvService&&KanalistoTvService.available()&&
  KanalistoTvService.prepareImage){
  KanalistoTvService.prepareImage(url).then(function(r){
   if(r&&r.proxyUrl&&r.code!=='not_image'){
    logoProxyUrls[url]=r.proxyUrl;browserLoad(r.proxyUrl,!!r.cached);}
   else if(r&&r.code==='not_image')finishArtwork(url,false,false,'not_image');
   else browserLoad(url,false);
  }).catch(function(){browserLoad(url,false);});
 }else browserLoad(url,false);}
function pumpArtworkQueue(){
 while(artActive<3&&artQueue.length){
  if(playerOpen()){window.setTimeout(pumpArtworkQueue,5000);return;}
  loadArtwork(artQueue.shift());}}
function enqueueArtwork(urls,priority){
 if(!urls.length)return;
 artQueue=priority?urls.concat(artQueue):artQueue.concat(urls);
 pumpArtworkQueue();}
function queueArtworkUrls(urls,priority){
 var fresh=[];
 (urls||[]).forEach(function(url){
  if(!url||brokenLogos[url]||artQueued[url]||logoProxyUrls[url])return;
  artQueued[url]=1;fresh.push(url);});
 if(!fresh.length)return;
 artStats.total+=fresh.length;
 /* Disk-cached logos first, in ONE Luna call (0.6.31): proxy URLs
    swap into visible cards immediately and later renders paint
    them with no initials flash. Only cache misses join the slow
    3-at-a-time prepareImage queue. */
 if(window.KanalistoTvService&&KanalistoTvService.available()&&
  KanalistoTvService.prepareImages){
  KanalistoTvService.prepareImages(fresh).then(function(r){
   var missing=[];
   fresh.forEach(function(url){
    if(r&&r.proxyUrls&&r.proxyUrls[url]){
     logoProxyUrls[url]=r.proxyUrls[url];
     warmedLogos[url]=Date.now();artStats.done++;artStats.cached++;
     swapVisibleLogo(url);}
    else missing.push(url);});
   saveWarmedSoon();enqueueArtwork(missing,priority);
  }).catch(function(){enqueueArtwork(fresh,priority);});
 }else enqueueArtwork(fresh,priority);}
function artworkUrls(channels){
 var seen={},urls=[];
 (channels||[]).forEach(function(c){if(!c)return;
  var url=window.KanalistoPoster
   ?KanalistoPoster.logoUrl(c,posterOpts()):'';
  if(url&&!seen[url]){seen[url]=1;urls.push(url);}});
 return urls;}
function preloadArtwork(channels){
 queueArtworkUrls(artworkUrls(channels),true);}
/* Every relevant-country live icon, not just the first screen. */
function preloadRelevantIcons(){
 if(!catalogue.length||!window.KanalistoPoster)return;
 var rows=window.KanalistoStartCache
  ?KanalistoStartCache.selectRows(catalogue,prefs,function(c){
     if(window.KanalistoCountry&&!c.country)
      KanalistoCountry.annotate(c);},5000)
  :catalogue;
 queueArtworkUrls(artworkUrls(rows),false);}
var relevantIconsTimer=null;
function preloadRelevantIconsSoon(){
 if(relevantIconsTimer)return;
 relevantIconsTimer=window.setTimeout(function(){relevantIconsTimer=null;
  preloadRelevantIcons();},300);}
function logoDiagnostics(){
 var byKind={live:0,movies:0,series:0,videos:0},withTpl=0;
 catalogue.forEach(function(c){
  if(c.logoPathTemplate||(c.variants&&c.variants.some(function(v){
   return v.logoPathTemplate;}))){withTpl++;byKind[channelKind(c)]++;}});
 return 'Logos: '+Object.keys(localLogos||{}).length+' on TV · '+
  withTpl+'/'+catalogue.length+' with artwork (live '+byKind.live+
  ' · movies '+byKind.movies+' · series '+byKind.series+
  ' · videos '+byKind.videos+') · img errors '+
  logoImgErrors+' · proxy retries '+logoImgRetries+
  ' · icons cached '+artStats.done+'/'+artStats.total+
  ' ('+artStats.cached+' disk)';}
function posterOpts(extra){var o={providerBase:providerBase,username:tvUsername,
 password:tvPassword,localLogos:localLogos,
 localLogosByName:localLogosByName,brokenLogos:brokenLogos,
 warmedLogos:warmedLogos,logoProxyUrls:logoProxyUrls};for(var k in extra)o[k]=extra[k];return o;}
function channelKey(c){return c.id||fold(c.name)+'|'+fold(c.group);}
function findChannel(name,grp,key){
 return catalogueIndex.find(name,grp,key);}
function railHtml(title,items,row,compact,portrait){
 /* items: [{channel,meta,badge}] */
 if(!items.length)return '';
 return '<section class="rail'+(compact?' railCompact':'')+'"><h2 class="railTitle">'+KanalistoPoster.esc(title)+'</h2><div class="railRow">'+
  items.map(function(it,i){
   /* Home rails are compact for live logos, but movies/series
      must never shrink into landscape thumbs (0.6.64 screenshot):
      VOD always gets the full portrait poster, even in Continue
      watching / Popular. Mixed rails align at the top. */
   var itemPortrait=!!portrait||channelKind(it.channel)==='movies'||
    channelKind(it.channel)==='series';
   return KanalistoPoster.cardHtml(it.channel,
   posterOpts({meta:it.meta,badge:it.badge,portrait:itemPortrait,
    cc:hasKnownSubtitles(it.channel),
    variantLabel:itemPortrait?'sources':'qualities',
    navRow:'rail-'+row,navOrder:30+row,
    focusId:'rail-'+row+'-'+i}));}).join('')+'</div></section>';}
function bindPosters(root){
 /* Delegated once per root (0.6.47): 5 listeners x 120 cards per
    re-render made every page shift pay listener setup. Roots
    (#rails/#results) persist; only their innerHTML changes. */
 if(!root||root._postersBound)return;root._postersBound=true;
 var pressTimer=null,longPressed=false,pressEl=null;
 function posterOf(e){var el=e.target;
  while(el&&el!==root){
   if(el.classList&&el.classList.contains('poster'))return el;
   el=el.parentNode;}return null;}
 function channelOf(b){return b?findChannel(b.getAttribute('data-name'),
  null,b.getAttribute('data-key')):null;}
 root.addEventListener('pointerdown',function(e){
  var b=posterOf(e);if(!b)return;
  longPressed=false;pressEl=b;
  pressTimer=window.setTimeout(function(){longPressed=true;
   var c=channelOf(b);if(c)openQualityPicker(c);},650);});
 ['pointerup','pointerleave','pointercancel'].forEach(function(ev){
  root.addEventListener(ev,function(){
   if(pressTimer)window.clearTimeout(pressTimer);});});
 root.addEventListener('click',function(e){
  var b=posterOf(e);if(!b)return;
  if(longPressed&&b===pressEl){longPressed=false;return;}
  var c=channelOf(b);
  if(c){captureBrowseState(c);play(c);}
  else $('stats').textContent='Not in your playlist';});}
function gridProfile(){return window.KanalistoGridPaging
 ?KanalistoGridPaging.profile(isVodSection()):null;}
function gridWindow(){return window.KanalistoGridPaging
 ?KanalistoGridPaging.virtualWindow(filtered.length,gridStart,
   gridProfile())
 :{total:filtered.length,start:0,rendered:Math.min(filtered.length,120),
   end:Math.min(filtered.length,120),hasMore:filtered.length>120,
   hasPrev:false};}
function gridRowPitch(){return isVodSection()?466:234;}
/* Recycled grid pool (0.6.54): card elements created once, ring-
   buffered by global index; a page shift rebinds only changed
   slots, positions by transform, defers poster decodes. The old
   innerHTML rebuild of 48 portrait cards per shift was the
   Movies/Series "going down is very very slow" root cause. */
var gridPool=null,resultsPool=null;
function poolBind(prefix,rowPrefix){
 return function(slot,c,gi){
  var portrait=channelKind(c)==='movies'||channelKind(c)==='series';
  var opts=posterOpts({portrait:portrait});
  var name=KanalistoPoster.displayName(c);
  var demoUrl=KanalistoPoster.demoArtUrl(c,opts);
  var url=KanalistoPoster.logoUrl(c,opts)||demoUrl;
  if(url&&brokenLogos[url]&&url!==demoUrl)url=demoUrl;
  var displayUrl=url&&logoProxyUrls[url]?logoProxyUrls[url]:url;
  var cached=!!url&&(!!demoUrl||displayUrl!==url||!!warmedLogos[url]);
  var logoCard=!demoUrl&&KanalistoPoster.isLiveLogoCard(c,opts);
  var pal=KanalistoPoster.palette(name);
  slot.el.className='poster focusable'+(portrait?' posterPortrait':'');
  slot.el.setAttribute('data-name',name);
  slot.el.setAttribute('data-key',c.displayKey||'');
  slot.el.setAttribute('data-nav-row',rowPrefix+'-'+Math.floor(gi/6));
  slot.el.setAttribute('data-nav-order',String((prefix==='grid'?40:30)+
   Math.floor(gi/6)));
  slot.el.setAttribute('data-focus-id',prefix+'-'+gi);
  slot.art.className='posterArt'+(url?' hasLogo':'')+
   (demoUrl?' demoArt':'')+(logoCard?' logoCard':'');
  slot.art.style.background=logoCard
   ?'linear-gradient(150deg,#ffffff 0%,#eef2f7 55%,#d7e0ec 100%)'
   :'linear-gradient(150deg,'+pal[0]+','+pal[1]+')';
  slot.initials.textContent=KanalistoPoster.initials(name);
  slot.img.className='posterImg'+(demoUrl?' demoImg':'');
  if(url&&!demoUrl)slot.img.setAttribute('data-logo-url',url);
  slot.title.textContent=name;
  var quality=c.qualityLabel||(window.KanalistoDisplay
   ?KanalistoDisplay.qualityOf(c.name).label:'');
  slot.meta.innerHTML=KanalistoPoster.esc(cardMeta(c))+
   (quality?' <b class="qualityBadge">'+
    KanalistoPoster.esc(quality)+'</b>':'')+
   (c.variants&&c.variants.length>1
    ?' <span class="variantCount">'+c.variants.length+' '+
     (portrait?'sources':'qualities')+'</span>':'')+
   (hasKnownSubtitles(c)
    ?' <b class="ccBadge" title="Subtitles available">CC</b>':'')+
   (KanalistoPoster.sourceBadgeHtml
    ?' '+KanalistoPoster.sourceBadgeHtml(c):'');
  return {src:displayUrl,cached:cached};};}
function ensurePools(){
 if(!window.KanalistoGridPool)return false;
 if(!gridPool){
  gridPool=KanalistoGridPool.create({bind:poolBind('grid','grid')});
  gridPool.mount($('gridPool'));
  resultsPool=KanalistoGridPool.create(
   {bind:poolBind('result','results')});
  resultsPool.mount($('resultsPool'));}
 return true;}
function renderPool(pool,win){
 var gm=/^(?:grid|result)-(\d+)$/.exec(nav.currentId()||'');
 pool.render(filtered.slice(win.start,win.rendered),win.start,{
  cap:gridProfile()?gridProfile().window:48,
  rowPitch:gridRowPitch(),colPitch:268,
  focusIndex:gm?Number(gm[1]):win.start,
  signature:function(c,gi){
   return section+'|'+(c.displayKey||c.name)+'|'+cardMeta(c)+'|'+
    (hasKnownSubtitles(c)?1:0)+'|'+((c.variants||[]).length);}});}
function updateLoadMore(btn,prefix,win,orderBase){
 if(!btn)return;
 btn.classList.toggle('hidden',!win.hasMore);
 if(!win.hasMore)return;
 btn.setAttribute('data-nav-order',
  String(orderBase+Math.ceil(win.rendered/6)));
 var text='Load more \u00b7 showing '+(win.start+1).toLocaleString()+
  '\u2013'+win.rendered.toLocaleString()+' of '+
  win.total.toLocaleString();
 if(btn.textContent!==text)btn.textContent=text;
 if(!btn._poolBound){btn._poolBound=true;
  btn.onclick=function(){
   expandGrid(prefix+'-'+gridWindow().rendered,true);};}
}
function setSpacer(el,rows){
 if(!el)return;
 var h=window.KanalistoGridPaging
  ?KanalistoGridPaging.spacerRows(rows,gridProfile())*gridRowPitch():0;
 if(el._spacerH!==h){el._spacerH=h;el.style.height=h+'px';}}
function shiftGrid(dir,focusId,scrollToFocus){var w=gridWindow();
 var next=window.KanalistoGridPaging
  ?KanalistoGridPaging.shiftStart(gridStart,filtered.length,dir,
    gridProfile())
  :Math.max(0,gridStart+dir*60);
 if(next===gridStart)return false;
 var resultsMode=!!($('search').value.trim()||group!=='All');
 var scroller=resultsMode?$('results'):$('home');
 var top=scroller?scroller.scrollTop:0;
 /* Keep the same cards under the viewport (0.6.46 capped spacers:
    compensation is the card-coordinate delta, not the raw spacer
    growth). D-pad/Load-more shifts then scroll to the new focus. */
 if(window.KanalistoGridPaging)
  top=Math.max(0,top+KanalistoGridPaging.viewportDelta(gridStart,next,
   gridRowPitch(),gridProfile()));
 gridStart=next;window._gridShiftAt=Date.now();
 if(resultsMode)renderResults();else renderHome();
 if(scroller)scroller.scrollTop=top;
 refreshNav(focusId||nav.currentId());
 if(scrollToFocus&&focusId)nav.focusId(focusId);
 return true;}
function expandGrid(focusId,scrollToFocus){
 return shiftGrid(1,focusId,scrollToFocus);}
var gridPrefetchTimer=null;
function prefetchGridArtwork(){
 /* Buffer the pages either side of the rendered window (0.6.47):
    artwork only, no DOM — shifting then paints from disk/browser
    cache instead of decoding 24 fresh posters on the keypress. */
 if(!isVodSection()||playerOpen())return;
 var win=gridWindow(),page=gridProfile().page;
 var next=filtered.slice(win.rendered,win.rendered+page);
 queueArtworkUrls(artworkUrls(next),false);}
function prefetchGridArtworkSoon(){
 if(gridPrefetchTimer)window.clearTimeout(gridPrefetchTimer);
 /* 700ms settle (0.6.54): prefetch decodes must not compete
    with D-pad scrolling; each shift re-arms the timer. */
 gridPrefetchTimer=window.setTimeout(function(){gridPrefetchTimer=null;
  prefetchGridArtwork();},700);}
/* Browse restore (0.6.46): Back from a movie returns to the exact
   grid card + scroll position, never the top. Snapshot before play
   (card click / quality / episode pick); closePlayer re-renders
   (Recent rail may shift layout) then compensates the card's
   viewport offset so it lands pixel-identical. */
var browseSnapshot=null;
var recentRailCache={key:'',html:''};
var homeRailDom={};
function posterElFor(c){
 var key=c&&(c.displayKey||'');
 var els=document.querySelectorAll('.poster');
 for(var i=0;i<els.length;i++)
  if(key&&els[i].getAttribute('data-key')===key)return els[i];
 for(var j=0;j<els.length;j++)
  if(c&&els[j].getAttribute('data-name')===(c.displayName||c.name))
   return els[j];
 return null;}
function captureBrowseState(c){
 if(playerOpen()&&browseSnapshot)return;
 var focusId=nav.currentId(),el=nav.currentElement&&nav.currentElement();
 if(!el||!el.classList||!el.classList.contains('poster')){
  el=posterElFor(c);focusId=el?el.getAttribute('data-focus-id'):focusId;}
 var scroller=$('results')&&!$('results').classList.contains('hidden')
  ?$('results'):$('home');
 var rect=el&&el.getBoundingClientRect?el.getBoundingClientRect():null;
 var srect=scroller&&scroller.getBoundingClientRect?
  scroller.getBoundingClientRect():null;
 var rails=[];
 document.querySelectorAll('.railRow').forEach(function(r){
  rails.push(r.scrollLeft);});
 browseSnapshot={section:section,gridStart:gridStart,focusId:focusId,
  key:c?(c.displayKey||''):'' ,
  homeTop:$('home')?$('home').scrollTop:0,
  resultsTop:$('results')?$('results').scrollTop:0,
  rails:rails,
  cardDy:rect&&srect?rect.top-srect.top:null,
  cardDx:rect&&srect?rect.left-srect.left:null};}
function restoreBrowseState(){
 var snap=browseSnapshot;browseSnapshot=null;
 if(!snap||snap.section!==section)return false;
 gridStart=snap.gridStart;search();
 if($('home'))$('home').scrollTop=snap.homeTop;
 if($('results'))$('results').scrollTop=snap.resultsTop;
 document.querySelectorAll('.railRow').forEach(function(r,i){
  if(snap.rails[i]!=null)r.scrollLeft=snap.rails[i];});
 var el=snap.focusId?document.querySelector(
  '[data-focus-id="'+snap.focusId+'"]'):null;
 if(!el&&snap.key)el=posterElFor({displayKey:snap.key});
 var scroller=$('results')&&!$('results').classList.contains('hidden')
  ?$('results'):$('home');
 if(el&&scroller&&snap.cardDy!=null&&el.getBoundingClientRect){
  var rect=el.getBoundingClientRect(),
   srect=scroller.getBoundingClientRect();
  scroller.scrollTop+= (rect.top-srect.top)-snap.cardDy;
  if(el.parentNode&&el.parentNode.classList&&
     el.parentNode.classList.contains('railRow'))
   el.parentNode.scrollLeft+=(rect.left-srect.left)-snap.cardDx;}
 refreshNav(el?el.getAttribute('data-focus-id'):snap.focusId);
 return true;}
function homeFocusId(){
 /* Pool cards persist hidden (0.6.54): only visible cards count. */
 var cards=document.querySelectorAll('#rails .poster,#results .poster');
 var card=null;
 for(var i=0;i<cards.length;i++)
  if(cards[i].offsetParent!==null){card=cards[i];break;}
 if(card)return card.getAttribute('data-focus-id');
 return section==='home'?'side-home':'searchBtn';}
/* kind: 'live' | 'vod' (movies+series+videos, Home Continue
   watching) | 'movies' | 'series' | 'videos' (Recent rail inside
   each section — exact kind only, live never leaks into Videos).
   Most-recent first, one card per combined title. */
var recentItemsCache={key:'',byKind:{}};
function recentItems(kind){
 var cacheKey=catalogueIndex.version()+'|'+
  (recent||[]).map(function(r){return r.key||r.name;}).join(',');
 if(recentItemsCache.key!==cacheKey)
  recentItemsCache={key:cacheKey,byKind:{}};
 if(recentItemsCache.byKind[kind])return recentItemsCache.byKind[kind];
 var seen={},out=[];
 migrateRecent().forEach(function(r){
  var c=findChannel(recentLookupName(r.name),r.group,r.key)||
   findChannel(r.name,r.group,r.key);
  if(!c)return;
  var k=channelKind(c);
  if(kind==='live'&&k!=='live')return;
  if(kind==='vod'&&k==='live')return;
  if(kind!=='live'&&kind!=='vod'&&k!==kind)return;
  if(seen[recentKey(c)])return;
  seen[recentKey(c)]=1;
  var rm=k!=='live'?resumeMeta(c):'';
  out.push({channel:c,meta:rm||cardMeta(c),
   badge:rm?'Continue':''});});
 out=out.slice(0,14);
 recentItemsCache.byKind[kind]=out;
 return out;}
var favouriteItemsCache={key:'',items:null};
function favouriteItems(){
 var cacheKey=catalogueIndex.version()+'|'+(favourites||[]).join(',');
 if(favouriteItemsCache.key===cacheKey&&favouriteItemsCache.items)
  return favouriteItemsCache.items;
 var seen={},out=[];
 (favourites||[]).forEach(function(key){
  /* Index lookup first; full scan only as legacy-key fallback.
     Was catalogue.filter per favourite on every Home render. */
  var c=findChannel(key,null,key)||catalogue.filter(function(x){
   return channelKey(x)===key||fold(x.name)===key;})[0];
  if(c&&!seen[recentKey(c)]){seen[recentKey(c)]=1;
   out.push({channel:c,meta:cardMeta(c)});}});
 out=out.slice(0,14);
 favouriteItemsCache={key:cacheKey,items:out};
 return out;}
/* Mixed category rail: round-robin across sources so a Plex movie
   sits between playlist movies, a YouTube video between RSS/DLNA
   videos, Twitch/FAST between playlist channels. Cached per
   catalogue/prefs version — Home re-renders often, catalogue is 50k+. */
var mixedRailCache={key:'',rails:{}};
function mixedCategoryItems(kind,limit){
 var key=catalogueIndex.version()+'|'+prefsVersion+'|'+country+'|'+
  (sourceConfigs||[]).length;
 if(mixedRailCache.key!==key)mixedRailCache={key:key,rails:{}};
 if(mixedRailCache.rails[kind])return mixedRailCache.rails[kind];
 /* Kind pool only (live: chosen country), early exit once every
    expected source bucket is full — was 4 full 52k catalogue scans
    per Home rebuild (0.6.73). */
 var pool=catalogueIndex.pool?catalogueIndex.pool(kind,country):catalogue;
 var expected={playlist:1};
 (sourceConfigs||[]).forEach(function(c){expected[c.type]=1;});
 var bySource={},order=[];
 for(var pi=0;pi<pool.length;pi++){
  var c=pool[pi];
  if(channelKind(c)!==kind)continue;
  if(kind==='live'&&country!=='All'&&!c.sourceType&&
   (c.country||'OTHER')!==country)continue;
  var src=c.sourceType||'playlist';
  if(bySource[src]&&bySource[src].length>=limit)continue;
  if(!visibleChannel(c))continue;
  if(!bySource[src]){bySource[src]=[];order.push(src);}
  bySource[src].push(c);
  var full=true;
  for(var e in expected)
   if(!bySource[e]||bySource[e].length<limit){full=false;break;}
  if(full)break;}
 var out=[],round=0;
 while(out.length<limit){
  var added=false;
  for(var i=0;i<order.length&&out.length<limit;i++){
   var list=bySource[order[i]];
   if(round<list.length){out.push({channel:list[round],
    meta:cardMeta(list[round])});added=true;}}
  if(!added)break;
  round++;}
 mixedRailCache.rails[kind]=out;
 return out;}
/* Home (0.6.35) is rails only: Recent, Favourites, Continue
   Watching, Trending. No country/search/chips/grid on Home —
   browsing the full list lives in Live/Movies/Series/Search.
   Live/Movies/Series keep the flat combined grid. */
function renderHome(){
 $('results').classList.add('hidden');$('home').classList.remove('hidden');
 $('hero').classList.add('hidden');$('hero').innerHTML='';
 /* Blinded trending: backend sent only epoch tokens + counts;
    fetchTrending mapped them to local rows on this TV. Only titles
    in this catalogue can render; demo/sample never shows trending. */
 var seenTrend={},trendItems=[];
 if(source.indexOf('Demo')===0||source.indexOf('Sample')===0)trending=[];
 trending.forEach(function(t){
  if(!t.channel)return;
  var key=recentKey(t.channel);
  if(seenTrend[key]){
   var prev=seenTrend[key];prev.plays=(prev.plays||0)+(t.plays||0);
   prev.badge=KanalistoPoster.formatPlays(prev.plays)+' plays';
   return;}
  var item={channel:t.channel,meta:cardMeta(t.channel),
   plays:t.plays||0,found:true,
   badge:KanalistoPoster.formatPlays(t.plays)+' plays'};
  seenTrend[key]=item;trendItems.push(item);});
 trendItems=trendItems.slice(0,20);
 if(section==='home'){
  var homeRails=[
   ['Recent',recentItems('live')],
   ['Favourites',favouriteItems()],
   ['Continue watching',recentItems('vod')]];
  /* Unified UX (0.6.64): ONE Home, categories mixed across every
     source — playlist + Plex/Jellyfin/YouTube/Twitch/FAST/RSS/DLNA
     interleaved round-robin into Live / Movies / Series / Videos
     rails. Provenance is the card source badge only; there are no
     per-source rails or sections. Demo follows the same rails. */
  [['Live now','live'],['Movies','movies'],['Series','series'],
   ['Videos','videos']].forEach(function(def){
   var items=mixedCategoryItems(def[1],14);
   if(items.length)homeRails.push([def[0],items]);});
  homeRails.push(['Popular in your list',trendItems.slice(0,14)]);
  /* Incremental rail DOM (0.6.73): full innerHTML rebuild on every
     merge/prefs/trending tick collapsed Home height, reset scroll
     to Recent/Live and re-decoded every poster. Keep each rail's
     element; replace only rails whose signature changed, preserve
     scroll + focus, preload only the visible head of each rail. */
  var container=$('homeRails'),homeScroll=$('home').scrollTop;
  var wanted={},homeRow=0,visibleArt=[];
  homeRails.forEach(function(def){
   if(!def[1].length)return;
   var title=def[0],row=homeRow++;
   wanted[title]=1;
   var sig=row+'|'+def[1].map(function(it){
    return recentKey(it.channel)+'~'+(it.meta||'')+'~'+(it.badge||'');
   }).join(',');
   var entry=homeRailDom[title];
   if(!entry||entry.sig!==sig){
    var holder=document.createElement('div');
    holder.innerHTML=railHtml(title,def[1],row,true);
    var el=holder.firstChild;
    if(entry&&entry.el.parentNode===container)
     container.replaceChild(el,entry.el);
    else container.appendChild(el);
    entry={sig:sig,el:el};homeRailDom[title]=entry;
    visibleArt=visibleArt.concat(def[1].slice(0,8).map(
     function(it){return it.channel;}));}
   /* Keep rail order without touching unchanged rails. */
   if(container.children[row]!==entry.el)
    container.insertBefore(entry.el,container.children[row]||null);});
  Object.keys(homeRailDom).forEach(function(title){
   if(!wanted[title]){
    var el=homeRailDom[title].el;
    if(el.parentNode===container)container.removeChild(el);
    delete homeRailDom[title];}});
  if(!Object.keys(wanted).length&&!homeRailDom.__empty){
   container.innerHTML='<div class="emptyState"><h2>Nothing here yet</h2>'+
    '<p>Watch a channel and it will show up here.</p>'+
    '<button id="homeLiveBtn" class="focusable primary" '+
    'data-nav-row="hero" data-nav-order="20" '+
    'data-focus-id="homeLiveBtn">Browse Live TV</button></div>';
   homeRailDom={__empty:{sig:'empty',el:container.firstChild}};
   var hlb=$('homeLiveBtn');
   if(hlb)hlb.onclick=function(){setSection('live');};}
  else if(Object.keys(wanted).length&&homeRailDom.__empty){
   container.innerHTML='';homeRailDom={};
   renderHome();return;}
  if($('home').scrollTop!==homeScroll)$('home').scrollTop=homeScroll;
  $('recentRail').innerHTML='';recentRailCache={key:'',html:''};
  $('gridSection').classList.add('hidden');
  bindPosters($('rails'));
  if(visibleArt.length)preloadArtwork(visibleArt);
  return;}
 /* Live/Movies/Series: flat combined grid, filtered by the
    country dropdown + topic chips + Customize prefs. Movies and
    Series lead with a Recent rail of watched titles of that kind
    (0.6.40), then the latest-first grid below. */
 var win=gridWindow(),grid=filtered.slice(win.start,win.rendered);
 $('homeRails').innerHTML='';homeRailDom={};
 var emptyHtml='';
 if(isVodSection()||section==='videos'){
  /* Recent rail cached across page shifts (0.6.47) and kept in
     its own persistent container (0.6.54): a shift touches
     neither it nor the overlapping pool cards. */
  var recentKey2=section+'|'+catalogue.length+'|'+
   (recent||[]).map(function(r){return r.key||r.name;}).join(',');
  if(recentRailCache.key!==recentKey2){
   var recentVod=recentItems(section);
   recentRailCache={key:recentKey2,
    html:recentVod.length?railHtml('Recent',recentVod,0,false,isVodSection()):''};
   $('recentRail').innerHTML=recentRailCache.html;
   if(recentVod.length)
    preloadArtwork(recentVod.map(function(it){return it.channel;}));}
 }else if(recentRailCache.key!==''){
  recentRailCache={key:'',html:''};$('recentRail').innerHTML='';}
 if(!filtered.length&&section==='live'){
  emptyHtml='<div class="emptyState"><h2>Restoring your channels\u2026</h2>'+
   '<p>'+(country!=='All'?escHtml(country)+' channels are still loading from this TV.':
    'Channels are still loading from this TV.')+'</p>'+
   '<button id="emptyRefreshBtn" class="focusable primary" data-nav-row="hero" '+
   'data-nav-order="20" data-focus-id="emptyRefreshBtn">Refresh playlist</button></div>';
  if(Date.now()-(window.__emptyRestoreAt||0)>15000){
   window.__emptyRestoreAt=Date.now();
   window.setTimeout(function(){refreshCatalogueBehind();},0);}}
 if((isVodSection()||section==='videos')&&kindCounts()[section]===0){
  emptyHtml='<div class="emptyState"><h2>No '+section+
   ' in this catalogue yet</h2><p>Add a playlist or your own source '+
   '(Plex, YouTube, RSS…) from your phone.</p>'+
   '<button id="emptyRefreshBtn" class="focusable primary" data-nav-row="hero" '+
   'data-nav-order="20" data-focus-id="emptyRefreshBtn">Refresh playlist</button></div>';}
 if(emptyHtml||!grid.length){
  $('homeRails').innerHTML=emptyHtml;homeRailDom={};
  $('gridSection').classList.add('hidden');
 }else{
  $('gridSection').classList.remove('hidden');
  var title=(section==='live'?'Live TV':
    section==='movies'?'Movies':section==='series'?'Series':'Videos')+
   (win.total>grid.length?' \u00b7 '+(win.start+1).toLocaleString()+'\u2013'+
    win.rendered.toLocaleString()+' of '+win.total.toLocaleString():'');
  if($('gridTitle').textContent!==title)$('gridTitle').textContent=title;
  setSpacer($('gridTopSpacer'),Math.floor(win.start/6));
  if(ensurePools())renderPool(gridPool,win);
  updateLoadMore($('gridLoadMore'),'grid',win,40);
  setSpacer($('gridBottomSpacer'),
   Math.ceil((win.total-win.rendered)/6));}
 bindPosters($('rails'));prefetchGridArtworkSoon();
 var erb=$('emptyRefreshBtn');if(erb)erb.onclick=function(){refreshPlaylist();};}
function toggleFavourite(c){var key=channelKey(c),at=favourites.indexOf(key);
 if(at>=0)favourites.splice(at,1);else favourites.push(key);
 if(window.KanalistoSecureStore)
  KanalistoSecureStore.set('favourites',favourites);
 try{localStorage.removeItem('kanalisto.favourites');}catch(e){}
 scheduleSyncBundleUpload();
 reportState(current?'playing':'idle');}
function renderResults(){var box=$('results'),win=gridWindow();
 var empty=!filtered.length;
 $('resultsEmpty').classList.toggle('hidden',!empty);
 $('resultsPool').classList.toggle('hidden',empty);
 if(empty){
  setSpacer($('resultsTopSpacer'),0);
  setSpacer($('resultsBottomSpacer'),0);
  updateLoadMore($('resultLoadMore'),'result',
   {hasMore:false,rendered:0,total:0,start:0},30);
 }else{
  setSpacer($('resultsTopSpacer'),Math.floor(win.start/6));
  if(ensurePools())renderPool(resultsPool,win);
  updateLoadMore($('resultLoadMore'),'result',win,30);
  setSpacer($('resultsBottomSpacer'),
   Math.ceil((win.total-win.rendered)/6));}
 bindPosters(box);prefetchGridArtworkSoon();}
function inject(url,u,p){return (url||'').split('{username}').join(encodeURIComponent(u||''))
 .split('{password}').join(encodeURIComponent(p||''));}
function buildStreamUrl(c){var tpl=c.streamUrlTemplate||c.url||'';
 var url=tpl.charAt(0)==='/'?providerBase.replace(/\/$/,'')+tpl:tpl;
 if(url.indexOf('{sourceToken}')>-1){
  var cfg=(sourceConfigs||[]).filter(function(x){
   return x.id===c.sourceId;})[0];
  url=url.split('{sourceToken}').join(
   encodeURIComponent((cfg&&(cfg.token||cfg.apiKey))||''));}
 return inject(url,tvUsername,tvPassword);}
function openQualityPicker(c){
 if(!c||!c.variants||c.variants.length<2){
  $('stats').textContent='Only one quality for this channel';return;}
 qualityChannel=c;pickerMode='quality';
 scheduleSubtitlePrefetch(c);
 var vod=channelKind(c)!=='live';
 $('qualityTitle').textContent=(c.displayName||c.name)+' \u00b7 '+
  (vod?'quality / source':'quality');
 document.querySelector('#qualityPicker .hint').textContent=vod
  ?'One entry combined from every provider list. Pick a source; your choice is remembered on this TV.'
  :'Same channel combined from every group. Your choice is remembered on this TV.';
 var box=$('qualityList');box.innerHTML='';
 c.variants.forEach(function(v,i){
  var b=document.createElement('button');
  b.className='focusable qualityOption'+(i===(c.variantIndex||0)?' on':'');
  b.setAttribute('data-nav-row','quality-'+i);b.setAttribute('data-nav-order',String(80+i));
  b.setAttribute('data-focus-id','quality-'+i);
  b.innerHTML='<span class="qLabel">'+escHtml(v.qualityLabel||'SD')+'</span>'+
    '<span class="qGroup">'+escHtml(vod?cleanGenre(v.group):(v.group||''))+'</span>'+
   '<span class="qCodec">'+escHtml(v.codec||'')+
   (v.hevc?' \u00b7 may stall':'')+'</span>';
  b.onclick=function(){selectQuality(i,true);};
  box.appendChild(b);});
 $('qualityPicker').classList.remove('hidden');
 refreshNav('quality-'+(c.variantIndex||0));}
var pickerMode='quality';
function closeQualityPicker(){
 $('qualityPicker').classList.add('hidden');qualityChannel=null;
 var focus=pickerMode==='subs'?'playerSubs':'playerQuality';
 pickerMode='quality';
 if(!$('player').classList.contains('hidden'))showPlayerOverlay(focus);
 else refreshNav(homeFocusId());}
function selectQuality(i,playNow){
 if(!qualityChannel)return;
 KanalistoDisplay.selectVariant(qualityChannel,i);
 rememberQuality(qualityChannel);
 var c=qualityChannel;captureBrowseState(c);
 $('stats').textContent=(c.displayName||c.name)+' \u00b7 '+c.qualityLabel+
  ' \u2014 remembered on this TV';
 closeQualityPicker();search();
 if(playNow)play(c,true,'playerQuality');}
$('qualityClose').onclick=closeQualityPicker;
/* Series: resolve episodes via TV service get_series_info, picker
   reuses the quality dialog. Episode templates only; credentials
   stay on the TV. */
function seriesIdOf(c){
 if(c.refId)return String(c.refId);
 var m=/\/series\/\{username\}\/\{password\}\/(\d+)/.exec(c.streamUrlTemplate||'');
 return m?m[1]:'';}
var seriesContext=null;
function playEpisode(series,eps,i){
 var ep=eps[i];if(!ep)return;
 seriesContext={series:series,episodes:eps,index:i};
 play({name:(series.displayName||series.name)+' S'+ep.season+'E'+ep.episode,
  displayName:(series.displayName||series.name)+' S'+ep.season+'E'+ep.episode,
  group:series.group,kind:'series',_episode:true,
  subtitles:ep.subtitles||[],
  streamUrlTemplate:ep.streamUrlTemplate,
  logoPathTemplate:series.logoPathTemplate},true);}
function nextEpisode(){
 if(!seriesContext||!window.KanalistoPlayer)return null;
 return KanalistoPlayer.nextEpisode(seriesContext.episodes,
  seriesContext.index);}
function openEpisodePicker(c){
 pickerMode='quality';
 var id=seriesIdOf(c);
 $('qualityTitle').textContent=(c.displayName||c.name)+' \u00b7 episodes';
 var box=$('qualityList');
 box.innerHTML='<p class="status">Loading episodes…</p>';
 $('qualityPicker').classList.remove('hidden');
 refreshNav('qualityClose');
 if(!id||(!serviceAvailable()&&!window.KanalistoXtream)){
  box.innerHTML='<p class="status">Episodes unavailable — refresh playlist in Settings.</p>';
  return;}
 (serviceAvailable()?KanalistoTvService.getSeriesInfo(id)
  :KanalistoXtream.getSeriesInfo(tvCreds(),id)).then(function(result){
  var eps=(result&&result.episodes)||[];
  if(eps.some(function(ep){return ep.subtitles&&ep.subtitles.length;}))
   markSubtitlesKnown(c);
  box.innerHTML='';
  eps.slice(0,200).forEach(function(ep,i){
   var b=document.createElement('button');
   b.className='focusable qualityOption';
   b.setAttribute('data-nav-row','quality-'+i);
   b.setAttribute('data-nav-order',String(80+i));
   b.setAttribute('data-focus-id','quality-'+i);
   b.innerHTML='<span class="qLabel">S'+ep.season+' E'+ep.episode+'</span>'+
    '<span class="qGroup">'+escHtml(ep.title||'')+'</span>';
   b.onclick=function(){captureBrowseState(c);closeQualityPicker();playEpisode(c,eps,i);};
   box.appendChild(b);});
  if(eps.length){refreshNav('quality-0');
   /* Detail prefetch (0.6.51): first episode subtitles warm
      while the picker is open, before Play. */
   var ep0=eps[0];
   scheduleSubtitlePrefetch({name:(c.displayName||c.name)+
     ' S'+ep0.season+'E'+ep0.episode,group:c.group,
     kind:'series',_episode:true,subtitles:ep0.subtitles||[],
     streamUrlTemplate:ep0.streamUrlTemplate});}
 }).catch(function(e){
  box.innerHTML='<p class="status">Could not load episodes: '+
   escHtml(e.message||'error')+'</p>';});}
/* Browser Xtream fallback (Tizen parity): Samsung has no native
   JS service, so the TV web app itself calls player_api.php
   (credentials TV-only, catalogue stays on this TV, same shape as
   the LG service). Also covers webOS packages without service. */
function tvCreds(){return {providerBase:providerBase,
 username:tvUsername,password:tvPassword};}
function serviceAvailable(){return !!(window.KanalistoTvService&&
 KanalistoTvService.available());}
function browserXtreamLoad(creds,onStage){
 if(!window.KanalistoXtream)return Promise.reject(
  new Error('Xtream loader unavailable'));
 return KanalistoXtream.loadCatalogue(creds,{onStage:onStage})
 .then(function(result){
  if(result.localLogos)mergeLogos(result.localLogos);
  return result;});}
/* Refresh playlist with credentials stored on the TV (loads
   movies/series if the first load missed them). */
function refreshPlaylist(){
 var status=$('settingsStatus');
 if(!serviceAvailable()){
  if(!tvUsername){if(status)status.textContent=
   'Add your playlist on your phone first.';return;}
  if(status)status.textContent='Refreshing playlist on this TV…';
  $('stats').textContent='Refreshing playlist…';
  browserXtreamLoad(tvCreds(),function(stage,n){
   var msg=stage==='xtream_vod'?'Loading movies… '+n+' so far'
    :stage==='xtream_series'?'Loading series… '+n+' so far'
    :stage==='xtream_live'?'Loading live channels…':'Refreshing…';
   if(status)status.textContent=msg;$('stats').textContent=msg;})
  .then(function(result){
   setCatalogue(result.channels,'Your catalogue');
   localStorage.setItem('kanalisto.ready','1');
   scheduleSnapshotUpload();fetchTrending();
   var kc=kindCounts();
   var msg='Ready — '+kc.live+' live · '+kc.movies+' movies · '+kc.series+' series';
   if(result&&result.errors&&(result.errors.vod||result.errors.series))
    msg+=' — provider '+(result.errors.vod?'movies':'series')+
     ' error: '+(result.errors.vod||result.errors.series)+'.';
   if(status)status.textContent=msg;$('stats').textContent=msg;
   showView('browse',homeFocusId());})
  .catch(function(e){
   var msg='Refresh failed: '+e.message+(e.code?' (code: '+e.code+')':'');
   if(status)status.textContent=msg;$('stats').textContent=msg;});
  return;}
 if(status)status.textContent='Refreshing playlist on this TV…';
 $('stats').textContent='Refreshing playlist…';
 KanalistoTvService.refreshPlaylist({},function(st){
  var msg=st.stage==='xtream_vod'?'Loading movies… '+st.channels+' so far'
   :st.stage==='xtream_series'?'Loading series… '+st.channels+' so far'
   :st.stage==='xtream_live'?'Loading live channels…':'Refreshing…';
  if(status)status.textContent=msg;$('stats').textContent=msg;
 }).then(function(result){
  return fetchServiceCataloguePages(0,[]).then(function(rows){
   setCatalogue(rows,'Your catalogue');
   localStorage.setItem('kanalisto.ready','1');
   scheduleSnapshotUpload();fetchTrending();
   var kc=kindCounts();
   var msg='Ready — '+kc.live+' live · '+kc.movies+' movies · '+kc.series+' series';
   if(result&&result.errors&&(result.errors.vod||result.errors.series))
    msg+=' — provider '+(result.errors.vod?'movies':'series')+
     ' error: '+(result.errors.vod||result.errors.series)+
     '. Refresh again; if it stays, provider VOD is unavailable.';
   if(status)status.textContent=msg;$('stats').textContent=msg;
   showView('browse',homeFocusId());});}).catch(function(e){
  var msg='Refresh failed: '+e.message+(e.code?' (code: '+e.code+')':'');
  if(status)status.textContent=msg;$('stats').textContent=msg;});}
function play(c,explicitQuality,focusId,opts){opts=opts||{};
 if(!playerOpen()&&!browseSnapshot)captureBrowseState(c);
 if(channelKind(c)==='series'&&!c._episode){openEpisodePicker(c);return;}
 current=c;if(!c._episode)seriesContext=null;
 resetSubtitles(c);
 userPaused=false;var url=buildStreamUrl(c);reportState('playing');
 /* Recent records the catalogue title: an episode records its
    parent series, so Series Recent / Continue watching find it. */
 var recentChannel=(c._episode&&seriesContext&&seriesContext.series)
  ?seriesContext.series:c;
 var newRecentKey=recentKey(recentChannel);
 recent=[{name:recentChannel.name,group:recentChannel.group||'',
  key:newRecentKey,at:Date.now()}].concat(
  recent.filter(function(r){
   return (r.key||fold(recentLookupName(r.name)))!==newRecentKey;
  })).slice(0,60);
 recentMigratedVersion=catalogueIndex.version();
 localStorage.setItem('kanalisto.recent',JSON.stringify(recent));
 persistStartCacheSoon();
 if(shareTrending&&deviceId&&url.indexOf('example.com')===-1)
  reportTrendingPlay(recentChannel);
 $('player').classList.remove('hidden');$('playNote').textContent='Loading…';$('nowPlaying').textContent=(c.displayName||c.name)+(c.qualityLabel?' · '+c.qualityLabel:'');renderMiniBar();
 if(url.indexOf('example.com')>-1){
  $('playNote').textContent='Sample stream (example.com) — add your playlist on your phone for real playback.';}
 $('playerQualityLabel').textContent=(c.qualityLabel||'Quality')+
  (c.variants&&c.variants.length>1?' ('+c.variants.length+')':'');
 renderPlayerOverlay();
 if(c.embedUrl){showEmbed(c);return;}
 hideEmbed();
 /* Fast path restored (0.6.75): synchronous start exactly as
    pre-sources 0.6.59, when streams started super fast. The
    0.6.73 deferred rAF start + proxy-first ordering + timeout
    cuts broke IPTV; background source/snapshot work now pauses
    during playback instead of delaying the pipeline. */
 startPlayback(c,explicitQuality);
 if(channelKind(c)!=='live')autoApplySubtitles();
 if(channelKind(c)==='live'&&!opts.suppressList&&!playerMini){
  openChannelList(!opts.keepList);showPlayerOverlay();}
 else{closeChannelList();
  showPlayerOverlay(focusId||'playerPlayPause');}}
/* Playback fallback chain (0.6.34 native-only), per variant in strict
   order (all non-HEVC before HEVC unless explicitly picked): direct
   native Starfish (mediaOption) -> proxy native -> transformed native
   -> proxy/direct TS. No hls.js/MSE candidates: webOS has one hardware
   pipeline and JS transmuxing stalls it. Diagnostics are off by
   default (0.6.50): failure shows only a small playNote error; the
   full overlay appears only when enabled in Settings. */
var playAttempt=0, userPaused=false;
/* Sequential provider access (0.6.50): one provider connection at
   a time. Luna subtitles need none and go first; demux scan/
   extraction (range fetches) wait for Luna to settle empty AND
   playback to be stable, and the watchdog grants a bounded grace
   while a subtitle burst runs instead of tearing the movie down. */
var lunaSettled=false,lunaFoundTracks=false,subtitleGraceUntil=0,
 lastVideoAdvanceAt=0,lastVideoTime=-1,playbackRecovering=false,
 playbackFailed=false,pendingSubtitleTrack=null;
/* One-pipeline teardown: detach stale handlers first (load() with no
   source can error), then pause + clear src/children + load() so
   Starfish releases/rebinds before the src-swap. Every transition —
   zap, candidate change, recovery, close, re-probe — goes through
   this; never leave a second pipeline or MSE session behind. */
function teardownVideo(v){
 try{v.onerror=null;v.onended=null;v._playFail=null;
  v.onprogress=null;v.onloadeddata=null;v.onplaying=null;
  v.onloadedmetadata=null;v.oncanplay=null;v.onwaiting=null;}catch(e){}
 try{v.pause();v.removeAttribute('src');v.innerHTML='';v.load();}catch(e){}
 /* Samsung AVPlay is a second hardware pipeline: every teardown
    stops it too, so zap/candidate/close never leave it playing
    behind the HTML5 element (Tizen parity). */
 if(avplayActive&&window.KanalistoAvPlay){
  try{KanalistoAvPlay.stop();}catch(e){}}
 avplayActive=false;}
/* Playhead abstraction: HTML5 <video> on LG, AVPlay on Samsung.
   Watchdog/timeline/seek/resume/cues read through these. */
var avplayActive=false,avplayCueText='';
function engineTime(){return avplayActive&&window.KanalistoAvPlay?
 KanalistoAvPlay.currentTime():($('video').currentTime||0);}
function engineDuration(){return avplayActive&&window.KanalistoAvPlay?
 KanalistoAvPlay.duration():$('video').duration;}
function enginePaused(){return avplayActive&&window.KanalistoAvPlay?
 KanalistoAvPlay.paused():($('video').paused||$('video').ended);}
function engineReady(){return avplayActive?3:$('video').readyState;}
function streamDiag(lines){var el=$('streamDiag');if(!el)return;
 el.textContent=lines.filter(Boolean).join('\n');
 el.classList.toggle('prominent',!!showDiagnostics);
 el.classList.toggle('hidden',!el.textContent||!showDiagnostics);}
function codecGuess(cand){
 if(cand.codec)return cand.codec;
 if(/hevc|h\.?265/i.test(cand.variantName||''))return 'HEVC/H.265';
 return 'H.264 (assumed)';}
function canPlaySummary(v){
 function cp(t){try{return v.canPlayType(t)||'no';}catch(e){return 'no';}}
 return 'canPlay HLS '+cp('application/vnd.apple.mpegurl')+
  ' · TS '+cp('video/mp2t')+
  ' · HEVC '+(cp('video/mp4; codecs="hvc1.1.6.L93.B0"')||'no')+
  ' · native-only';}
function startPlayback(channel,explicitQuality){
 var v=$('video'),token=++playAttempt,idx=0,list=[];
 playbackRecovering=true;playbackFailed=false;
 lastVideoAdvanceAt=0;lastVideoTime=-1;
 /* Free the previous stream BEFORE probing/playing the next one
    (0.6.26): providers commonly allow 1 connection; the old channel
    still playing + probe + new channel = 403/reconnect loop. */
 teardownVideo(v);
 var variants=window.KanalistoPlayer
  ?KanalistoPlayer.orderVariants(channel,!!explicitQuality):[channel];
 var sample=buildStreamUrl(channel).indexOf('example.com')>-1;
 var proxyDiag='Proxy: waiting for first request';
 var probeLines=[],proxyAttemptLines=[],probeProfile=null,probeCached=false,
  probeReprobed=false,fallbackTried=false;
 var playStartedAt=Date.now(),budgetStartedAt=playStartedAt,
  probeStartedAt=0,timing={probeMs:null,
  candidateMs:null,progressMs:null,metadataMs:null,canplayMs:null,
  playingMs:null};
 function markTiming(key){if(timing[key]===null)
  timing[key]=Date.now()-playStartedAt;}
 function timingLine(){return KanalistoPlayer.formatTiming(
  Object.assign({totalMs:Date.now()-playStartedAt},timing));}
 /* Watchdog (0.6.5): recoveries counted for diagnostics; overlay
    stays clean — only a small Reconnecting note while it works. */
 var vodPlay=channelKind(channel)!=='live'||
  KanalistoPlayer.isVod(channel);
 var resumeAt=0;
 /* Resume where Continue Watching left off (0.6.47). */
 if(vodPlay){var savedResume=resumeStore[resumeKeyFor(channel)];
  if(savedResume&&savedResume.pos>30)resumeAt=savedResume.pos;}
 var recoveries=0,lastRecovery='',recovering=false,watchdogTimer=null,
  wdLastTime=-1,wdLastAdvanceAt=0,wdBufferingSince=0,wdStableSince=0;
 function stopWatchdog(){if(watchdogTimer){window.clearInterval(watchdogTimer);
  watchdogTimer=null;}}
 function seekLiveEdge(){
  try{
   if(v.duration!==Infinity)return; /* VOD: never jump */
   if(v.seekable&&v.seekable.length){
    var end=v.seekable.end(v.seekable.length-1);
    if(isFinite(end)&&end-v.currentTime>10)
     v.currentTime=Math.max(0,end-3);}
  }catch(e){}}
 function startWatchdog(cand,recover,onStable){
  stopWatchdog();
  wdLastTime=engineTime();wdLastAdvanceAt=Date.now();
  wdBufferingSince=0;wdStableSince=0;
  watchdogTimer=window.setInterval(function(){
   if(token!==playAttempt){stopWatchdog();return;}
   var now=Date.now();
   if(userPaused){wdLastAdvanceAt=now;wdBufferingSince=0;
    wdLastTime=v.currentTime;return;}
   if(engineTime()>wdLastTime+0.25){
    wdLastTime=engineTime();wdLastAdvanceAt=now;
    lastVideoAdvanceAt=now;lastVideoTime=engineTime();
    if(engineReady()>=3)wdBufferingSince=0;
    if(!wdStableSince)wdStableSince=now;
    if(now-wdStableSince>60000){wdStableSince=now;onStable();}
   }else{
    wdStableSince=0;
    if(engineReady()<3&&!wdBufferingSince)wdBufferingSince=now;}
   var reason=KanalistoPlayer.stallReason({userPaused:userPaused,
    recovering:recovering,ended:!avplayActive&&v.ended,error:!avplayActive&&!!v.error,
    paused:userPaused,vod:vodPlay,bufferingSince:wdBufferingSince,
    subtitleGraceUntil:subtitleGraceUntil,
    lastAdvanceAt:wdLastAdvanceAt},now);
   if(reason)recover(reason);
  },1000);}
 function diag(cand,extra){
  if(!showDiagnostics)return; /* no DOM/canPlay work while loading */
  /* Debug/Timing hidden by default (0.6.50): shown only when
     diagnostics are enabled in Settings, never auto-forced on
     failure — that overlay covered the picture. */
  streamDiag([
   'Kanalisto stream diagnostics',
   timingLine(),
   'Channel: '+(channel.displayName||channel.name)+
    ' · '+(cand.qualityLabel||'SD')+' · '+(cand.group||''),
   'Attempt '+idx+'/'+list.length+': '+cand.label,
   'Candidate: '+(cand.proxy?'proxy':'direct')+' · '+
    (cand.engine||'native')+' · variant '+(cand.variantKey||''),
   'Codec: '+codecGuess(cand)+' · '+canPlaySummary(v),
   'Video: readyState '+v.readyState+' networkState '+v.networkState+
    (v.videoWidth?' · '+v.videoWidth+'x'+v.videoHeight:''),
   cand.proxy?proxyDiag:'',
   v.error?'Media error: '+v.error.code+
    (v.error.message?' '+v.error.message:''):'',
   'Watchdog recoveries: '+recoveries+
    (lastRecovery?' \u00b7 last: '+lastRecovery:''),
   extra||''
  ].concat(probeLines).concat(proxyAttemptLines));}
 function pollProxy(cand){
  if(!showDiagnostics||!cand.proxy||!window.KanalistoTvService)return null;
  function tick(){
   KanalistoTvService.getStreamDiagnostics().then(function(d){
    if(token!==playAttempt)return;
    proxyDiag=KanalistoPlayer.formatProxyDiag(d);
    proxyAttemptLines=KanalistoPlayer.formatProxyAttempts(d.attempts);
    diag(cand,'Buffering…');}).catch(function(){});}
  tick();
  return window.setInterval(tick,1000);}
 function attempt(){
  if(token!==playAttempt)return;
  stopWatchdog();recovering=false;playbackRecovering=false;
  timing.candidateMs=Date.now()-playStartedAt;
  /* Start budget (0.6.38): never grind through candidates for
     ~60s. Past budget, stop THIS chain — but never skip the
     rescue chains (0.6.75): a slow first chain burned the budget
     and the old !overBudget gate then failed every channel with
     no re-probe. Re-probe once, then the full fallback chain,
     each with a fresh budget. Streams must not fail. */
  var overBudget=idx>0&&Date.now()-budgetStartedAt>
   KanalistoPlayer.startBudget(vodPlay);
  if(idx>=list.length||overBudget){
   if(probeProfile&&!probeReprobed&&
      window.KanalistoTvService&&KanalistoTvService.probeStream){
    /* Cached OR fresh winner failed every candidate: invalidate it
       (force re-probe clears the service cache; drop the app-side
       local copy too or the next play reuses the poisoned winner)
       and try once more. Stop the dead stream first so the probe
       gets the provider connection. */
    probeReprobed=true;probeCached=false;
    try{localStorage.removeItem(localProfileKey());}catch(e){}
    budgetStartedAt=Date.now();
    teardownVideo(v);
    diag(list[list.length-1]||{qualityLabel:'',group:'',label:'probe'},
     'Cached provider profile failed — re-probing…');
    startWithProbe(true);return;}
   if(probeProfile&&!fallbackTried){
    /* Profile chain AND re-probe failed: the profile itself is
       the problem. Full fallback chain (proxy/direct HLS+TS,
       every variant) before ever showing Playback failed. */
    fallbackTried=true;probeProfile=null;
    budgetStartedAt=Date.now();
    teardownVideo(v);
    diag(list[list.length-1]||{qualityLabel:'',group:'',label:'fallback'},
     'Provider profile failed — trying full fallback chain…');
    buildAndPlay(null);return;}
   var last=list[list.length-1]||{qualityLabel:'',group:''};
   diag(last,'All attempts failed. '+proxyDiag+
    ' Check connection limit / channel in another player.');
   $('playNote').textContent='Playback failed \u2014 try another source';
   playbackFailed=true;playbackRecovering=false;
   reportState('stopped');return;}
  var cand=list[idx++],settled=false,started=false,consecutive=0,
   recoveryStartedAt=0;
  var pollTimer=null,timer=null,recoverTimer=null;
  function done(){settled=true;if(timer)window.clearTimeout(timer);
   if(pollTimer)window.clearInterval(pollTimer);}
  function refreshProxy(){
   if(!cand.proxy||!cand.upstream||!window.KanalistoTvService||
      !KanalistoTvService.available())return Promise.resolve(null);
   return prep(cand.upstream,cand.profile||null)
    .catch(function(){return null;});}
  /* Mid-stream death: reload the same variant/proxy (fresh proxy
     session for the same upstream) with exponential backoff; after
     MAX_RECOVERIES give up on this variant, try the next one. */
  var coverTimer=null,coverDelayTimer=null,snapTimer=null,lastSnapAt=0;
  function showCover(){
   /* Poster always under freeze (z1<z2, both inside player above
      video): even if canvas capture is black/blocked on Starfish,
      the channel artwork + Reconnecting shows, never bare black. */
   try{
    $('playerPosterTitle').textContent=channel.displayName||channel.name||'';
    var logo=window.KanalistoPoster?KanalistoPoster.logoUrl(channel,posterOpts()):'';
    var pi=$('playerPosterImg');
    if(logo&&pi.getAttribute('src')!==logo)pi.src=logo;
    pi.classList.toggle('hidden',!logo);
    $('playerPoster').classList.remove('hidden');
    if($('freezeFrame').getAttribute('src'))
     $('freezeFrame').classList.remove('hidden');
   }catch(e){}}
  function hideCoverSoon(){
   /* onplaying fires before frames actually paint; keep cover until
      playback has advanced, else the gap is a black flash. */
   if(coverTimer)window.clearTimeout(coverTimer);
   var t0=engineTime();
   coverTimer=window.setTimeout(function(){
    if(token!==playAttempt)return;
    if(engineTime()>t0+0.5&&engineReady()>=3){
     $('freezeFrame').classList.add('hidden');
     $('playerPoster').classList.add('hidden');}
    else hideCoverSoon();},1200);}
  function snapshot(){
   /* Capture while playing (not after black): validate luminance so
      a protected/black canvas never replaces a good frame. */
   try{
    if(avplayActive)return; /* no canvas capture from AVPlay plane */
    if(!v.videoWidth||v.readyState<3||v.paused)return;
    if(Date.now()-lastSnapAt<15000)return;
    var c=document.createElement('canvas');
    c.width=Math.min(480,v.videoWidth);
    c.height=Math.round(c.width*v.videoHeight/v.videoWidth);
    var ctx=c.getContext('2d');ctx.drawImage(v,0,0,c.width,c.height);
    var d=ctx.getImageData(0,0,Math.min(64,c.width),Math.min(36,c.height)).data,sum=0;
    for(var i=0;i<d.length;i+=16)sum+=d[i]+d[i+1]+d[i+2];
    if(sum/(d.length/16)<24)return; /* black frame: keep old/poster */
    lastSnapAt=Date.now();
    $('freezeFrame').src=c.toDataURL('image/jpeg',0.55);
   }catch(e){}}
  function freezeFrame(){snapshot();showCover();}
  function recover(reason){
   if(userPaused||recovering||token!==playAttempt)return;
   /* Subtitle burst in flight: do not tear down mid-burst (0.6.50).
      Watchdog re-fires after the bounded grace if still stalled. */
   if(Date.now()<subtitleGraceUntil&&reason!=='ended')return;
   /* Playing + advancing: a media-error flag alone never tears
      down the pipeline (0.6.47). Soft nudge only. */
   if(started&&Date.now()-wdLastAdvanceAt<5000&&
      reason.indexOf('media error')===0){
    wdBufferingSince=0;
    if(avplayActive&&window.KanalistoAvPlay)KanalistoAvPlay.resume();
    else{var pr0=v.play();if(pr0&&pr0.catch)pr0.catch(function(){});}
    return;}
   /* VOD recovery must resume where it stopped: reloading a movie
      from 0 re-buffers and loops Reconnecting (0.6.24). */
   if(vodPlay&&isFinite(engineTime())&&engineTime()>5)
    resumeAt=engineTime();
   freezeFrame();
   if(!recoveryStartedAt)recoveryStartedAt=Date.now();
   var action=KanalistoPlayer.recoveryAction({vod:vodPlay,
    started:started,consecutive:consecutive,reason:reason});
   /* Recovery budget: 45s of recovering on one candidate is
      enough — move to the proxy/next candidate instead of
      grinding past two minutes. */
   if(action==='reload'&&Date.now()-recoveryStartedAt>45000)
    action='next-candidate';
   if(action==='soft'){
    /* Seamless first: play in place, no reload/black/seek.
       Watchdog re-fires if still frozen, then next candidate. */
    consecutive++;recoveries++;lastRecovery=reason+' soft';
    diag(cand,'Stalled ('+reason+') — seamless resume');
    if(avplayActive&&window.KanalistoAvPlay)KanalistoAvPlay.resume();
    else{var pr=v.play();if(pr&&pr.catch)pr.catch(function(){});}
    wdLastAdvanceAt=Date.now();wdBufferingSince=0;
    return;}
   if(action==='next-candidate'){
    /* 0.6.26: never reload the same live candidate (that was the
       Reconnecting loop) and never skip the channel's remaining
       candidates. Direct -> proxy -> next quality, native only. */
    recoveries++;lastRecovery=reason+' next candidate';
    diag(cand,'Stalled ('+reason+') — trying next candidate');
    if(!sample)$('playNote').textContent='Reconnecting…';
    stopWatchdog();teardownVideo(v);playbackRecovering=true;
    /* Release delay: let the provider session actually close
       before the next candidate opens its connection. */
    window.setTimeout(function(){if(token===playAttempt)attempt();},
     KanalistoPlayer.candidateReleaseDelay(vodPlay,started));
    return;}
   /* VOD reload with resume position. */
   consecutive++;recoveries++;recovering=true;playbackRecovering=true;
   lastRecovery=reason+' #'+consecutive;
   var delay=Math.max(KanalistoPlayer.backoffDelay(consecutive),
    KanalistoPlayer.candidateReleaseDelay(vodPlay,started));
   diag(cand,'Stalled ('+reason+') \u2014 reconnecting in '+
    (delay/1000)+'s (recovery '+recoveries+')');
   if(!sample)$('playNote').textContent='Reconnecting…';
   stopWatchdog();teardownVideo(v);
   recoverTimer=window.setTimeout(function(){
    if(token!==playAttempt||userPaused){recovering=false;
     playbackRecovering=false;return;}
    refreshProxy().then(function(fresh){
     if(token!==playAttempt){recovering=false;
      playbackRecovering=false;return;}
     if(fresh)cand.url=fresh;
     recovering=false;playbackRecovering=false;load(true);});
   },delay);}
  function fail(reason){
   if(userPaused){done();return;}
   if(token!==playAttempt)return;
   if(started){recover(reason||'media error');return;}
   if(settled)return;done();teardownVideo(v);
   diag(cand,'Failed: '+(reason||'media error')+' — trying next');
   if(cand.proxy&&window.KanalistoTvService){
    /* Fire-and-forget: awaiting diagnostics added seconds between
       candidates. Next candidate starts now. */
    KanalistoTvService.getStreamDiagnostics().then(function(d){
     proxyDiag=KanalistoPlayer.formatProxyDiag(d);
     proxyAttemptLines=KanalistoPlayer.formatProxyAttempts(d.attempts);
    }).catch(function(){});}
   playbackRecovering=true;
   window.setTimeout(function(){if(token===playAttempt)attempt();},
    KanalistoPlayer.candidateReleaseDelay(vodPlay,started));}
  v._playFail=fail;
  v.onended=function(){if(started&&v.duration===Infinity)
   recover('ended');};
  function load(isRecovery){
  /* Teardown BEFORE attaching this candidate's handlers: teardown
     detaches stale handlers, so anything set before it would be lost. */
  teardownVideo(v);
  if(cand.proxy&&!cand.url){
   /* Lazy proxy: direct candidates start immediately; proxy URL
      is only prepared if this candidate is actually reached. */
   prep(cand.upstream,cand.profile||null).then(function(u){
    if(token!==playAttempt)return;
    if(!u){fail('proxy unavailable');return;}
    cand.url=u;load(isRecovery);}).catch(function(){fail('proxy unavailable');});
   return;}
  settled=false;
  pollTimer=pollProxy(cand);
  /* Fast start: silent candidate fails in 6s live/10s VOD; if
     metadata/bytes arrive, extend once so buffering isn't blocked. */
  var startAt=Date.now(),progressSeen=false;
  function armStartTimer(){
   if(timer)window.clearTimeout(timer);
   var limit=KanalistoPlayer.startTimeout(vodPlay,progressSeen,cand.proxy);
   timer=window.setTimeout(function(){
    fail('timed out after '+(limit/1000)+'s');},
    Math.max(500,startAt+limit-Date.now()));}
  armStartTimer();
  function noteProgress(){markTiming('progressMs');
   if(!progressSeen){progressSeen=true;armStartTimer();}}
  v.onprogress=v.onloadeddata=noteProgress;
  v.onplaying=function(){if(token!==playAttempt)return;done();
   markTiming('playingMs');
   started=true;playbackRecovering=false;playbackFailed=false;
   lastVideoAdvanceAt=Date.now();lastVideoTime=engineTime();if(coverDelayTimer){window.clearTimeout(coverDelayTimer);
    coverDelayTimer=null;}hideCoverSoon();snapshot();
   if(snapTimer)window.clearInterval(snapTimer);
   snapTimer=window.setInterval(snapshot,15000);
   diag(cand,'Playing');
   if(!showDiagnostics)window.setTimeout(function(){
    if(token===playAttempt&&timing.playingMs!==null)
     $('streamDiag').classList.add('hidden');},5000);
   if(!sample)$('playNote').textContent='';
   reportState('playing');
   startWatchdog(cand,recover,function(){consecutive=0;
    recoveryStartedAt=0;});};
  v.onloadedmetadata=function(){markTiming('metadataMs');noteProgress();
   if(vodPlay&&resumeAt>5&&Math.abs(v.currentTime-resumeAt)>2){
    try{v.currentTime=resumeAt;}catch(e){}}};
  v.oncanplay=function(){markTiming('canplayMs');noteProgress();
   if(isRecovery&&!vodPlay)seekLiveEdge();
   else if(vodPlay&&resumeAt>5&&Math.abs(v.currentTime-resumeAt)>2){
    try{v.currentTime=resumeAt;}catch(e){}}};
  v.onwaiting=function(){if(token!==playAttempt)return;
   /* Brief segment-boundary buffering must not flash the poster
      cover (0.6.21: Reconnecting showed constantly). Only a
      sustained stall (>2.5s) earns the cover; watchdog/recovery
      still shows it immediately via freezeFrame in recover(). */
   if(started&&!coverDelayTimer)coverDelayTimer=window.setTimeout(function(){
    coverDelayTimer=null;
    if(token===playAttempt&&v.readyState<3)freezeFrame();},vodPlay?10000:2500);
   if(started&&!wdBufferingSince)wdBufferingSince=Date.now();
   diag(cand,'Buffering…');};
  if(!sample)$('playNote').textContent=
   isRecovery?'Reconnecting…':'Loading…';
  diag(cand,isRecovery?'Reconnecting…':'Connecting…');
  if(isRecovery||started)showCover();
  if(cand.engine==='avplay'&&window.KanalistoAvPlay){
   /* Samsung AVPlay candidate (Tizen parity): hardware pipeline,
      embedded TEXT/AUDIO tracks, buffering callbacks. HTML5
      candidates remain as fallback in the same chain. */
   avplayActive=true;avplayCueText='';
   v._playFail=fail;
   KanalistoAvPlay.play(cand.url,{
    onPlaying:function(){if(token!==playAttempt)return;
     if(vodPlay&&resumeAt>5&&Math.abs(engineTime()-resumeAt)>2)
      KanalistoAvPlay.seekTo(resumeAt);
     if(v.onplaying)v.onplaying();
     mergeAvPlayTracks();autoApplySubtitles();},
    onError:function(msg){fail(msg||'AVPlay error');},
    onEnded:function(){if(!started)return;
     if(vodPlay){var n=nextEpisode();
      if(n){playEpisode(seriesContext.series,seriesContext.episodes,n.index);return;}
      showPlayerOverlay('playerPlayPause');}
     else recover('ended');},
    onBuffering:function(b){if(token!==playAttempt)return;
     if(b){noteProgress();diag(cand,'Buffering…');}},
    onTime:function(){if(token!==playAttempt)return;
     lastVideoTime=engineTime();lastVideoAdvanceAt=Date.now();
     updateSubtitleCue();saveResumePosition(false);
     if(playerOpen())renderPlayerOverlay();},
    onSubtitleText:function(text){avplayCueText=text||'';
     updateSubtitleCue();}
   }).catch(function(e){fail(e&&e.message?e.message:'AVPlay failed');});
   return;}
  /* Src-swap on the one pipeline (torn down at load entry): append
     the native source (mediaOption type), load(), play(). */
  v._playFail=fail;
  v.onerror=function(){if(v._playFail)
   v._playFail(v.error?'media error '+v.error.code:'media error');};
  v.onended=function(){if(started&&v.duration===Infinity)
   recover('ended');};
  var src=document.createElement('source');src.src=cand.url;
  src.type=cand.type||KanalistoPlayer.sourceType(cand.url,vodPlay);
  v.appendChild(src);v.load();
  var pr=v.play();
  if(pr&&pr.catch)pr.catch(function(e){
   fail(e&&e.name?e.name:'play rejected');});}
  load(false);}
 function meta(variant){return {qualityLabel:variant.qualityLabel,
  group:variant.group,codec:variant.codec,hevc:variant.hevc,
  variantName:variant.name,
  variantKey:(variant.name||'')+'|'+(variant.qualityLabel||'')+'|'+
   (variant.group||'')};}
 function directCandidates(variant){
  var out=[];
  if(window.KanalistoAvPlay&&KanalistoAvPlay.available()){
   KanalistoStreamUrl.candidates(buildStreamUrl(variant)).forEach(function(c){
    out.push(Object.assign({},meta(variant),{url:c.url,upstream:c.url,
     engine:'avplay',type:'',label:'AVPlay '+c.label}));});}
  KanalistoStreamUrl.candidates(buildStreamUrl(variant)).forEach(function(c){
   var m=meta(variant);
   if(KanalistoPlayer.isHls(c.url)){
    out.push(Object.assign({},m,{url:c.url,upstream:c.url,engine:'native',
     type:KanalistoPlayer.sourceType(c.url),label:'direct HLS native'}));
   }else{
    out.push(Object.assign({},m,{url:c.url,upstream:c.url,engine:'native',
     type:KanalistoPlayer.sourceType(c.url,vodPlay),
     label:'direct '+c.label+' native'}));
   }});
  return out;}
 if(sample||!window.KanalistoTvService||!KanalistoTvService.available()){
  variants.forEach(function(variant){
   list=list.concat(directCandidates(variant));});
  attempt();return;}
 /* Movies/episodes probe too (0.6.7), with their own cached VOD
    profile (scheme/UA/container ext) — never the live profile. */
 /* Probe provider stream access first (0.6.5): user_info +
    variant/UA/header combos in the TV service, winner cached per
    provider. With a profile, play only that combo (direct native ->
    proxy native -> transformed direct). Without one, fall back to the full chain
    per variant: direct HLS -> proxy HLS native -> proxy TS ->
    direct TS/bare. Probe + proxy attempt lists stay on the overlay. */
 function prep(url,profile){return url?KanalistoTvService.prepareStream(url,profile)
  .then(function(r){return r&&r.proxyUrl?r.proxyUrl:null;})
  :Promise.resolve(null);}
 function profileCandidates(variant,profile){
  var m=meta(variant),rawUrl=buildStreamUrl(variant);
  var url=KanalistoPlayer.transformStreamUrl(rawUrl,profile,
   channelKind(channel)==='movies'?'movie':
   channelKind(channel)==='series'?'series':'live');
  var isPlaylist=profile.kind==='playlist'||KanalistoPlayer.isHls(url);
  var label='probe '+(profile.ext||'no-ext')+' UA '+profile.uaId;
  function direct(u,lab){return Object.assign({},m,{url:u,upstream:u,
   profile:profile,engine:'native',
   type:isPlaylist?KanalistoPlayer.sourceType('x.m3u8')
    :KanalistoPlayer.sourceType(u,vodPlay),label:lab});}
  function proxy(lab,engine){return Object.assign({},m,{url:'',
   upstream:url,profile:profile,engine:engine||'native',proxy:true,
   type:isPlaylist?KanalistoPlayer.sourceType('x.m3u8')
    :KanalistoPlayer.sourceType(url,vodPlay),label:lab});}
  var out=[];
  if(!isPlaylist){
   /* Proxy file first (0.6.52): only the TV-local proxy sends the
     probe-winning UA/referer headers, buffers read-ahead and
     Range-resumes provider drops mid-movie. Direct ignores those
     headers and was the candidate that kept stopping. */
   out.push(proxy('proxy file native ('+label+')'));
   out.push(direct(url,'direct file native ('+label+')'));
   if(url!==rawUrl)out.push(direct(rawUrl,'direct file native (original)'));
   return out;}
  /* Direct first (restored 0.6.75): the pre-YouTube fast path.
     Proxy-first (0.6.75) made every channel wait on playlist+
     segment fetching through the service. */
  out.push(direct(url,'direct native ('+label+')'));
  out.push(proxy('proxy native ('+label+')'));
  if(url!==rawUrl)out.push(direct(rawUrl,'direct original native ('+label+')'));
  return out;}
 function fallbackCandidates(variant){
  var m=meta(variant),out=[];
  if(channelKind(channel)!=='live'){
   KanalistoPlayer.fileUrlVariants(buildStreamUrl(variant))
    .slice(0,3).forEach(function(fv){
     /* Proxy first (0.6.52): headers/buffering/Range-resume. */
     out.push(Object.assign({},m,{url:'',upstream:fv.url,
      engine:'native',proxy:true,
      type:KanalistoPlayer.sourceType(fv.url,true),
      label:'proxy file native ('+fv.scheme+' '+fv.ext+')'}));
     out.push(Object.assign({},m,{url:fv.url,upstream:fv.url,
      engine:'native',type:KanalistoPlayer.sourceType(fv.url,true),
      label:'direct file native ('+fv.scheme+' '+fv.ext+')'}));});
   return out;}
  var direct=directCandidates(variant);
  var cand=KanalistoStreamUrl.candidates(buildStreamUrl(variant));
  var hlsUrl=(cand[0]||{}).url,tsUrl=(cand[1]||{}).url;
  out=out.concat(direct.filter(function(c){
   return KanalistoPlayer.isHls(c.url)&&c.engine==='native';}));
  if(hlsUrl)out.push(Object.assign({},m,{url:'',upstream:hlsUrl,
   engine:'native',proxy:true,type:KanalistoPlayer.sourceType('x.m3u8'),
   label:'proxy HLS native'}));
  out=out.concat(direct.filter(function(c){
   return !KanalistoPlayer.isHls(c.url);}));
  if(tsUrl)out.push(Object.assign({},m,{url:'',upstream:tsUrl,
   engine:'native',proxy:true,type:KanalistoPlayer.sourceType(tsUrl),
   label:'proxy TS native'}));
  return out;}
 function buildAndPlay(profile){
  /* Synchronous, no network: first candidate (direct) plays now.
     Interleave variants so a dead source doesn't burn every
     engine timeout before the next quality/source is tried. */
  var perVariant=variants.map(function(variant){
   return profile?profileCandidates(variant,profile)
    :fallbackCandidates(variant);});
  /* Interleaved order restored (0.6.75, pre-sources fast path):
     first candidate of every variant, then second, etc. */
  var seen={},ordered=[],max=0;
  perVariant.forEach(function(c){max=Math.max(max,c.length);});
  for(var i=0;i<max;i++)perVariant.forEach(function(cands){
   var c=cands[i];if(!c)return;
   var key=c.engine+'|'+(c.proxy?'proxy|':'')+(c.url||c.upstream);
   if(seen[key])return;seen[key]=1;ordered.push(c);});
  list=ordered.slice(0,vodPlay?8:12);idx=0;attempt();}
 function localProfileKey(){
  var u=buildStreamUrl(variants[0]||channel),host='';
  try{host=new URL(u).host;}catch(e){}
  var h=0;for(var i=0;i<host.length;i++)h=((h<<5)-h+host.charCodeAt(i))|0;
  return 'kanalisto.profile.'+(vodPlay?'vod':'live')+'.'+(h>>>0);}
 function readLocalProfile(){
  try{var r=JSON.parse(localStorage.getItem(localProfileKey())||'null');
   if(r&&r.profile&&Date.now()-r.at<2592000000)return r.profile;}catch(e){}
  return null;}
 function saveLocalProfile(profile){
  if(!profile)return;
  try{var copy=Object.assign({},profile);delete copy.userInfo;
   localStorage.setItem(localProfileKey(),
    JSON.stringify({profile:copy,at:Date.now()}));}catch(e){}}
 function startWithProbe(force){
  var probeCand=Object.assign({},meta(variants[0]||channel),
   {label:'provider probe',proxy:false});
  if(!force){
   var local=readLocalProfile();
   if(local){probeProfile=local;probeCached=true;
    probeLines=['Probe winner (local cache): '+local.scheme+' '+
     (local.ext||'no-ext')+' · UA '+local.uaId];
    buildAndPlay(local);return;}}
  probeStartedAt=Date.now();
  diag(probeCand,force?'Re-probing provider stream access…'
   :'Probing provider stream access (variants/UA/headers)…');
  if(!sample)$('playNote').textContent='Loading…';
  KanalistoTvService.probeStream(buildStreamUrl(variants[0]||channel),force,
   channelKind(channel)==='movies'?'movie':
   channelKind(channel)==='series'?'series':'live')
   .then(function(result){
    timing.probeMs=Date.now()-probeStartedAt;
    if(token!==playAttempt)return;
    if(!result){buildAndPlay(null);return;}
    probeProfile=result.profile||null;saveLocalProfile(probeProfile);
    probeCached=!!result.cached;
    probeLines=[KanalistoPlayer.formatUserInfo(result.userInfo)].concat(
     KanalistoPlayer.formatProbeAttempts(result.attempts,
      result.profile,result.cached));
    diag(probeCand,probeProfile?'Provider profile found — playing…'
     :'No working combo — trying full fallback chain…');
    /* Fresh probe just held a stream connection; give a
       max_connections=1 provider a beat to release it before the
       player opens its own (cached profile: play immediately). */
    if(result.cached)buildAndPlay(probeProfile);
    else window.setTimeout(function(){
     if(token===playAttempt)buildAndPlay(probeProfile);},250);
   }).catch(function(){timing.probeMs=Date.now()-probeStartedAt;
    if(token===playAttempt)buildAndPlay(null);});}
 startWithProbe(false);}
/* ---- Player overlay (0.6.5): icon buttons, no bottom bar. Shows on
   any key, Magic Remote move/click; auto-hides after 4s of playback.
   Stays visible while paused, loading, failed, or picker is open. ---- */
var overlayTimer=null,overlayVisible=false;
function playerOpen(){return !$('player').classList.contains('hidden');}
function playerFullscreen(){return playerOpen()&&!playerMini;}
/* Mini player / PiP (0.6.92): Back or Browse shrinks the stream to
   the corner instead of stopping it, so Jorge can navigate the app
   and sync content from the phone while it keeps playing. Stop is
   the mini X / remote Stop key / phone stop. Sync work that is
   deferred during fullscreen (protect the stream, requirement 1)
   flushes in mini: the user explicitly chose to browse/sync, and
   the work is chunked/yielding. */
function renderMiniBar(){
 var t=$('miniTitle');if(!t)return;
 t.textContent=$('nowPlaying').textContent||'';
 var paused=typeof enginePaused==='function'&&enginePaused();
 var pp=$('miniPlayPause');
 if(pp){pp.setAttribute('aria-label',paused?'Play':'Pause');
  var ip=$('miniIconPause'),il=$('miniIconPlay');
  if(ip)ip.classList.toggle('hidden',paused);
  if(il)il.classList.toggle('hidden',!paused);}}
function setAvPlayRect(mini){
 if(typeof avplayActive!=='undefined'&&avplayActive&&
    window.KanalistoAvPlay&&KanalistoAvPlay.setDisplayRect)
  try{if(mini)KanalistoAvPlay.setDisplayRect(1324,729,560,315);
   else KanalistoAvPlay.setDisplayRect(0,0,1920,1080);}catch(e){}}
function flushPendingSync(){
 window.setTimeout(function(){
  if(snapshotPending){snapshotPending=false;scheduleSnapshotUpload();}
  if(sourcesRefreshPending){sourcesRefreshPending=false;
   refreshSources();}},300);}
function minimizePlayer(){
 if(!playerFullscreen())return;
 var focusId=browseSnapshot&&browseSnapshot.focusId;
 browseSnapshot=null;playerMini=true;
 closeChannelList();hidePlayerOverlay();
 $('player').classList.add('mini');
 document.body.classList.add('miniPlaying');
 setAvPlayRect(true);renderMiniBar();flushPendingSync();
 /* 0.6.98: D-pad down into the mini row lands on Maximize first,
    not whichever small control was remembered last. */
 if(nav.remember)nav.remember('mini','miniMaximize');
 refreshNav(focusId||homeFocusId());}
function expandPlayer(){
 if(!playerOpen()||!playerMini)return;
 playerMini=false;
 $('player').classList.remove('mini');
 document.body.classList.remove('miniPlaying');
 setAvPlayRect(false);showPlayerOverlay('playerPlayPause');}
function isFavourite(c){return !!c&&(favourites.indexOf(channelKey(c))>=0||
 favourites.indexOf(fold(c.name))>=0);}
function isVodCurrent(){
 return !!(current&&window.KanalistoPlayer&&
  KanalistoPlayer.isVod(current));}
/* Subtitles (0.6.39): embedded textTracks + external sidecars from
   the provider (movie get_vod_info / episode info, fetched and
   SRT->WebVTT converted by the TV service). Picker lists Off +
   every track, PT first then EN; the stored preference (default
   PT, EN fallback) auto-applies when tracks appear. */
var externalSubs=[],activeSubKey='',subBlobUrl='',externalVtt={},subsScanning=false;
var activeSubTrack=null,subtitlePartial=false,subtitleLoading=false,subtitleReloadAt=0,lastLunaMediaId='',lunaDiscoveryMediaId='';
var subtitleDiag={source:'none',label:'',tracks:0,cues:0,first:null,
 last:null,scan:'idle',error:''},subtitleTestUntil=0,subtitleTestText='';
/* Own cue renderer (0.6.46): detected English reported showing
   but Starfish painted nothing. We draw cues in #subtitleCue
   for every source; native tracks stay hidden (cues readable,
   no double render if a firmware does paint them). */
var subtitleCues=[],subtitleTimer=null,subtitleShown='';
function stopSubtitleRenderer(){
 if(subtitleTimer){window.clearInterval(subtitleTimer);subtitleTimer=null;}
 subtitleCues=[];subtitleShown='';subtitleTestUntil=0;subtitleTestText='';
 var el=$('subtitleCue');if(el){el.textContent='';
  el.classList.add('hidden');}}
/* Sequential gate (0.6.50): demux/sidecar network work only when
   Luna settled empty and playback is stable/paused/failed. */
/* Persistent cue cache, app side (0.6.50): last extracted VTT per
   track in localStorage (capped), so reopening a movie paints
   subtitles instantly with no provider request. Service keeps
   the authoritative cue cache; this is the fast paint layer. */
function cachedVttFor(key){
 if(externalVtt[key])return externalVtt[key];
 try{var raw=localStorage.getItem('kanalisto.subVtt.'+
   encodeURIComponent(key).slice(0,180));
  if(raw&&raw.indexOf('-->')>=0){externalVtt[key]=raw;return raw;}}
 catch(e){}
 return null;}
function persistVtt(key,vtt){
 if(!vtt||vtt.indexOf('-->')<0||vtt.length>400000)return;
 try{localStorage.setItem('kanalisto.subVtt.'+
   encodeURIComponent(key).slice(0,180),vtt);}catch(e){}}
/* Immediate subtitles (0.6.51): focus/detail prefetch. The old
   path waited for Luna, then stable playback, then scan, then
   extraction — minutes after Play. Now dwelling 300ms on a VOD
   card (or opening quality/episodes) runs scan + preferred-track
   extraction while browsing, when no stream owns the provider
   connection. Single-flight + latest-only queue so D-pad browsing
   cannot flood the provider; results land in the service cue
   cache + app VTT cache, so Play paints cues on the first frame.
   Luna still selects instantly in parallel and takes over. */
var subtitlePrefetch={},subtitlePrefetchTimer=null,
 subtitlePrefetchActive=null,subtitlePrefetchQueued=null;
function subtitleTemplateFor(c){
 var variant=(c&&c.variants&&c.variants[c.variantIndex||0])||c;
 return (variant&&variant.streamUrlTemplate)||
  (c&&c.streamUrlTemplate)||'';}
function subtitleRefFor(c){
 if(!c||channelKind(c)!=='movies')return '';
 return c.refId||((/\/movie\/\{username\}\/\{password\}\/(\d+)/
  .exec(subtitleTemplateFor(c)))||[])[1]||'';}
function subtitlePrefetchKey(c){
 var tpl=subtitleTemplateFor(c),ref=subtitleRefFor(c);
 return tpl||ref?tpl+'|'+ref:'';}
function subtitlePrefetchEligible(c){
 if(!c||playerOpen()||subtitlePref()==='off')return false;
 if(channelKind(c)==='live')return false;
 if(channelKind(c)==='series'&&!c._episode)return false;
 if(!window.KanalistoTvService)return false;
 var tpl=subtitleTemplateFor(c);
 return !!((tpl&&(/\.mkv(\?|$)/i.test(tpl)||
   /multi[\s._-]*sub|legendado|subtitul/i.test(
    (c.name||'')+' '+(c.group||''))))||
  subtitleRefFor(c)||(c.subtitles&&c.subtitles.length));}
function prefetchSubtitles(c){
 if(!subtitlePrefetchEligible(c))return null;
 var key=subtitlePrefetchKey(c);if(!key)return null;
 var existing=subtitlePrefetch[key];
 if(existing&&(existing.ready||existing.promise)&&
    Date.now()-existing.at<10*60*1000)return existing;
 if(subtitlePrefetchActive&&subtitlePrefetchActive!==key){
  subtitlePrefetchQueued=c;return null;}
 var entry={tracks:(c.subtitles||[]).slice(),ready:false,
  partial:false,at:Date.now(),promise:null};
 subtitlePrefetch[key]=entry;subtitlePrefetchActive=key;
 var keys=Object.keys(subtitlePrefetch);
 if(keys.length>20)keys.slice(0,keys.length-20).forEach(function(k){
  if(k!==key)delete subtitlePrefetch[k];});
 var tpl=subtitleTemplateFor(c),ref=subtitleRefFor(c);
 var resume=resumeStore[recentKey(c)]||{};
 var chain=Promise.resolve();
 if(tpl&&serviceAvailable()&&
    (/\.mkv(\?|$)/i.test(tpl)||
     /multi[\s._-]*sub|legendado|subtitul/i.test(
      (c.name||'')+' '+(c.group||''))))
  chain=chain.then(function(){
   return KanalistoTvService.getEmbeddedSubtitles(tpl)
    .then(function(r){
     entry.tracks=entry.tracks.concat((r&&r.subtitles)||[]);})
    .catch(function(){});});
 chain=chain.then(function(){
  var pick=window.KanalistoSubtitles?
   KanalistoSubtitles.pickPreferred(entry.tracks,subtitlePref()):null;
  if(pick&&cachedVttFor(subKey(pick)))return null;
  if(pick&&pick.demux&&KanalistoTvService.getEmbeddedSubtitleText)
   return KanalistoTvService.getEmbeddedSubtitleText(
     pick.urlTemplate,pick.trackNumber,resume.pos||0,
     resume.dur||0,8000).then(function(r){
      entry.partial=!!(r&&r.diagnostics&&r.diagnostics.partial);
      if(r&&r.vtt&&r.vtt.indexOf('-->')>=0){
       externalVtt[subKey(pick)]=r.vtt;
       persistVtt(subKey(pick),r.vtt);}});
  if(pick&&pick.external&&pick.urlTemplate)
   return subtitleTextOf(pick.urlTemplate)
    .then(function(r){
     if(r&&r.vtt&&r.vtt.indexOf('-->')>=0){
      externalVtt[subKey(pick)]=r.vtt;
      persistVtt(subKey(pick),r.vtt);}});
  if(!pick&&ref)
   return subtitleSidecars(ref)
    .then(function(r){
     entry.tracks=entry.tracks.concat((r&&r.subtitles)||[]);
     var side=window.KanalistoSubtitles?
      KanalistoSubtitles.pickPreferred(entry.tracks,subtitlePref()):null;
     if(side&&side.urlTemplate&&
        !cachedVttFor(subKey(side)))
      return subtitleTextOf(side.urlTemplate)
       .then(function(rr){
        if(rr&&rr.vtt&&rr.vtt.indexOf('-->')>=0){
         externalVtt[subKey(side)]=rr.vtt;
         persistVtt(subKey(side),rr.vtt);}});});
  return null;});
 entry.promise=chain.catch(function(){}).then(function(){
  entry.ready=true;entry.at=Date.now();entry.promise=null;
  if(entry.tracks.length)markSubtitlesKnown(c);
  if(subtitlePrefetchActive===key)subtitlePrefetchActive=null;
  var queued=subtitlePrefetchQueued;subtitlePrefetchQueued=null;
  if(queued&&!playerOpen())prefetchSubtitles(queued);
  /* Prefetch landed after Play was pressed: merge + paint now
     instead of waiting for the stable-playback gate. */
  if(playerOpen()&&current&&subtitlePrefetchKey(current)===key&&
     entry.tracks.length)
   mergeSubtitleTracks(entry.tracks,current);
  return entry;});
 return entry;}
function scheduleSubtitlePrefetch(c){
 if(subtitlePrefetchTimer)window.clearTimeout(subtitlePrefetchTimer);
 if(!subtitlePrefetchEligible(c))return;
 subtitlePrefetchTimer=window.setTimeout(function(){
  subtitlePrefetchTimer=null;prefetchSubtitles(c);},300);}
function scheduleSubtitlePrefetchForElement(el){
 if(!el||!el.classList||!el.classList.contains('poster'))return;
 var c=findChannel(el.getAttribute('data-name'),null,
  el.getAttribute('data-key'));
 if(c)scheduleSubtitlePrefetch(c);}
function prefetchedSubtitleEntry(c){
 var key=c?subtitlePrefetchKey(c):'';
 return key?subtitlePrefetch[key]||null:null;}
/* Sidecar subtitles: LG service, or browser Xtream/fetch on
   Samsung (no native service). Embedded MKV demux stays LG-only;
   Samsung embedded tracks come from AVPlay instead. */
function subtitleSidecars(ref){
 if(serviceAvailable())return subtitleSidecars(ref);
 if(window.KanalistoXtream)return KanalistoXtream.getVodSubtitles(tvCreds(),ref);
 return Promise.resolve({subtitles:[]});}
function subtitleTextOf(tpl){
 if(serviceAvailable())return KanalistoTvService.getSubtitleText(tpl);
 if(window.KanalistoXtream)return KanalistoXtream.fetchSubtitleText(tpl,tvCreds());
 return Promise.reject(new Error('subtitles unavailable'));}
function subtitleNetworkAllowed(){
 var v=$('video');
 if(!window.KanalistoPlayer||!KanalistoPlayer.subtitleWorkAllowed)
  return true;
 return KanalistoPlayer.subtitleWorkAllowed({
  lunaSettled:lunaSettled,lunaFound:lunaFoundTracks,
  recovering:playbackRecovering,
  buffering:!!v&&v.readyState<3&&!userPaused&&!playbackFailed,
  userPaused:userPaused,failed:playbackFailed,
  playing:!!v&&!v.paused&&!v.ended,readyState:v?v.readyState:0,
  advanceAgeMs:lastVideoAdvanceAt?Date.now()-lastVideoAdvanceAt:null});}
function queueSubtitleTrack(t,remember){
 pendingSubtitleTrack={track:t,remember:remember};
 subtitleDiag.scan='queued-stable';
 $('playNote').textContent='Subtitles queued — waiting for stable playback';
 var forChannel=current;
 (function poll(){
  if(!pendingSubtitleTrack||current!==forChannel||!playerOpen())return;
  if(subtitleNetworkAllowed()){
   var q=pendingSubtitleTrack;pendingSubtitleTrack=null;
   applySubtitle(q.track,q.remember);return;}
  window.setTimeout(poll,2000);})();}
function updateSubtitleCue(){
 var el=$('subtitleCue');if(!el||!activeSubKey)return;
 var v=$('video'),texts=[];
 if(avplayActive&&activeSubTrack&&activeSubTrack.avplay){
  var at=window.KanalistoSubtitles?
   KanalistoSubtitles.cleanCueText(avplayCueText):avplayCueText;
  if(at===subtitleShown)return;
  subtitleShown=at;el.textContent=at;
  el.classList.toggle('hidden',!at);return;}
 /* Partial demux (0.6.48): extraction is playhead-first and
    sequential, so re-ask the service before coverage runs out;
    it accumulates cues and never refetches scanned clusters. */
 if(subtitlePartial&&activeSubTrack&&activeSubTrack.demux&&
    !subtitleLoading&&Date.now()>subtitleReloadAt&&
    subtitleCues.length&&
    engineTime()>subtitleCues[subtitleCues.length-1].end-45){
  if(!subtitleNetworkAllowed()){subtitleReloadAt=Date.now()+15000;}
  else{subtitleReloadAt=Date.now()+20000;
   applySubtitle(activeSubTrack,false);}}
 /* Visible test cue (0.6.46): proves renderer + z-index on the
    real TV and carries the cue count. If this shows but dialogue
    does not, it is demux/timing, not painting. */
 if(Date.now()<subtitleTestUntil&&subtitleTestText)
  texts=[subtitleTestText];
 else if(subtitleCues.length&&window.KanalistoSubtitles)
  texts=KanalistoSubtitles.cuesAt(subtitleCues,engineTime());
 else{/* Embedded native track must stay 'showing': on webOS
    'hidden' can unload cues entirely, which is exactly the
    detected-but-nothing-shows failure. Empty activeCues must
    fall back to scanning cues. */
  var cur=embeddedSubtitleTracks().filter(function(t){
   return subKey(t)===activeSubKey;})[0];
  var list=null;
  if(cur&&cur.track){
   list=cur.track.activeCues&&cur.track.activeCues.length
    ?cur.track.activeCues:cur.track.cues;
   subtitleDiag.cues=cur.track.cues?cur.track.cues.length:0;
   if(cur.track.cues&&cur.track.cues.length){
    subtitleDiag.first=cur.track.cues[0].startTime;
    subtitleDiag.last=cur.track.cues[cur.track.cues.length-1].endTime;}}
  if(list)for(var i=0;i<list.length;i++){
   var c=list[i];
   if(engineTime()>=c.startTime&&engineTime()<c.endTime)
    texts.push(window.KanalistoSubtitles?
     KanalistoSubtitles.cleanCueText(c.text):c.text);}}
 var text=texts.join('\n');
 if(text===subtitleShown)return;
 subtitleShown=text;el.textContent=text;
 el.classList.toggle('hidden',!text);}
function subtitleDiagLine(){
 var v=$('video'),st=window.KanalistoSubtitles?
  KanalistoSubtitles.cueStats(subtitleCues,v.currentTime||0):null;
 var fmt=window.KanalistoSubtitles?KanalistoSubtitles.formatClock:
  function(x){return Math.round(x||0)+'s';};
 return 'Subs diag: '+(subtitleDiag.label||'none')+' · '+
  subtitleDiag.source+' · tracks '+subtitleDiag.tracks+
  ' · cues '+(st&&st.count?st.count:subtitleDiag.cues)+
  (subtitleDiag.first!==null&&subtitleDiag.first!==undefined
   ?' · first '+fmt(subtitleDiag.first):'')+
  ' · at '+fmt(v.currentTime||0)+
  (st&&st.count?' · active '+st.active+' · nearest '+
   Math.round(st.nearest||0)+'s':'')+
  ' · scan '+subtitleDiag.scan+
  (subtitleDiag.luna?' · luna '+subtitleDiag.luna:'')+
  (subtitlePartial?' · partial':'')+
  (subtitleDiag.error?' · '+subtitleDiag.error:'');}
function showSubtitleTestCue(label){
 var st=window.KanalistoSubtitles?
  KanalistoSubtitles.cueStats(subtitleCues,$('video').currentTime||0)
  :{count:subtitleCues.length,first:null,last:null};
 subtitleDiag.cues=st.count;subtitleDiag.first=st.first;
 subtitleDiag.last=st.last;
 subtitleTestText='Subtitles on · '+label+' · '+st.count+' cues'+
  (st.first!==null?' · first '+
   KanalistoSubtitles.formatClock(st.first):'');
 subtitleTestUntil=Date.now()+4000;subtitleShown='\u0001';
 updateSubtitleCue();}
function startSubtitleRenderer(cues,testLabel){
 subtitleCues=cues||[];subtitleShown='\u0001';
 if(!subtitleTimer)subtitleTimer=window.setInterval(updateSubtitleCue,200);
 if(testLabel)showSubtitleTestCue(testLabel);
 else updateSubtitleCue();}
function subtitlePref(){
 try{return localStorage.getItem('kanalisto.subtitleLang')||'pt';}
 catch(e){return 'pt';}}
function embeddedSubtitleTracks(){
 var v=$('video'),out=[],els=v.querySelectorAll?
  v.querySelectorAll('track[data-kanalisto-external]'):[];
 try{for(var i=0;i<v.textTracks.length;i++){
  var t=v.textTracks[i],ours=false;
  for(var j=0;j<els.length;j++)if(els[j].track===t)ours=true;
  if(!ours&&(t.kind==='subtitles'||t.kind==='captions'||
   (!t.kind&&(t.language||t.label))))
   out.push({label:t.label||t.language||('Subs '+(out.length+1)),
    language:window.KanalistoSubtitles?
     KanalistoSubtitles.langOf(t.language||t.label):'',
    track:t,external:false,active:t.mode==='showing'});}}catch(e){}
 return out;}
/* Samsung AVPlay embedded tracks (Tizen parity): TEXT tracks from
   getTotalTrackInfo merge into the same picker; cues arrive via
   onsubtitlechange and paint in our overlay. */
function mergeAvPlayTracks(){
 if(!avplayActive||!window.KanalistoAvPlay||!current)return;
 var found=[];
 try{found=KanalistoAvPlay.tracks().filter(function(t){
  return t.type==='TEXT';}).map(function(t){
  return {label:t.label||t.language||('Subs '+(t.index+1)),
   language:window.KanalistoSubtitles?
    KanalistoSubtitles.langOf(t.language||t.label):'',
   avplay:true,avplayIndex:t.index,external:false};});}catch(e){}
 if(!found.length)return;
 externalSubs=externalSubs.filter(function(t){return !t.avplay;})
  .concat(found);
 if(found.length)markSubtitlesKnown(current);
 renderPlayerOverlay();}
function subtitleTracks(){
 var all=embeddedSubtitleTracks().concat(externalSubs).map(function(t){
  return Object.assign({},t,{active:subKey(t)===activeSubKey});});
 /* Luna pipeline tracks are primary (0.6.48): hide demux
    duplicates of a language the pipeline already offers. */
 var lunaLangs={};
 all.forEach(function(t){
  if(t.luna&&window.KanalistoSubtitles)
   lunaLangs[KanalistoSubtitles.langOf(t.language||t.label)]=1;});
 all=all.filter(function(t){
  return !t.demux||!window.KanalistoSubtitles||
   !lunaLangs[KanalistoSubtitles.langOf(t.language||t.label)];});
 /* Synthetic pipeline tracks keep their demux fallback visible. */
 if(all.some(function(t){return t.lunaSynthetic;}))
  all=embeddedSubtitleTracks().concat(externalSubs).map(function(t){
   return Object.assign({},t,{active:subKey(t)===activeSubKey});});
 all.sort(function(a,b){
  return (a.luna?0:a.external?1:2)-(b.luna?0:b.external?1:2);});
 return window.KanalistoSubtitles?
  KanalistoSubtitles.sortTracks(all):all;}
function subKey(t){
 return t.avplay?'avplay:'+t.avplayIndex
  :t.luna?'luna:'+t.lunaIndex
  :t.demux?'demux:'+t.urlTemplate+':'+t.trackNumber
  :t.external?'ext:'+(t.urlTemplate||t.label)
  :'emb:'+(t.language||'')+':'+t.label;}
function clearExternalTrackEl(){
 var v=$('video');
 try{var els=v.querySelectorAll('track[data-kanalisto-external]');
  for(var i=0;i<els.length;i++)els[i].parentNode.removeChild(els[i]);}
 catch(e){}
 if(subBlobUrl){try{URL.revokeObjectURL(subBlobUrl);}catch(e){}
  subBlobUrl='';}}
function showExternalTrack(t,vtt,testIt){
 clearExternalTrackEl();
 var v=$('video'),el=document.createElement('track');
 el.kind='subtitles';el.label=t.label||'Subtitles';
 el.srclang=t.language||'und';el.default=true;
 el.setAttribute('data-kanalisto-external','1');
 subBlobUrl=URL.createObjectURL(
  new Blob([vtt],{type:'text/vtt'}));
 el.src=subBlobUrl;v.appendChild(el);
 function show(){try{el.track.mode='hidden';}catch(e){}}
 show();
 /* Hidden: our overlay draws parsed cues (0.6.46). LG documents
    external WebVTT, but native painting over the hardware plane
    is what failed, so we never rely on it. */
 el.addEventListener('load',show);
 window.setTimeout(show,300);window.setTimeout(show,1200);
 startSubtitleRenderer(window.KanalistoSubtitles?
  KanalistoSubtitles.parseCues(vtt):[],
  testIt?(window.KanalistoSubtitles?
   KanalistoSubtitles.labelOf(t):t.label):null);}
function applySubtitle(t,remember){
 var v=$('video');
 embeddedSubtitleTracks().forEach(function(x){
  if(x.track&&subKey(x)!==subKey(t||{}))x.track.mode='hidden';});
 if(!t){activeSubKey='';subtitleDiag={source:'off',label:'',
   tracks:subtitleTracks().length,cues:0,first:null,last:null,
   scan:subtitleDiag.scan,error:''};
  activeSubTrack=null;subtitlePartial=false;pendingSubtitleTrack=null;
  if(avplayActive&&window.KanalistoAvPlay)
   try{KanalistoAvPlay.selectTextTrack(-1);}catch(e){}
  avplayCueText='';
  if(window.KanalistoMediaSubs)KanalistoMediaSubs.disable(v);
  stopSubtitleRenderer();clearExternalTrackEl();
  if(remember)try{localStorage.setItem(
   'kanalisto.subtitleLang','off');}catch(e){}
  $('playNote').textContent='Subtitles off';renderPlayerOverlay();return;}
 activeSubKey=subKey(t);t._manual=!!remember;
 if(remember&&t.language)try{localStorage.setItem(
  'kanalisto.subtitleLang',t.language);}catch(e){}
 var subLabel=window.KanalistoSubtitles?
  KanalistoSubtitles.labelOf(t):t.label;
 subtitleDiag={source:t.luna?'luna':t.demux?'demux':
  t.external?'external':'native',
  label:subLabel,tracks:subtitleTracks().length,cues:0,first:null,
  last:null,scan:subtitleDiag.scan,error:''};
 $('playNote').textContent='Subtitles: '+subLabel;
 if(t.avplay){
  activeSubTrack=t;clearExternalTrackEl();avplayCueText='';
  try{KanalistoAvPlay.selectTextTrack(t.avplayIndex);}catch(e){}
  subtitleDiag.source='avplay';
  startSubtitleRenderer([],subLabel);
  renderPlayerOverlay();return;}
 if(t.luna){
  /* Primary: TV pipeline draws embedded subs itself. Failure
     falls back to the demux track of the same language. */
  activeSubTrack=t;clearExternalTrackEl();
  stopSubtitleRenderer();
  $('playNote').textContent='Subtitles: '+subLabel+' (TV)';
  var lunaKey=activeSubKey;
  KanalistoMediaSubs.select(v,t.lunaIndex,externalSubs.filter(function(x){return x.demux;}),{trackNumber:t.trackNumber,ordinal:t.ordinal,lunaIndex:t.lunaIndex}).then(function(ok){
   if(activeSubKey!==lunaKey||!playerOpen())return;
   if(ok){subtitleDiag.error='';
    startSubtitleRenderer([],subLabel);
    $('playNote').textContent=subtitleDiagLine();}
   else{
    subtitleDiag.error='luna_failed';
    /* Luna select failed: demux fallback may use the network,
       gated on stable playback like every subtitle fetch. */
    lunaFoundTracks=false;lunaSettled=true;
    var lang=window.KanalistoSubtitles?
     KanalistoSubtitles.langOf(t.language||t.label):'';
    var fb=externalSubs.filter(function(x){
     return x.demux&&window.KanalistoSubtitles&&
      KanalistoSubtitles.langOf(x.language||x.label)===lang;})[0];
    if(fb)applySubtitle(fb,false);
    else $('playNote').textContent=subtitleDiagLine();}
   renderPlayerOverlay();});
  renderPlayerOverlay();return;}
 if(!t.external&&!t.demux){clearExternalTrackEl();
  /* 'showing', not 'hidden': hidden unloads cues on webOS. Our
     overlay draws them; native painting already proved absent. */
  if(t.track)t.track.mode='showing';
  startSubtitleRenderer([]);
  subtitleDiag.cues=t.track&&t.track.cues?t.track.cues.length:0;
  showSubtitleTestCue(subLabel);
  renderPlayerOverlay();return;}
 activeSubTrack=t;
 var cacheKey=subKey(t);
 var cached=cachedVttFor(cacheKey);
 /* Never serve a cached empty track (0.6.48): a 0-cue result
    used to poison the cache, so picking English again could
    never refetch. Empty means load again. */
 if(cached&&cached.indexOf('-->')<0){delete externalVtt[cacheKey];
  cached=null;}
 /* Cached cues paint immediately even when partial (0.6.51):
    coverage refresh is deferred by updateSubtitleCue, never
    a reason to leave the first minutes subtitle-free. */
 if(cached){subtitleReloadAt=Date.now()+20000;
  showExternalTrack(t,cached,true);
  $('playNote').textContent=subtitleDiagLine();
  renderPlayerOverlay();return;}
 if(!window.KanalistoTvService){
  $('playNote').textContent='Subtitles unavailable';return;}
 if(!subtitleNetworkAllowed()){queueSubtitleTrack(t,remember);
  renderPlayerOverlay();return;}
 var key=activeSubKey;subtitleLoading=true;
 /* Bounded grace covers the extraction burst + settling, so the
    watchdog cannot tear the movie down because of our own fetch. */
 subtitleGraceUntil=Date.now()+30000;
 if(!subtitleCues.length)stopSubtitleRenderer();
 $('playNote').textContent='Loading subtitles\u2026';
 var load=t.demux&&KanalistoTvService.getEmbeddedSubtitleText
  ?KanalistoTvService.getEmbeddedSubtitleText(
    t.urlTemplate,t.trackNumber,v.currentTime||0,
    isFinite(v.duration)?v.duration:0,20000)
  :subtitleTextOf(t.urlTemplate);
 load.then(function(r){
  subtitleLoading=false;subtitleGraceUntil=Date.now()+10000;
  subtitlePartial=!!(r&&r.diagnostics&&r.diagnostics.partial);
  if(r&&r.vtt&&r.vtt.indexOf('-->')>=0){
   externalVtt[cacheKey]=r.vtt;persistVtt(cacheKey,r.vtt);}
  else delete externalVtt[cacheKey];
  if(activeSubKey===key&&playerOpen()){
   showExternalTrack(t,externalVtt[cacheKey],true);
   if(r&&r.diagnostics&&r.diagnostics.code)
    subtitleDiag.error=r.diagnostics.code;
   $('playNote').textContent=subtitleCues.length
    ?subtitleDiagLine():'Subtitle track is empty · 0 cues';
   renderPlayerOverlay();}
 }).catch(function(err){
  subtitleLoading=false;subtitleGraceUntil=Date.now()+10000;
  if(activeSubKey===key){subtitleDiag.error=
    (err&&err.code)||'load_failed';subtitleDiag.cues=0;
   subtitleTestText='Subtitles: '+subLabel+
    ' · 0 cues · '+subtitleDiag.error;
   subtitleTestUntil=Date.now()+4000;
   if(!subtitleTimer)subtitleTimer=window.setInterval(updateSubtitleCue,200);
   subtitleShown='\u0001';updateSubtitleCue();
   $('playNote').textContent=subtitleDiagLine();}});
 renderPlayerOverlay();}
function autoApplySubtitles(){
 if(!isVodCurrent()||!window.KanalistoSubtitles)return;
 /* Candidate teardown creates a new pipeline/mediaId: if Luna
    found nothing on the dead candidate, rediscover on the live
    one before any demux network work is allowed (0.6.50). */
 if(window.KanalistoMediaSubs&&!lunaFoundTracks&&current){
  var mid=KanalistoMediaSubs.mediaIdOf($('video'));
  if(mid&&mid!==lunaDiscoveryMediaId){
   lunaDiscoveryMediaId=mid;lunaSettled=false;
   var forCh=current;
   KanalistoMediaSubs.discover($('video'),function(found,diag){
    if(current!==forCh||!playerOpen())return;
    subtitleDiag.luna=diag;lunaSettled=true;
    lunaFoundTracks=!!(found&&found.length);
    if(lunaFoundTracks)mergeSubtitleTracks(found,forCh);
    else renderPlayerOverlay();});}}
 if(subtitleTracks().length)markSubtitlesKnown(current);
 if(activeSubKey){
  /* Candidate teardown wipes <track> children and resets embedded
     modes: re-add the chosen external track from cached WebVTT
     (never refetch), or re-show the chosen embedded track once
     the new source exposes it again. */
  var cur=subtitleTracks().filter(function(t){
   return subKey(t)===activeSubKey;})[0];
  if(cur&&cur.luna&&window.KanalistoMediaSubs&&
     KanalistoMediaSubs.mediaIdOf($('video'))&&
     KanalistoMediaSubs.mediaIdOf($('video'))!==lastLunaMediaId){
   lastLunaMediaId=KanalistoMediaSubs.mediaIdOf($('video'));
   KanalistoMediaSubs.select($('video'),cur.lunaIndex,externalSubs.filter(function(x){return x.demux;}),{trackNumber:cur.trackNumber,ordinal:cur.ordinal,lunaIndex:cur.lunaIndex});}
  else if(cur&&(cur.external||cur.demux)&&cachedVttFor(subKey(cur))&&
     !$('video').querySelector('track[data-kanalisto-external]'))
   showExternalTrack(cur,externalVtt[subKey(cur)]);
  else if(cur&&!cur.external&&!cur.demux&&cur.track){
   if(cur.track.mode!=='showing')cur.track.mode='showing';
   if(!subtitleTimer)startSubtitleRenderer([]);}
  return;}
 var pick=KanalistoSubtitles.pickPreferred(
  subtitleTracks(),subtitlePref());
 if(pick)applySubtitle(pick,false);}
function mergeSubtitleTracks(found,forChannel){
 var seen={},merged=[];
 externalSubs.concat(found||[]).forEach(function(t){
  var k=subKey(t);
  if(k&&!seen[k]){seen[k]=1;merged.push(t);}});
 externalSubs=merged;
 /* Index mapping (0.6.53): demux list read while the film loads
    maps onto pipeline text order, so the service can switch the
    TV-drawn track even when sourceInfo never arrived. Demux
    copies stay in the picker as fallback (synthetic flag). */
 if(!externalSubs.some(function(t){return t.luna;})&&
    externalSubs.some(function(t){return t.demux;})){
  var demuxList=externalSubs.filter(function(t){return t.demux;});
  externalSubs=externalSubs.concat(demuxList.map(function(t,i){
   return Object.assign({},t,{luna:true,demux:false,
    lunaSynthetic:true,ordinal:i,lunaIndex:i});}));
  lunaFoundTracks=true;}
 if(externalSubs.length)markSubtitlesKnown(forChannel);
 /* Luna takeover (0.6.51): prefetched demux cues paint instantly
    at Play; when the pipeline then reports its own tracks, select
    the preferred Luna track immediately (no provider connection).
    A manual picker choice is never overridden. */
 var lunaPick=(found||[]).some(function(t){return t.luna;})&&
  window.KanalistoSubtitles?KanalistoSubtitles.pickPreferred(
   externalSubs.filter(function(t){return t.luna;}),
   subtitlePref()):null;
 if(lunaPick&&activeSubKey&&subKey(lunaPick)!==activeSubKey&&
    !(activeSubTrack&&activeSubTrack._manual))
  applySubtitle(lunaPick,false);
 else autoApplySubtitles();
 renderPlayerOverlay();
 /* Picker opened before the fetch landed: refresh its list. */
 if(pickerMode==='subs'&&
    !$('qualityPicker').classList.contains('hidden'))
  openSubtitlePicker();}
function resetSubtitles(c){
 /* Consume focus prefetch (0.6.51): tracks + cached cues are
    already here, so autoApply at Play paints immediately. */
 var pre=prefetchedSubtitleEntry(c);
 externalSubs=((c&&c.subtitles)||[]).concat(
  pre?pre.tracks||[]:[]);activeSubKey='';subsScanning=false;
 activeSubTrack=null;subtitlePartial=!!(pre&&pre.partial);
 subtitleLoading=false;
 lunaSettled=false;lunaFoundTracks=false;pendingSubtitleTrack=null;
 subtitleGraceUntil=pre&&pre.promise?Date.now()+15000:0;
 lunaDiscoveryMediaId='';lastLunaMediaId='';
 subtitleDiag={source:'none',label:'',tracks:externalSubs.length,
  cues:0,first:null,last:null,
  scan:pre?(pre.ready?'prefetched':'prefetching'):'idle',error:''};
 stopSubtitleRenderer();
 if(externalSubs.length)markSubtitlesKnown(c);
 clearExternalTrackEl();
 if(!c||channelKind(c)==='live')return;
 var forChannel=c;
 if(!window.KanalistoTvService){lunaSettled=true;return;}
 /* Luna FIRST, demux only after Luna settles empty (0.6.50):
    Luna needs no provider connection; demux range fetches do,
    and running both at open killed the movie on 1-connection
    accounts. startDemuxScan is defined below and invoked from
    the Luna callback (or immediately without a Luna module). */
 /* Embedded MKV tracks (0.6.42): webOS textTracks stays empty
    for them, so the TV service demuxes the Matroska index.
    MULTI SUB titles and .mkv sources are scanned on open. */
 var variant=(c.variants&&c.variants[c.variantIndex||0])||c;
 var tpl=variant.streamUrlTemplate||c.streamUrlTemplate||'';
 if(serviceAvailable()&&tpl&&
    (/\.mkv(\?|$)/i.test(tpl)||
     /multi[\s._-]*sub|legendado|subtitul/i.test(
      (c.name||'')+' '+(c.group||'')))){
  /* Delay + one retry (0.6.46): scanning at open competes with
     probe/player for a max_connections=1 provider and silently
     returned no tracks. Let playback claim its connection first. */
  var scanAttempt=0,scanWaitUntil=Date.now()+120000;
  var runScan=function(){
   if(current!==forChannel||!playerOpen())return;
   /* Wait for stable playback: scanning during probe/start/
      recovery is exactly the connection clash (0.6.50). */
   if(!subtitleNetworkAllowed()){
    subtitleDiag.scan='queued-stable';
    if(Date.now()<scanWaitUntil)window.setTimeout(runScan,3000);
    return;}
   scanAttempt++;subsScanning=true;subtitleDiag.scan='scanning';
   subtitleGraceUntil=Date.now()+30000;
   KanalistoTvService.getEmbeddedSubtitles(tpl).then(function(r){
    if(current!==forChannel)return;
    var found=(r&&r.subtitles)||[];
    subtitleDiag.scan=found.length?'found '+found.length:'none';
    if(r&&r.diagnostics){
     subtitleDiag.tracks=r.diagnostics.textTracks||found.length;
     if(r.diagnostics.code)subtitleDiag.error=r.diagnostics.code;}
    subsScanning=false;subtitleGraceUntil=Date.now()+10000;
    mergeSubtitleTracks(found,forChannel);
    if(!found.length&&scanAttempt<2)
     window.setTimeout(runScan,8000);
   }).catch(function(err){
    if(current!==forChannel)return;
    subsScanning=false;subtitleDiag.scan='failed';
    subtitleGraceUntil=Date.now()+10000;
    subtitleDiag.error=(err&&err.code)||'scan_failed';
    if(scanAttempt<2)window.setTimeout(runScan,8000);
    else if(pickerMode==='subs'&&
       !$('qualityPicker').classList.contains('hidden'))
     openSubtitlePicker();});};
  subtitleDiag.scan=pre?'prefetched':'queued-luna';
  var startDemuxScan=function(){
   /* Prefetch already scanned/extracted (0.6.51): never repeat
      the provider work at Play. In-flight prefetch merges on
      completion; Luna discovery above still runs instantly. */
   if(pre&&(pre.promise||pre.tracks.length))return;
   window.setTimeout(runScan,1000);};
  if(window.KanalistoMediaSubs){
   subtitleDiag.scan='luna';
   KanalistoMediaSubs.discover($('video'),function(found,diag){
    if(current!==forChannel||!playerOpen())return;
    subtitleDiag.luna=diag;lunaSettled=true;
    lunaFoundTracks=!!(found&&found.length);
    if(lunaFoundTracks)mergeSubtitleTracks(found,forChannel);
    else{renderPlayerOverlay();startDemuxScan();}});}
  else{lunaSettled=true;startDemuxScan();}}
 if(channelKind(c)!=='movies')return;
 if(pre&&(pre.promise||pre.ready))return;
 var ref=c.refId||((/\/movie\/\{username\}\/\{password\}\/(\d+)/
  .exec(c.streamUrlTemplate||''))||[])[1];
 if(!ref)return;
 /* Sidecar discovery also waits for stable playback (0.6.50):
    no provider requests at all while probe/candidate settles. */
 var apiWaitUntil=Date.now()+60000;
 (function fetchSidecars(){
  if(current!==forChannel||!playerOpen())return;
  var v=$('video');
  var stable=playbackFailed||userPaused||
   (!playbackRecovering&&v&&!v.paused&&v.readyState>=3&&
    lastVideoAdvanceAt&&Date.now()-lastVideoAdvanceAt<3000);
  if(!stable&&Date.now()<apiWaitUntil){
   window.setTimeout(fetchSidecars,3000);return;}
  subtitleSidecars(ref).then(function(r){
   if(current!==forChannel)return;
   mergeSubtitleTracks((r&&r.subtitles)||[],forChannel);
  }).catch(function(){});})();}
function openSubtitlePicker(){
 pickerMode='subs';
 $('qualityTitle').textContent='Subtitles';
 subtitleDiag.tracks=subtitleTracks().length;
 document.querySelector('#qualityPicker .hint').textContent=
  'Portuguese first, then English. '+subtitleDiagLine();
 var box=$('qualityList');box.innerHTML='';
 var tracks=subtitleTracks();
 var options=[{label:'Off',off:true}].concat(tracks);
 options.forEach(function(t,i){
  var b=document.createElement('button');
  var on=t.off?!activeSubKey:subKey(t)===activeSubKey;
  b.className='focusable qualityOption'+(on?' on':'');
  b.setAttribute('data-nav-row','quality-'+i);
  b.setAttribute('data-nav-order',String(80+i));
  b.setAttribute('data-focus-id','quality-'+i);
  b.innerHTML='<span class="qLabel">'+escHtml(t.off?'Off':
    (window.KanalistoSubtitles?KanalistoSubtitles.labelOf(t):t.label))+
    '</span><span class="qGroup">'+
    (t.off?'No subtitles':t.luna?'TV':t.external?'External':'Embedded')+'</span>';
  b.onclick=function(){
   applySubtitle(t.off?null:t,true);closeQualityPicker();};
  box.appendChild(b);});
 if(!tracks.length){
  var p=document.createElement('p');p.className='status';
  p.textContent=subsScanning
   ?'Scanning embedded subtitles\u2026 '+subtitleDiagLine()
   :'No subtitle tracks in this title. '+subtitleDiagLine();
  box.appendChild(p);}
 $('qualityPicker').classList.remove('hidden');
 var at=options.findIndex(function(t){
  return t.off?!activeSubKey:subKey(t)===activeSubKey;});
 refreshNav('quality-'+Math.max(0,at));}
function audioTracks(){
 var v=$('video'),out=[];
 if(avplayActive&&window.KanalistoAvPlay){
  try{return KanalistoAvPlay.tracks().filter(function(t){
   return t.type==='AUDIO';}).map(function(t,i){
   return {label:t.label||t.language||('Audio '+(i+1)),
    avplayIndex:t.index,active:!!t.active};});}catch(e){return [];}}
 try{if(v.audioTracks)for(var i=0;i<v.audioTracks.length;i++){
  var t=v.audioTracks[i];
  out.push({label:t.label||t.language||('Audio '+(i+1)),track:t,
   active:!!t.enabled});}}catch(e){}
 return out;}
function updateTimeline(){
 if(!isVodCurrent())return;
 var v=$('video'),buffered=0;
 try{if(!avplayActive&&v.buffered.length)buffered=v.buffered.end(v.buffered.length-1);}
 catch(e){}
 var tl=KanalistoPlayer.timeline(engineTime(),engineDuration(),buffered);
 $('seekPlayed').style.width=tl.percent+'%';
 $('seekBuffered').style.width=tl.bufferedPercent+'%';
 $('seekKnob').style.left=tl.percent+'%';
 $('timeElapsed').textContent=tl.elapsed;
 $('timeRemaining').textContent=tl.remaining;
 $('seekBar').setAttribute('aria-valuenow',String(Math.round(tl.percent)));}
function renderPlayerOverlay(){
 if(playerMini){renderMiniBar();return;}
 var v=$('video'),paused=enginePaused(),vod=isVodCurrent();
 $('playerPrev').classList.toggle('hidden',vod);
 $('playerChannels').classList.toggle('hidden',vod);
 $('playerNext').classList.toggle('hidden',vod);
 $('seekBack').classList.toggle('hidden',!vod);
 $('seekFwd').classList.toggle('hidden',!vod);
 $('playerTimeline').classList.toggle('hidden',!vod);
 $('playerNextEp').classList.toggle('hidden',!(vod&&nextEpisode()));
 var subs=vod?subtitleTracks():[],audio=vod?audioTracks():[];
 /* Always visible for movies/series: picker shows embedded +
    external tracks, or honestly says none. */
 $('playerSubs').classList.toggle('hidden',!vod);
 $('playerAudio').classList.toggle('hidden',audio.length<2);
 if(vod){var on=subs.filter(function(t){return t.active;})[0];
  $('playerSubsLabel').textContent=on?('Subs: '+
   (window.KanalistoSubtitles?KanalistoSubtitles.labelOf(on):on.label))
   :'Subs';
  $('playerSubs').classList.toggle('on',!!on);}
 if(audio.length>1){var aon=audio.filter(function(t){return t.active;})[0];
  $('playerAudioLabel').textContent=aon?('Audio: '+aon.label):'Audio';}
 if(vod)updateTimeline();
 $('iconPause').classList.toggle('hidden',paused);
 $('iconPlay').classList.toggle('hidden',!paused);
 $('playPauseLabel').textContent=paused?'Play':'Pause';
 $('playerPlayPause').setAttribute('aria-label',paused?'Play':'Pause');
 var fav=isFavourite(current);
 $('playerFav').classList.toggle('on',fav);
 $('playerFav').setAttribute('aria-pressed',fav?'true':'false');}
function scheduleOverlayHide(){
 if(overlayTimer)window.clearTimeout(overlayTimer);
 overlayTimer=window.setTimeout(function(){
  var v=$('video');
  if(playerOpen()&&!channelListOpen&&!enginePaused()&&
     engineReady()>=3&&
     $('qualityPicker').classList.contains('hidden'))
   hidePlayerOverlay();
  else if(playerOpen())scheduleOverlayHide();},4000);}
function showPlayerOverlay(focusId){
 if(!playerFullscreen()){renderMiniBar();return;}
 overlayVisible=true;renderPlayerOverlay();
 $('playerOverlay').classList.remove('overlayHidden');
 if(focusId)refreshNav(focusId);
 scheduleOverlayHide();}
function hidePlayerOverlay(){
 overlayVisible=false;
 if(overlayTimer){window.clearTimeout(overlayTimer);overlayTimer=null;}
 $('playerOverlay').classList.add('overlayHidden');}
/* ---- In-player channel list (0.6.37) ----
   Compact right panel over the video while a live stream
   loads/plays. Stable catalogue order — recent-first is only for
   the Home/Live main pages, and changing channel never moves a
   row to the top. Current highlighted, D-pad up/down + OK zap,
   Back closes the list only (stream keeps playing). Auto-opened
   on play; auto-hides a few seconds after playback starts unless
   Jorge is browsing it. Reopen via Channels button. */
var channelListOpen=false,channelListItems=[],channelListFocus=0,
 channelListAuto=false,channelListTouched=false,channelListTimer=null;
var channelListCache={key:'',items:null};
function liveChannelList(){
 /* Kind/country pool + cache (0.6.73): was catalogue.filter over
    52k rows + stableOrder map/sort on every Play from Home. Pool
    is already catalogue order; visible filter is the only scan. */
 var cacheKey=catalogueIndex.version()+'|'+prefsVersion+'|'+country+
  '|'+(current&&(current.country||'OTHER'));
 if(channelListCache.key===cacheKey&&channelListCache.items)
  return channelListCache.items;
 var pool=catalogueIndex.pool
  ?catalogueIndex.pool('live',country):catalogue;
 var base=pool.filter(function(c){
  return channelKind(c)==='live'&&visibleChannel(c)&&
   (country==='All'||!c.sourceType&&(c.country||'OTHER')===country||
    c.sourceType||(current&&(c.country||'OTHER')===
     (current.country||'OTHER')));});
 if(current&&channelKind(current)==='live'&&
    base.indexOf(current)<0&&
    !base.some(function(c){return c.displayKey&&
     c.displayKey===current.displayKey;}))
  base=base.concat([current]);
 channelListCache={key:cacheKey,items:base};
 return base;}
function channelListCurrentIndex(){
 return window.KanalistoChannelList
  ?KanalistoChannelList.indexOfCurrent(channelListItems,current,fold):-1;}
function renderChannelList(){
 var box=$('channelListRows');if(!box)return;
 var total=channelListItems.length;
 channelListFocus=window.KanalistoChannelList
  ?KanalistoChannelList.clampIndex(channelListFocus,total):0;
 var win=window.KanalistoChannelList
  ?KanalistoChannelList.windowFor(total,channelListFocus)
  :{start:0,end:Math.min(total,15)};
 var cur=channelListCurrentIndex();
 $('channelListCount').textContent=total.toLocaleString()+' channels'+
  (country!=='All'?' \u00b7 '+country:'');
 box.innerHTML=channelListItems.slice(win.start,win.end)
  .map(function(c,j){var i=win.start+j;
   var logo=window.KanalistoPoster
    ?KanalistoPoster.logoUrl(c,posterOpts()):'';
   var initials=escHtml((c.displayName||c.name||'?')
    .replace(/[^A-Za-z0-9 ]/g,'').trim().split(/\s+/)
    .slice(0,2).map(function(w){return w.charAt(0);}).join('')
    .toUpperCase()||'?');
   return '<button class="focusable channelRow'+
    (i===cur?' current':'')+'" data-nav-row="channel-'+i+
    '" data-nav-order="'+(-100+i)+'" data-focus-id="channel-list-'+i+
    '" data-index="'+i+'"><span class="channelThumb">'+
    (logo?'<img alt="" src="'+escHtml(logoProxyUrls[logo]||logo)+
     '" data-logo-url="'+escHtml(logo)+
     '" onerror="this.remove()">':initials)+
    '</span><span class="channelName">'+
    escHtml(c.displayName||c.name)+'</span>'+
    (i===cur?'<span class="channelNow">NOW</span>':
     '<span class="channelMeta">'+escHtml(topicOf(c))+'</span>')+
    '</button>';}).join('');
 box.querySelectorAll('.channelRow').forEach(function(b){
  b.onclick=function(){
   zapFromChannelList(Number(b.getAttribute('data-index')));};});
 refreshNav('channel-list-'+channelListFocus);}
function scheduleChannelListHide(){
 if(channelListTimer)window.clearTimeout(channelListTimer);
 if(!channelListAuto||channelListTouched)return;
 channelListTimer=window.setTimeout(function(){
  var v=$('video');
  if(channelListOpen&&channelListAuto&&!channelListTouched&&
     !v.paused&&!v.ended&&v.readyState>=3)
   closeChannelList('playerPlayPause');
  else if(channelListOpen)scheduleChannelListHide();},4000);}
function openChannelList(auto){
 if(!playerOpen()||!current||channelKind(current)!=='live')return;
 /* Already open (zap from the list / CH keys): freeze the rows.
    Rebuilding here re-sorted by recency and moved the channel
    just picked to the top; only the NOW marker/focus move. */
 if(!(channelListOpen&&channelListItems.length))
  channelListItems=liveChannelList();
 if(!channelListItems.length)return;
 var cur=channelListCurrentIndex();
 channelListFocus=cur>=0?cur:0;
 channelListOpen=true;
 channelListAuto=!!auto;
 if(auto)channelListTouched=false;
 $('channelList').classList.remove('hidden');
 renderChannelList();
 scheduleChannelListHide();}
function closeChannelList(focusId){
 var was=channelListOpen;
 channelListOpen=false;channelListAuto=false;channelListTouched=false;
 if(channelListTimer){window.clearTimeout(channelListTimer);
  channelListTimer=null;}
 var el=$('channelList');if(el)el.classList.add('hidden');
 if(was&&focusId&&playerOpen())showPlayerOverlay(focusId);}
function moveChannelList(delta){
 if(!channelListOpen)return;
 channelListTouched=true;
 if(channelListTimer){window.clearTimeout(channelListTimer);
  channelListTimer=null;}
 channelListFocus=window.KanalistoChannelList
  ?KanalistoChannelList.moveIndex(channelListFocus,delta,
    channelListItems.length)
  :Math.max(0,Math.min(channelListFocus+delta,
    channelListItems.length-1));
 renderChannelList();}
function zapFromChannelList(i){
 var c=channelListItems[i];if(!c)return;
 channelListTouched=true;
 if(i===channelListCurrentIndex()){closeChannelList('playerPlayPause');return;}
 play(c,false,null,{keepList:true});}
function zapChannel(dir,focusId){
 var list=channelListItems.length?channelListItems:
  filtered.length?filtered:liveChannelList();
 if(!list.length)return;
 var i=current?list.indexOf(current):-1;
 i=(i+dir+list.length)%list.length;
 play(list[i],false,focusId||(dir>0?'playerNext':'playerPrev'),
  {keepList:channelListOpen,suppressList:!channelListOpen});}
function seekBy(delta,focusId){
 var v=$('video');if(!isVodCurrent())return;
 try{var target=KanalistoPlayer.seekTarget(
  engineTime(),delta,engineDuration());
  if(avplayActive&&window.KanalistoAvPlay)KanalistoAvPlay.seekTo(target);
  else v.currentTime=target;}catch(e){}
 updateTimeline();showPlayerOverlay(focusId);}
function cycleSubtitles(){openSubtitlePicker();}
function cycleAudio(){
 var audio=audioTracks();if(audio.length<2)return;
 var cur=0;audio.forEach(function(t,i){if(t.active)cur=i;});
 var next=KanalistoPlayer.cycleTrack(cur,audio.length,false);
 audio.forEach(function(t,i){if(t.track)t.track.enabled=i===next;});
 if(avplayActive&&window.KanalistoAvPlay&&audio[next])
  try{KanalistoAvPlay.selectAudioTrack(audio[next].avplayIndex);}catch(e){}
 $('playNote').textContent='Audio: '+audio[next].label;
 showPlayerOverlay('playerAudio');}
function togglePlayPause(){
 var v=$('video');
 if(enginePaused()){userPaused=false;
  if(avplayActive&&window.KanalistoAvPlay)KanalistoAvPlay.resume();
  else{var pr=v.play();if(pr&&pr.catch)pr.catch(function(){});}
  reportState('playing');}
 else{userPaused=true;
  if(avplayActive&&window.KanalistoAvPlay)KanalistoAvPlay.pause();
  else v.pause();
  reportState('paused');}
 showPlayerOverlay('playerPlayPause');}
function closePlayer(){var wasMini=playerMini;playerMini=false;$('player').classList.remove('mini');document.body.classList.remove('miniPlaying');hideEmbed();window.setTimeout(function(){if(snapshotPending){snapshotPending=false;scheduleSnapshotUpload();}if(sourcesRefreshPending){sourcesRefreshPending=false;refreshSources();}},500);saveResumePosition(true);playAttempt++;userPaused=false;closeChannelList();streamDiag([]);activeSubKey='';externalSubs=[];pendingSubtitleTrack=null;subtitleGraceUntil=0;playbackRecovering=false;stopSubtitleRenderer();clearExternalTrackEl();$('freezeFrame').classList.add('hidden');
 hidePlayerOverlay();
 var v=$('video');$('playerPoster').classList.add('hidden');
  teardownVideo(v);reportState('stopped');
 $('player').classList.add('hidden');
 if(wasMini)refreshNav(nav.currentId());
 else if(!restoreBrowseState()){search();refreshNav(homeFocusId());}}
$('closePlayer').onclick=minimizePlayer;
$('playerMiniBtn').onclick=minimizePlayer;
$('miniExpand').onclick=expandPlayer;
$('miniMaximize').onclick=expandPlayer;
/* 0.6.98: click anywhere on the preview (video, poster, embed,
   title bar) maximizes; only pause/stop keep their own action. */
$('player').addEventListener('click',function(e){
 if(!playerMini)return;
 var el=e.target;
 while(el&&el!==$('player')){
  if(el.id==='miniPlayPause'||el.id==='miniStop')return;
  el=el.parentNode;}
 expandPlayer();});
$('miniStop').onclick=closePlayer;
$('miniPlayPause').onclick=togglePlayPause;
$('playerQuality').onclick=function(){if(current)openQualityPicker(current);};
$('playerChannels').onclick=function(){openChannelList(false);};
$('playerPlayPause').onclick=togglePlayPause;
$('playerPrev').onclick=function(){zapChannel(-1,'playerPrev');};
$('seekBack').onclick=function(){seekBy(-10,'seekBack');};
$('seekFwd').onclick=function(){seekBy(10,'seekFwd');};
$('playerSubs').onclick=cycleSubtitles;
$('playerAudio').onclick=cycleAudio;
$('playerNextEp').onclick=function(){
 var n=nextEpisode();
 if(n)playEpisode(seriesContext.series,seriesContext.episodes,n.index);};
$('seekBar').onclick=function(e){
 var v=$('video');if(!isVodCurrent()||!isFinite(engineDuration()))return;
 var r=$('seekBar').getBoundingClientRect();
 var ratio=Math.max(0,Math.min(1,(e.clientX-r.left)/r.width));
 try{if(avplayActive&&window.KanalistoAvPlay)
   KanalistoAvPlay.seekTo(ratio*engineDuration());
  else v.currentTime=ratio*v.duration;}catch(err){}
 updateTimeline();showPlayerOverlay('seekBar');};
$('playerNext').onclick=function(){zapChannel(1,'playerNext');};
$('playerFav').onclick=function(){if(!current)return;
 toggleFavourite(current);showPlayerOverlay('playerFav');};
$('video').addEventListener('click',function(){
 if(playerMini){expandPlayer();return;}
 if(channelListOpen)closeChannelList('playerPlayPause');
 else if(overlayVisible)hidePlayerOverlay();
 else showPlayerOverlay('playerPlayPause');});
['timeupdate','durationchange','progress','loadedmetadata',
 'loadeddata','canplay'].forEach(
 function(ev){$('video').addEventListener(ev,function(){
  if(playerOpen()){
   /* Embedded tracks can appear after loadedmetadata on webOS:
      re-check on each readiness event, not just metadata. */
   if(ev==='timeupdate'){
    var vv=$('video');
    if(vv.currentTime>lastVideoTime+0.1){
     lastVideoTime=vv.currentTime;lastVideoAdvanceAt=Date.now();}
    updateSubtitleCue();saveResumePosition(false);}
   else if(ev!=='progress')autoApplySubtitles();
   renderPlayerOverlay();}});});
try{
 if($('video').textTracks&&$('video').textTracks.addEventListener)
  $('video').textTracks.addEventListener('addtrack',function(){
   if(playerOpen()){autoApplySubtitles();renderPlayerOverlay();}});
}catch(e){}
['play','playing','pause','waiting','ended'].forEach(function(ev){
 $('video').addEventListener(ev,function(){
  if(!playerOpen())return;
  renderPlayerOverlay();
  /* Watchdog owns stalls: buffering/ended must not pop the overlay
     over a recovering stream. Only a user pause shows it. */
  if(ev==='ended'&&isVodCurrent()&&nextEpisode()){
   var n=nextEpisode();
   playEpisode(seriesContext.series,seriesContext.episodes,n.index);
   return;}
  if(ev==='ended'&&isVodCurrent())showPlayerOverlay('playerPlayPause');
  else if(ev==='pause'&&userPaused)showPlayerOverlay();
  else if(ev==='play'||ev==='playing'){scheduleOverlayHide();
   scheduleChannelListHide();}});});
/* Public HLS test stream: verifies native player without provider. */
var refreshSourcesBtn=$('refreshSourcesBtn');
if(refreshSourcesBtn)refreshSourcesBtn.onclick=function(){
 $('settingsStatus').textContent='Refreshing your sources\u2026';
 refreshSources().then(function(rows){
  $('settingsStatus').textContent=rows.length+
   ' titles from your sources.';});};
var testStreamBtn=$('testStreamBtn');
if(testStreamBtn)testStreamBtn.onclick=function(){
 play({name:'Test stream (Mux Big Buck Bunny)',displayName:'Test stream',
  group:'Public HLS',qualityLabel:'H.264',
  streamUrlTemplate:KanalistoPlayer.TEST_STREAM_URL},true);};

/* No playlist import on the TV: the phone adds it (see onboarding below).
   Sample/demo catalogue is secondary only. */
/* Hosted embed wrapper (0.6.75): this app runs from a local file
   origin with no HTTP Referer, so a direct youtube.com/embed
   iframe dies with "Video player configuration error / Error 153"
   (YouTube cannot identify the embedding client), and Twitch's
   parent check fails the same way. Rewrite at play time — cached
   catalogue rows keep working, no re-sync — to the wrapper hosted
   on the backend origin, which iframes the player with a real
   https origin + strict-origin referrer. The id/channel rides in
   the URL fragment, never sent to the server (zero metadata). */
function embedWrapperUrl(c){
 var url=String(c.embedUrl||'');
 var yt=/youtube(?:-nocookie)?\.com\/embed\/([A-Za-z0-9_-]{6,20})/.exec(url);
 if(yt)return apiBase()+'/embed/#v='+yt[1];
 var tw=/player\.twitch\.tv\/\?channel=([A-Za-z0-9_]{1,30})/.exec(url);
 if(tw)return apiBase()+'/embed/#channel='+tw[1];
 return url.replace(/"/g,'');}
function showEmbed(c){
 var box=$('embedBox');if(!box)return;
 teardownVideo($('video'));
 box.innerHTML='<iframe class="embedFrame" src="'+
  embedWrapperUrl(c)+
  '" referrerpolicy="strict-origin"'+
  ' allow="autoplay; fullscreen; encrypted-media; picture-in-picture"'+
  ' allowfullscreen></iframe>';
 box.classList.remove('hidden');
 $('playNote').textContent='Playing in '+
  (c.sourceType==='twitch'?'Twitch':'YouTube')+
  ' player. Back returns to Kanalisto.';
 showPlayerOverlay('closePlayer');}
function hideEmbed(){var box=$('embedBox');
 if(box){box.innerHTML='';box.classList.add('hidden');}}
/* Bring-your-own sources (0.6.64): configs in the encrypted vault,
   rows merged into the unified catalogue (Home rails + search).
   Backend sees only the encrypted relay that delivered the config. */
function persistSourceConfigs(){
 if(window.KanalistoSecureStore)
  KanalistoSecureStore.set('sources',sourceConfigs);
 renderSourceSettings();
 scheduleSyncBundleUpload();}
var sourceErrors={};
var expandedSourceGroups={};
var SOURCE_LABELS={youtube:'YouTube',twitch:'Twitch',plex:'Plex',
 jellyfin:'Jellyfin',emby:'Emby',fast:'FAST',rss:'RSS',dlna:'DLNA / NAS'};
/* Grouped by provider with a count (0.6.87): enumerating 56
   YouTube subscriptions + every Twitch channel as one wall of
   text buried Plex and its error below the fold. One row per
   provider, expandable to the individual sources + errors. */
function renderSourceSettings(){
 var el=$('sourceList');if(!el)return;
 if(!sourceConfigs.length){
  /* After a wipe/reinstall this is the verdict that matters:
     Plex/Twitch configs lived only on this TV, so nothing can
     show until reconnected or restored from another device. */
  el.textContent='No sources connected on this TV. Plex, Twitch, YouTube and other sources are stored only on the TV, so a reinstall removes them. Reconnect them from your phone: Sources tab, or restore from Device sync.';
  return;}
 var order=[],byType={};
 sourceConfigs.forEach(function(c){
  if(!byType[c.type]){byType[c.type]=[];order.push(c.type);}
  byType[c.type].push(c);});
 el.innerHTML='';
 order.forEach(function(type){
  var list=byType[type];
  var failed=list.filter(function(c){return sourceErrors[c.id];});
  var unit=(type==='youtube'||type==='twitch')?'channel':'source';
  var loaded=(sourceRows||[]).filter(function(r){
   return r&&r.sourceType===type;}).length;
  var label=(SOURCE_LABELS[type]||type)+' \u2014 '+list.length+' '+
   unit+(list.length===1?'':'s')+' \u00b7 '+loaded+' loaded'+
   (failed.length?' \u00b7 '+failed.length+' failed: '+
    sourceErrors[failed[0].id]
    :loaded?'':' \u00b7 nothing loaded yet \u2014 refresh or reconnect');
  var btn=document.createElement('button');
  btn.className='focusable sourceGroupBtn';
  btn.setAttribute('data-nav-row','settings-sources');
  btn.setAttribute('data-nav-order','15');
  btn.setAttribute('data-focus-id','sourceGroup-'+type);
  btn.setAttribute('aria-expanded',
   expandedSourceGroups[type]?'true':'false');
  /* CSS triangle, not a \u25b8/\u25be glyph (0.6.89): LG's font
     lacks those codepoints and rendered a broken-box icon. */
  var chev=document.createElement('span');
  chev.className='sourceChevron';chev.setAttribute('aria-hidden','true');
  btn.appendChild(chev);
  var lab=document.createElement('span');lab.textContent=label;
  btn.appendChild(lab);
  btn.onclick=function(){
   expandedSourceGroups[type]=!expandedSourceGroups[type];
   renderSourceSettings();refreshNav('sourceGroup-'+type);};
  el.appendChild(btn);
  if(expandedSourceGroups[type]){
   var box=document.createElement('div');
   box.className='sourceGroupList';
   box.textContent=list.map(function(c){
    return c.name+(sourceErrors[c.id]
     ?' \u2014 failed: '+sourceErrors[c.id]:'');}).join(' \u00b7 ');
   el.appendChild(box);}});}
var sourcesRefreshPending=false;
/* Source feed fetch (0.6.82): YouTube/RSS feeds send NO CORS
   headers (verified live), so browser fetch from the TV app origin
   is blocked for every feed — 56 sent, Videos empty, error masked.
   Route plain GET feeds through the native TV service (no CORS);
   Samsung has no service but config.xml access origin=* lets its
   browser fetch cross-origin. POST sources (Jellyfin/DLNA) keep browser fetch; Plex GETs
   go native with allowlisted X-Plex headers (0.6.86). */
function sourceFetch(cfg){
 var nativeOk=window.KanalistoTvService&&KanalistoTvService.available()&&
  KanalistoTvService.fetchText&&
  /^(youtube|rss|fast|plex)$/.test(cfg.type);
 return function(url,opts){
  var browserFetch=function(){
   /* webOS fetch can throw "Illegal invocation" synchronously:
      never let a sync throw escape the per-source catch and kill
      the whole batch with the raw message (0.6.87 Plex). */
   try{return Promise.resolve(window.fetch(url,opts||{}));}
   catch(e){var err=new Error('source_unreachable');
    err.code='source_unreachable';return Promise.reject(err);}};
  if(!nativeOk||(opts&&opts.method&&opts.method!=='GET'))
   return browserFetch();
  return KanalistoTvService.fetchText(url,opts&&opts.headers).then(function(text){
   if(text==null){
    /* Native service unavailable/old package: browser fallback
       only for headerless feeds. Plex carries X-Plex headers —
       browser fetch is CORS-preflighted and throws Illegal
       invocation on webOS, masking the real native verdict. */
    if(cfg.type==='plex'){var err=new Error('source_unreachable');
     err.code='source_unreachable';throw err;}
    return browserFetch();}
   return {ok:true,status:200,
    text:function(){return Promise.resolve(text);},
    json:function(){return Promise.resolve(JSON.parse(text));}};
  },function(e){
   var m=/^http_status_(\d+)$/.exec((e&&e.code)||'');
   if(m)return {ok:false,status:Number(m[1])};
   /* Native verdict (timeout/tls/too_large/...): surface the
      code, never browser-fallback over it. */
   throw e;});};}
/* Prune stale source rows from the combined catalogue (0.6.90):
   merge only ever added, so unsubscribed YouTube channels and
   unfollowed Twitch channels stayed visible forever. A variant is
   stale when its config is gone (authoritative re-sync removed
   it), or its feed refreshed successfully and no longer returns
   that row. Failed feeds keep their rows — a transient error must
   not delete content. Legacy merged Twitch/YouTube displays
   (pre-0.6.90 keys) are pruned so fresh rows land as own cards. */
function pruneStaleSourceRows(freshRows,succeeded){
 if(!catalogueIndex||!catalogueIndex.pruneVariants)return 0;
 var configIds={},freshIds={};
 (sourceConfigs||[]).forEach(function(c){configIds[c.id]=1;});
 (freshRows||[]).forEach(function(r){if(r&&r.id)freshIds[r.id]=1;});
 var result=catalogueIndex.pruneVariants(function(v,display){
  if(!v||!v.sourceId)return false;
  if(!configIds[v.sourceId])return true;
  if(succeeded&&succeeded[v.sourceId]&&!freshIds[v.id])return true;
  /* Legacy merged displays (pre-0.6.92 Plex/Jellyfin/etc. merged
     into playlist cards): prune the source variant so the fresh
     row lands as its own badged card. */
  if(v.sourceType&&window.KanalistoDisplay&&display&&
   display.displayKey!==KanalistoDisplay.baseKey(v))return true;
  return false;});
 if(result.removed.length||result.changed.length){
  invalidateCaches();persistStartCacheSoon();}
 return result.removed.length;}
function refreshSources(){
 if(typeof playerFullscreen==='function'&&playerFullscreen()){
  /* Never fetch/merge/render 56 source feeds while a stream is
     starting/playing (0.6.75): that background work arrived with
     YouTube and starved the TV during IPTV playback. */
  sourcesRefreshPending=true;return Promise.resolve(sourceRows||[]);}
 if(!window.KanalistoSources)return Promise.resolve([]);
 if(!sourceConfigs.length){
  /* Authoritative empty sync: every source row is stale. */
  var pruned=pruneStaleSourceRows([],{});
  sourceRows=[];
  if(window.KanalistoSecureStore)
   KanalistoSecureStore.encryptBlob('sourceRows','[]');
  if(pruned&&catalogue.length&&!/^(Demo|Sample)/.test(source)){
   renderCountries();renderGroups();search();scheduleSnapshotUpload();}
  renderSourceSettings();
  return Promise.resolve([]);}
 var configs=sourceConfigs.slice(),buckets=configs.map(function(){return[];});
 var succeeded={},next=0;
 function worker(){
  if(next>=configs.length)return Promise.resolve();
  var i=next++,cfg=configs[i];
  return Promise.resolve().then(function(){
   return KanalistoSources.fetchSource(cfg,sourceFetch(cfg),
   function(token,userId){cfg.token=token;cfg.userId=userId;
    persistSourceConfigs();})
  .then(function(rows){buckets[i]=rows||[];succeeded[cfg.id]=1;
   delete sourceErrors[cfg.id];})
  .catch(function(e){buckets[i]=[];
   sourceErrors[cfg.id]=(e&&e.code)||'source_unreachable';})
  .then(yieldUi).then(worker);});}
 var workers=[];
 for(var w=0;w<Math.min(2,configs.length);w++)workers.push(worker());
 return Promise.all(workers).then(function(){
  var fresh=buckets.reduce(function(acc,b){return acc.concat(b);},[]);
  /* Rows from failed feeds survive in sourceRows (and catalogue):
     only successful feeds and removed configs prune. */
  var kept=(sourceRows||[]).filter(function(r){
   return r&&r.sourceId&&!succeeded[r.sourceId]&&
    configs.some(function(c){return c.id===r.sourceId;});});
  var rows=fresh.concat(kept);
  var pruned=pruneStaleSourceRows(fresh,succeeded);
  sourceRows=rows;
  if(window.KanalistoSecureStore)
   KanalistoSecureStore.encryptBlob('sourceRows',JSON.stringify(rows));
  if(rows.length){
   if(catalogue.length&&!/^(Demo|Sample)/.test(source)){
    mergeCatalogueBehind(rows).then(function(){
     if(document.querySelector('#view-browse.active')&&!playerFullscreen())
      {renderCountries();renderGroups();search();}});}
   else setCatalogue(rows,'Your catalogue');
   scheduleSnapshotUpload();}
  else if(pruned&&catalogue.length&&!/^(Demo|Sample)/.test(source)){
   renderCountries();renderGroups();search();scheduleSnapshotUpload();}
  renderSourceSettings();
  return rows;});}
function addSourceConfigs(rawList,replaceTypes){
 /* Batch (0.6.73): YouTube/Twitch sync sends every subscription in
    ONE encrypted relay. Authoritative sync (0.6.90): Connect
    YouTube/Twitch sends replaceTypes, so channels unsubscribed /
    unfollowed since last sync are removed here instead of merging
    forever. Manual paste-add sends no replaceTypes and only adds. */
 var cfgs=(rawList||[]).map(function(raw){
  return KanalistoSources.normalizeConfig(raw);});
 var replace={};
 (replaceTypes||[]).forEach(function(t){
  t=String(t||'').toLowerCase();
  if(KanalistoSources.TYPES.indexOf(t)>=0)replace[t]=1;});
 if(!cfgs.length&&!Object.keys(replace).length)
  throw new Error('No sources received.');
 var ids={};cfgs.forEach(function(c){ids[c.id]=1;});
 var removed=sourceConfigs.filter(function(c){
  return replace[c.type]&&!ids[c.id];}).length;
 sourceConfigs=sourceConfigs.filter(function(c){
  return !ids[c.id]&&!replace[c.type];}).concat(cfgs);
 Object.keys(sourceErrors).forEach(function(id){
  if(!sourceConfigs.some(function(c){return c.id===id;}))
   delete sourceErrors[id];});
 persistSourceConfigs();
 setPairStatus(cfgs.length>1
  ?'Loading '+cfgs.length+' sources on this TV\u2026'
  :cfgs.length?'Loading '+cfgs[0].name+' on this TV\u2026'
  :'Removing stale sources on this TV\u2026');
 return refreshSources().then(function(rows){
  var mine=rows.filter(function(r){return ids[r.sourceId];});
  if(sourcesRefreshPending){
   setPairStatus('Sources saved \u2014 loading in the background.');
   return mine;}
  if(!cfgs.length){
   setPairStatus('Ready \u2014 removed '+removed+
    ' stale source'+(removed===1?'.':'s.'));
   return mine;}
  if(!mine.length){
   var detail=cfgs.map(function(c){
    return c.name+': '+(sourceErrors[c.id]||'no titles');}).join('; ');
   throw new Error('Source synced but no content loaded ('+detail+
    ').');}
  setPairStatus('Ready \u2014 '+mine.length+' titles from '+
   cfgs.length+(cfgs.length>1?' sources':' source')+
   (removed?', removed '+removed+' stale.':'.'));
  return mine;});}
function addSourceConfig(raw){return addSourceConfigs([raw]);}
function setCatalogue(list,label){if(!list.length)throw new Error('No channels found.');
 pendingInitialRows=null;
 var gen=++catalogueGen;
 if(list!==catalogue||!catalogueIndex.size()){
  catalogueIndex=window.KanalistoCatalogueIndex.create({});
  catalogue=catalogueIndex.list();
  /* First slice paints Home now; the rest indexes in yielded
     slices behind it (0.6.76). Indexing 52k rows synchronously
     here was the boot/refresh lock. */
  indexRows(list.slice(0,1000));
  if(list.length>1000)indexRowsChunked(list.slice(1000),gen)
   .then(function(done){
    if(!done||gen!==catalogueGen)return;
    cache.countryList=null;invalidateCaches();
    persistStartCacheSoon();preloadRelevantIconsSoon();
    if(document.querySelector('#view-browse.active')&&!playerFullscreen()){
     var keep=nav.currentId();
     renderCountries();renderGroups();search();
     if(keep)refreshNav(keep);}
    scheduleSnapshotUpload();});}
 invalidateCaches();source=label;group='All';gridStart=0;
 migrateRecent();
 country='All';enforceCountrySelection(true);
 try{if(list.length<=2000&&window.KanalistoSecureStore)
   KanalistoSecureStore.encryptBlob('catalogue',JSON.stringify(list));
  localStorage.removeItem('kanalisto.catalogue');
  localStorage.setItem('kanalisto.catalogueCount',String(list.length));
 }catch(e){}
 renderCountries();renderGroups();search();
 /* Sync landing while mini-playing must not yank the user out of
    Pair/Settings: stream + current view stay, browse re-renders. */
 if(!playerMini||document.querySelector('#view-browse.active'))
  showView('browse');
 persistStartCacheSoon();preloadRelevantIconsSoon();}
function showDemo(){setCatalogue((window.KANALISTO_SAMPLE||[]).slice(),'Demo catalogue (fake channels)');}
$('demoBtn').onclick=showDemo;
$('sampleBtn').onclick=showDemo;

/* ---- pairing + phone remote (backend never sees credentials/host) ---- */
function apiBase(){return (($('apiBase').value||'').trim()||DEFAULT_API).replace(/\/$/,'');}
/* Never surface a raw native receiver error (0.6.88): "Illegal
   invocation" tells the user nothing and, reported to the backend,
   stuck the Pair screen on "Playlist failed: Illegal invocation"
   while 365 channels were loaded. Map it to a coded, actionable
   message everywhere an error is shown or reported. */
function safeErrorMessage(e){
 var msg=String((e&&e.message)||e||'');
 if(/illegal invocation/i.test(msg))
  return 'TV browser blocked the request (source_unreachable). '+
   'Update the TV app, then try again.';
 return msg;}
function setPairStatus(text,busy){
 if(busy===undefined)busy=/loading|downloading|received|signing in|connecting|waking|reconnecting|getting a new|reading channels|sources saved/i.test(text||'');
 var el=$('pairStatus');
 el.innerHTML=busy?'<span class="pairSpinner" aria-hidden="true"></span>':'';
 el.appendChild(document.createTextNode(text||''));
 el.setAttribute('aria-busy',busy?'true':'false');
 var pairBtn=document.querySelector('[data-section="pair"]');
 if(pairBtn){pairBtn.classList.toggle('busy',!!busy);
  pairBtn.setAttribute('aria-busy',busy?'true':'false');}
 if(document.querySelector('#view-pair.active'))$('stats').textContent=text;}
/* Free-tier server may sleep: retry with a friendly waking state instead of
   ever asking the user for a URL. */
function apiRetry(path,opts,attempt){attempt=attempt||0;
 return api(path,opts).catch(function(e){
  if(e.status===401||e.status===404)throw e;
  if(attempt>=8)throw e;
  setPairStatus(attempt<2?'Connecting…':'Waking server… (free tier can take a minute)');
  return new Promise(function(r){window.setTimeout(r,Math.min(3000+attempt*2000,12000));})
   .then(function(){return apiRetry(path,opts,attempt+1);});});}
function api(path,opts){opts=opts||{};opts.headers={'Content-Type':'application/json'};
 var authToken=opts.token||deviceToken;delete opts.token;
 if(authToken)opts.headers.Authorization='Bearer '+authToken;
 var pending;
 try{pending=window.fetch(apiBase()+path,opts);}
 catch(e){return Promise.reject(e);}
 /* Hard timeout (0.6.89): a hung fetch (Render cold start, TV
    network stall) used to kill the onboarding poll chain forever
    — Paired screen stuck, playlist relay never picked up, phone
    waiting minutes. Race every API call; poll reschedules. */
 var timed=new Promise(function(resolve,reject){
  var done=false;
  window.setTimeout(function(){
   if(!done){done=true;var e=new Error('api_timeout');
    e.code='api_timeout';reject(e);}},25000);
  Promise.resolve(pending).then(function(r){
   if(!done){done=true;resolve(r);}},
   function(e){if(!done){done=true;reject(e);}});});
 return timed.then(function(r){return r.json().then(function(j){
  if(!r.ok){var e=new Error(j.error||('HTTP '+r.status));e.status=r.status;throw e;}
  return j;});});}
/* Backend is in-memory (free tier): a restart wipes this TV's device
   record, so polling returns 401/404 forever. Recover by re-registering
   and showing a fresh pairing code + QR instead of getting stuck.
   Local catalogue/credentials stay on the TV; phone re-pairs. */
function isLostDevice(e){return e&&(e.status===401||e.status===404);}
function hasRealCatalogue(){
 return catalogue.length>250||localStorage.getItem('kanalisto.ready')==='1';}
var lostDeviceFailures=0;
function recoverLostDevice(){
 /* Never destroy pairing on a transient 401/404 (0.6.26): deleting
    deviceId/token and minting a fresh unclaimed device left
    Settings "not paired", catalogue none, prefs local All.
    Keep the existing pairing + playlist + prefs; only after
    repeated failures offer a pending re-pair code, adopted only
    once the phone claims it (account prefs + TV playlist carry). */
 lostDeviceFailures++;
 /* Loop fix (0.6.76): while a pending re-pair code is unclaimed,
    polls against the OLD device keep 401ing — regenerating a code
    on each one overwrote the pending code before the phone could
    claim it, berserk. One code lives until claimed/expired. */
 if(recovering||creatingPairing||pendingPairing)return;
 if(lostDeviceFailures<3){
  setPairStatus('Reconnecting to server… your pairing, playlist and settings are kept.');
  return;}
 recovering=true;
 /* Backend definitively lost this device: the code on screen is
    dead — clear it so nobody types a code the phone will reject. */
 hasPairCode=false;pairingExpiresAt=0;
 $('pairCode').textContent='------';$('pairQr').innerHTML='';
 setPairStatus('Re-pair in Pair tab to reconnect — playlist and settings on this TV are preserved.');
 createPairing().then(function(){recovering=false;},
  function(){recovering=false;});
}
/* State is status ONLY: now-playing titles and favourites are
   catalogue metadata and never leave this TV in plaintext. */
function reportState(status){if(!deviceId)return;
 api('/devices/'+deviceId+'/state',{method:'POST',
  body:JSON.stringify({status:status})}).catch(function(){});}
function findCommandChannel(channel){
 var found=null;
 catalogue.forEach(function(c){
  if((channel.id&&(String(c.id||'')===String(channel.id)||
    String(c.refId||'')===String(channel.id)||
    c.displayKey===channel.id))||
   fold(c.displayName||c.name)===fold(channel.name))found=c;});
 return found;}
function executeCommand(cmd){var v=$('video');
 if(!cmd||!cmd.type)return;
 if(cmd.type==='request_snapshot'){uploadSnapshotNow();return;}
 if(cmd.type==='request_sync_bundle'){uploadSyncBundleNow(true);return;}
 if(cmd.type==='play'&&cmd.channel){
  play(findCommandChannel(cmd.channel)||
   {name:cmd.channel.name,group:cmd.channel.group,
    streamUrlTemplate:cmd.channel.streamUrlTemplate});}
 else if(cmd.type==='pause'){userPaused=true;v.pause();reportState('paused');
  if(playerOpen())showPlayerOverlay();}
 else if(cmd.type==='resume'){userPaused=false;v.play();reportState('playing');
  if(playerOpen())showPlayerOverlay();}
 else if(cmd.type==='stop'){closePlayer();}
 else if(cmd.type==='channel_up')zapChannel(1);
 else if(cmd.type==='channel_down')zapChannel(-1);
 else if(cmd.type==='favourite'&&cmd.channel){
  toggleFavourite(findCommandChannel(cmd.channel)||
   {id:cmd.channel.id,name:cmd.channel.name,group:cmd.channel.group});
  if(playerOpen())renderPlayerOverlay();}}
/* Commands: plaintext is control-only (pause/resume/stop/zap/
   request_snapshot); anything carrying a channel arrives as
   encryptedCommand ciphertext and is decrypted on this TV. */
function handleCommand(cmd){
 var ack=function(){
  if(cmd&&cmd.id)api('/devices/'+deviceId+'/commands/'+cmd.id+'/ack',
   {method:'POST',body:'{}'}).catch(function(){});};
 if(cmd&&cmd.encryptedCommand){
  return KanalistoCrypto.decryptRelay(cmd.encryptedCommand)
   .then(function(payload){executeCommand(payload);})
   .catch(function(){/* undecryptable: ack so it cannot poison-loop */})
   .then(ack);}
 executeCommand(cmd);ack();
 return Promise.resolve();}
function pollCommands(){if(polling||!deviceId)return;polling=true;
 api('/devices/'+deviceId+'/commands?wait=10000').then(function(data){
  return Promise.all((data.commands||[]).map(handleCommand));
 }).catch(function(e){if(isLostDevice(e))recoverLostDevice();})
 .then(function(){polling=false;window.setTimeout(pollCommands,2000);});}
/* ---- phone-first onboarding: pair -> phone adds playlist -> ready ---- */
var pendingPairing=null;
try{pendingPairing=JSON.parse(
 localStorage.getItem('kanalisto.pendingPairing')||'null');}catch(e){}
var pendingPairingPolling=false;
function savePendingPairing(){
 try{localStorage.setItem('kanalisto.pendingPairing',JSON.stringify(
  pendingPairing?{deviceId:pendingPairing.deviceId,
   pairingCode:pendingPairing.pairingCode||null,
   expiresAt:pendingPairing.expiresAt}:null));}catch(e){}
 if(window.KanalistoSecureStore)
  KanalistoSecureStore.set('pendingPairing',pendingPairing);}
function clearPendingPairing(){pendingPairing=null;
 try{localStorage.removeItem('kanalisto.pendingPairing');}catch(e){}
 if(window.KanalistoSecureStore)
  KanalistoSecureStore.set('pendingPairing',null);}
function adoptPendingPairing(){
 if(!pendingPairing)return;
 deviceId=pendingPairing.deviceId;deviceToken=pendingPairing.deviceToken;
 lostDeviceFailures=0;hasPairCode=false;pairingExpiresAt=0;
 $('pairCode').textContent='Paired';$('pairQr').innerHTML='';
 clearPendingPairing();
 try{localStorage.setItem('kanalisto.deviceId',deviceId);
  storeDeviceToken(deviceToken);}catch(e){}
 saveCountryPrefs();
 setPairStatus('Paired. Playlist and settings preserved.');
 pollCommands();pollOnboarding();pollPreferences();
 /* Catalogue stays on this TV; processPlaylist marks the new device
    ready from the local catalogue and snapshots it (encrypted) to
    the newly paired phone. Prefs arrive encrypted via pollPreferences. */
 processPlaylist();}
var pairRefreshTimer=null,pairRefreshPending=false;
/* A live re-pair code owns the Pair screen (0.6.88): the old
   claimed device keeps polling in the background, and its
   paired_waiting_playlist verdict used to overwrite the fresh
   code with "Paired" a second after it appeared — new code
   flashed, then stale claimed state, phone could never enter
   the code. While a code is live (or its replacement is being
   minted), old-device onboarding must not touch Pair UI. */
function pairingCodeActive(){
 return pairRefreshPending||
  !!(pendingPairing&&pendingPairing.expiresAt>Date.now())||
  !!(hasPairCode&&pairingExpiresAt>Date.now());}
function showPendingPairCode(){
 if(!pendingPairing||!pendingPairing.pairingCode)return false;
 pairingExpiresAt=pendingPairing.expiresAt;hasPairCode=true;
 $('pairCode').textContent=pendingPairing.pairingCode;
 try{$('pairQr').innerHTML=KanalistoQr.svg(
  KanalistoQr.pairUrl(pendingPairing.pairingCode,DEFAULT_API),
  {size:340,label:'Scan to pair phone'});}
 catch(e){$('pairQr').innerHTML='';}
 setPairStatus('Waiting for your phone\u2026 Scan the QR or enter the code. Code expires in 5 minutes.');
 return true;}
function refreshDeadPairCode(){
 /* The displayed code is dead (expired, or backend lost the pending
    device in a restart/deploy): never leave it on screen for the
    phone to reject as invalid. Clear it and mint a fresh code,
    respecting the 60s anti-berserk cooldown via one timer. */
 clearPendingPairing();hasPairCode=false;pairingExpiresAt=0;
 $('pairCode').textContent='------';$('pairQr').innerHTML='';
 setPairStatus('Code expired — getting a new one…');
 if(pairRefreshTimer)return;
 pairRefreshPending=true;
 var wait=Math.max(0,60000-(Date.now()-lastPairingCreatedAt));
 pairRefreshTimer=window.setTimeout(function(){
  pairRefreshTimer=null;pairRefreshPending=false;createPairing();},wait);}
function pollPendingPairing(){
 if(!pendingPairing||pendingPairingPolling)return;
 /* Code persisted with the pending device: after an app restart
    the same live code goes back on screen instead of "Paired"
    from the old claimed device (0.6.88). */
 if(pendingPairing.expiresAt>Date.now())showPendingPairCode();
 pendingPairingPolling=true;
 (function tick(){
  if(!pendingPairing){pendingPairingPolling=false;return;}
  if(Date.now()>pendingPairing.expiresAt){
   pendingPairingPolling=false;refreshDeadPairCode();return;}
  api('/devices/'+pendingPairing.deviceId+'/onboarding',
   {token:pendingPairing.deviceToken}).then(function(st){
   if((st.onboardingStatus&&st.onboardingStatus!=='waiting_pair')||
    st.credentialRelayPending){
    pendingPairingPolling=false;adoptPendingPairing();return;}
   window.setTimeout(tick,3000);
  }).catch(function(e){
   if(isLostDevice(e)){pendingPairingPolling=false;
    refreshDeadPairCode();return;}
   window.setTimeout(tick,5000);});})();}
var lastPairingCreatedAt=0;
function createPairing(force){
 if(creatingPairing)return Promise.resolve();
 if(pendingPairing&&pendingPairing.expiresAt>Date.now()){
  /* Live re-pair code already exists: redisplay it instead of
     minting another unclaimed orphan device on every Pair press
     (orphans are what retention later prunes). */
  if(showPendingPairCode()){pollPendingPairing();
   return Promise.resolve();}
 }else if(pendingPairing)clearPendingPairing();
 /* Never regenerate a still-valid code automatically, and auto
    regeneration is rate-limited: poll loops must not mint codes
    berserk (0.6.76). Manual Pair button passes force. */
 if(!force&&hasPairCode&&pairingExpiresAt>Date.now()+30000)
  return Promise.resolve();
 if(!force&&Date.now()-lastPairingCreatedAt<60000)
  return Promise.resolve();
 creatingPairing=true;lastPairingCreatedAt=Date.now();
 setPairStatus('Connecting…');
 return KanalistoCrypto.ensureTvKeyPair().then(function(record){
  return apiRetry('/pairing',{method:'POST',body:JSON.stringify({
   deviceName:(window.KanalistoPlatform&&KanalistoPlatform.deviceName)||'LG TV',platform:(window.KanalistoPlatform&&KanalistoPlatform.platform)||'webos',publicKeyJwk:record.publicJwk})});
 }).then(function(data){
  pairingExpiresAt=Date.parse(data.expiresAt)||(Date.now()+5*60*1000);
  if(deviceId!==data.deviceId&&(deviceId||hasLocalConfig()||
   hasRealCatalogue()||kanalistoConfigured)){
   /* Re-pair/recovery: keep existing deviceId + catalogue + prefs
      until phone claims. Token missing (vault locked) must NEVER
      overwrite pairing with a fresh unclaimed device (0.6.64). */
   pendingPairing={deviceId:data.deviceId,deviceToken:data.deviceToken,
    pairingCode:data.pairingCode,expiresAt:pairingExpiresAt};
   savePendingPairing();
   pollPendingPairing();
  }else{
   deviceId=data.deviceId;deviceToken=data.deviceToken;
   localStorage.setItem('kanalisto.deviceId',deviceId);
   storeDeviceToken(deviceToken);
  }
  if(!hasRealCatalogue()&&!kanalistoConfigured)
   localStorage.removeItem('kanalisto.ready');
  $('pairCode').textContent=data.pairingCode;hasPairCode=true;
  try{$('pairQr').innerHTML=KanalistoQr.svg(
   KanalistoQr.pairUrl(data.pairingCode,DEFAULT_API),{size:340,label:'Scan to pair phone'});}
  catch(e){$('pairQr').innerHTML='';}
  setPairStatus('Waiting for your phone… Scan the QR or enter the code. Code expires in 5 minutes.');
  pollCommands();pollOnboarding();pollPreferences();
 }).catch(function(e){setPairStatus(safeErrorMessage(e));})
 .then(function(){creatingPairing=false;});
}
$('pairBtn').onclick=function(){createPairing(true);};

/* Yield between pages so paint + boot deadline timers always run,
   even while 40k rows stream in behind Home. */
function yieldPage(next){return new Promise(function(r){
 window.setTimeout(r,0);}).then(next);}
function storeCredentials(base,user,pass){
 providerBase=base||'';tvUsername=user||'';tvPassword=pass||'';
 /* Encrypted at rest (secure-store vault); plaintext legacy keys
    are removed by migration and never written again. */
 if(window.KanalistoSecureStore){
  KanalistoSecureStore.set('providerBase',providerBase);
  KanalistoSecureStore.set('username',tvUsername);
  KanalistoSecureStore.set('password',tvPassword);}
 ['kanalisto.providerBase','kanalisto.username','kanalisto.password']
  .forEach(function(k){try{localStorage.removeItem(k);}catch(e){}});}
function storeDeviceToken(token){
 deviceToken=token||'';
 if(window.KanalistoSecureStore)
  KanalistoSecureStore.set('deviceToken',deviceToken);
 try{localStorage.removeItem('kanalisto.deviceToken');}catch(e){}}
function fetchServiceLogos(offset,acc,onPage){
 return KanalistoTvService.getLocalLogosPage(offset,5000).then(function(page){
  var keys=Object.keys(page.entries||{});
  keys.forEach(function(k){acc[k]=page.entries[k];});
  /* Merge each page as it lands: waiting for all ~59k entries
     before merging left initials on screen for ages (0.6.31). */
  if(onPage&&keys.length)onPage(page.entries);
  var pg=KanalistoBoot.paging(offset,keys.length,page.limit||5000,page.total,offset+keys.length);
  if(!pg.done)return yieldPage(function(){
   return fetchServiceLogos(pg.nextOffset,acc,onPage);});
  return acc;}).catch(function(){return acc;});
}
var logosLoading=false;
function mergeLogos(logos){
 if(!logos||!Object.keys(logos).length)return false;
 var added=0;Object.keys(logos).forEach(function(k){
  if(localLogos[k]!==logos[k]){localLogos[k]=logos[k];added++;
   /* Incremental by-name index (0.6.76): rebuilding it from all
      ~59k keys on every 5k logo page was a repeated lock. */
   var at=k.indexOf('|');var name=at>=0?k.slice(0,at):k;
   if(name&&!localLogosByName[name])localLogosByName[name]=logos[k];}});
 if(!added)return false;
 persistLocalLogos();persistStartCacheSoon();
 preloadRelevantIconsSoon();return true;}
/* Thumbnails: full logo URLs live only in the TV service store.
   Boot restore never fetched them (only playlist load did), and
   localStorage drops >3000 entries, so after reinstall/boot every
   card fell back to initials. Load behind Home, merge, re-render. */
function refreshLogoView(){
 if(document.querySelector('#view-browse.active')&&!playerOpen()){
  var keep=nav.currentId();search();if(keep)refreshNav(keep);}}
/* Keys for the channels on screen / saved country, variants incl. */
function relevantLogoKeys(){
 var rows=catalogue;
 if(window.KanalistoStartCache&&catalogue.length)
  rows=KanalistoStartCache.selectRows(catalogue,prefs,function(c){
   if(window.KanalistoCountry&&!c.country)
    KanalistoCountry.annotate(c);},5000);
 if(startCacheSnapshot&&startCacheSnapshot.rows)
  rows=rows.concat(startCacheSnapshot.rows);
 var seen={},keys=[];
 rows.forEach(function(c){
  [c].concat(c.variants||[]).forEach(function(v){
   var k=String(v.name||'').trim().toLowerCase()+'|'+
    String(v.group||'').trim().toLowerCase();
   if(k!=='|'&&!seen[k]){seen[k]=1;keys.push(k);}});});
 return keys.slice(0,5000);}
function loadLogosBehind(){
 if(logosLoading||!window.KanalistoTvService||
  !KanalistoTvService.available())return;
 logosLoading=true;
 (function retry(attempt){
  return KanalistoTvService.ping(KanalistoBoot.TIMEOUTS.pingMs)
   .then(function(pong){
    if(!pong){
     if(attempt<6)return new Promise(function(r){window.setTimeout(r,3000);})
      .then(function(){return retry(attempt+1);});
     return null;}
    /* Relevant (Portugal) logos in one call first, then the full
       map paging behind, merging + repainting per page. */
    var keys=relevantLogoKeys();
    var first=(keys.length&&KanalistoTvService.getLocalLogosKeys)
     ?KanalistoTvService.getLocalLogosKeys(keys).then(function(r){
       if(r&&mergeLogos(r.entries))refreshLogoView();})
     :Promise.resolve();
    return first.then(function(){
     var lastPaint=0;
     return fetchServiceLogos(0,{},function(entries){
      if(mergeLogos(entries)&&Date.now()-lastPaint>800){
       lastPaint=Date.now();refreshLogoView();}});});});})(0)
 .then(function(logos){
  if(mergeLogos(logos))refreshLogoView();})
 .catch(function(){})
 .then(function(){logosLoading=false;});}
function persistLocalLogos(){
 /* 40k logo entries stringified = another main-thread freeze. */
 try{if(Object.keys(localLogos).length<=3000)
  localStorage.setItem('kanalisto.localLogos',JSON.stringify(localLogos));
  else localStorage.removeItem('kanalisto.localLogos');}catch(e){}}
/* Relay purposes (all end-to-end encrypted, backend sees ciphertext):
   tv-fetch {playlistUrl,providerBase,username,password} — TV downloads
   from the provider itself; credentials {providerBase,username,
   password} — TV loads locally from those credentials; encrypted-
   import {channels,credentials} — phone-parsed catalogue, set local.
   In every case the catalogue ends up ONLY on this TV. */
function playlistUrlForCreds(creds){
 if(creds.playlistUrl)return creds.playlistUrl;
 if(creds.providerBase&&creds.username&&creds.password)
  return String(creds.providerBase).replace(/\/+$/,'')+
   '/get.php?username='+encodeURIComponent(creds.username)+
   '&password='+encodeURIComponent(creds.password)+
   '&type=m3u_plus&output=ts';
 return '';}
function fetchServiceRowsEarly(){
 var openedSync=false;
 return fetchServiceCataloguePages(0,[],function(n,total,rows){
  if(!openedSync&&rows.length>250){openedSync=true;
   setCatalogue(rows.slice(),'Your catalogue');
   localStorage.setItem('kanalisto.ready','1');}});}
function loadPlaylistLocally(payload){
 var creds={providerBase:payload.providerBase||'',
  username:payload.username||'',password:payload.password||''};
 var playlistUrl=playlistUrlForCreds(
  {playlistUrl:payload.playlistUrl,providerBase:creds.providerBase,
   username:creds.username,password:creds.password});
 if(!playlistUrl&&!creds.username)
  return Promise.reject(new Error('No playlist URL or credentials received.'));
 /* TV does the heavy lifting: the packaged Node JS service downloads
    natively (no browser CORS), parses/indexes locally, stores
    credentials + catalogue TV-only. Fall back to in-browser fetch
    only if the service is unavailable (older package / non-webOS). */
 setPairStatus('Downloading playlist on this TV…');
 var serviceLoad=(window.KanalistoTvService&&KanalistoTvService.available())
  ?KanalistoTvService.ping().then(function(pong){
     if(!pong)throw new Error('TV service unavailable');
     return KanalistoTvService.loadPlaylist({
      playlistUrl:playlistUrl,providerBase:creds.providerBase,
      username:creds.username,password:creds.password
     },function(st){
      if(st.stage==='xtream_auth')setPairStatus('Signing in to provider (Xtream)…');
      else if(st.stage==='xtream_live')setPairStatus('Loading live channels (Xtream)…');
      else if(st.stage==='xtream_vod')setPairStatus('Loading movies… '+st.channels+' so far');
      else if(st.stage==='xtream_series')setPairStatus('Loading series… '+st.channels+' so far');
      else if(st.stage==='downloading')setPairStatus('Downloading playlist on this TV… '+
       Math.round((st.bytes||0)/1048576*10)/10+' MB');
      else if(st.stage==='parsing')setPairStatus('Reading channels on this TV…');
     }).then(function(result){
      var got=result.credentials||creds;
      storeCredentials(got.providerBase,got.username,got.password);
      return fetchServiceLogos(0,{}).then(function(logos){
       mergeLogos(logos);
       return fetchServiceRowsEarly();});
     });
   })
  :Promise.reject(new Error('TV service unavailable'));
 return serviceLoad.catch(function(serviceError){
  if(serviceError&&serviceError.code&&serviceError.code!=='')
   throw serviceError;
  setPairStatus('Downloading playlist on this TV…');
  /* No native service (Samsung): Xtream API from the TV web
     app first (live+movies+series), M3U download as fallback.
     Rows stay local; nothing is uploaded to the backend. */
  var xtreamLoad=(window.KanalistoXtream&&creds.username)?
   browserXtreamLoad(creds,function(stage,n){
    setPairStatus(stage==='xtream_vod'?'Loading movies… '+n+' so far'
     :stage==='xtream_series'?'Loading series… '+n+' so far'
     :stage==='xtream_live'?'Loading live channels (Xtream)…'
     :'Signing in to provider (Xtream)…');})
    .then(function(result){return result.channels;})
   :Promise.reject(new Error('no xtream login'));
  return xtreamLoad.catch(function(){
   return KanalistoPlaylistFetch.fetchAndParse(
    {playlistUrl:playlistUrl,providerBase:creds.providerBase,
     username:creds.username,password:creds.password})
   .then(function(result){
    storeCredentials(result.providerBase,result.username,result.password);
    if(result.localLogos)mergeLogos(result.localLogos);
    return result.channels;});});
 });}
/* No relay waiting: ready comes from the local catalogue only —
   service store first, then the in-memory/secure-store catalogue,
   then a local provider reload from TV-stored credentials. */
function localCatalogueRows(){
 if(window.KanalistoTvService&&KanalistoTvService.available()){
  return KanalistoTvService.ping().then(function(pong){
   if(pong&&pong.channels>0)return fetchServiceRowsEarly();
   if(pong&&pong.hasCredentials&&catalogue.length<=250)
    return KanalistoTvService.refreshPlaylist({}).then(function(result){
     var creds=result&&result.credentials;
     if(creds)storeCredentials(creds.providerBase,creds.username,
      creds.password);
     return fetchServiceRowsEarly();});
   if(catalogue.length>250&&!/^(Demo|Sample)/.test(source))
    return catalogue;
   if(tvUsername)return loadPlaylistLocally(tvCreds());
   return null;}).catch(function(){
   if(catalogue.length>250&&!/^(Demo|Sample)/.test(source))
    return catalogue;
   if(tvUsername)return loadPlaylistLocally(tvCreds());
   return null;});}
 if(catalogue.length>250&&!/^(Demo|Sample)/.test(source))
  return Promise.resolve(catalogue);
 if(tvUsername)return loadPlaylistLocally(tvCreds());
 return Promise.resolve(null);}
var onboardingBusySince=0;
function processPlaylist(){
 /* Watchdog (0.6.89): a hung load must not block relay pickup
    forever — after 90s a fresh pickup may re-enter (relay ack
    happens only after decrypt, so re-entry is safe). */
 if(onboardingBusy&&Date.now()-onboardingBusySince<90000)return;
 onboardingBusy=true;onboardingBusySince=Date.now();
 setPairStatus('Playlist received — loading catalogue…');
 var tvFetch=false,sourcePayload=false;
 apiRetry('/devices/'+deviceId+'/credential-relay').then(function(relay){
  var purpose=relay.purpose||'';
  return KanalistoCrypto.decryptRelay(relay).then(function(payload){
   var creds=payload.credentials||payload;
   /* Source batch payloads carry no playlist credentials: storing
      undefined here wiped the TV playlist login (0.6.75). */
   if(creds.providerBase||creds.username||payload.playlistUrl)
    storeCredentials(creds.providerBase||payload.providerBase,
     creds.username||payload.username,creds.password||payload.password);
   return apiRetry('/devices/'+deviceId+'/credential-relay/ack',
    {method:'POST',body:JSON.stringify({relayId:relay.relayId})}).catch(function(){})
   .then(function(){
    if(payload.deviceSync){
     sourcePayload=true;
     return applyDeviceSyncBundle(payload.deviceSync);}
    if(payload.sourceRemove){
     sourcePayload=true;
     sourceConfigs=sourceConfigs.filter(function(c){
      return c.id!==payload.sourceRemove;});
     persistSourceConfigs();
     return refreshSources().then(function(){return [];});}
    if(Array.isArray(payload.sourceConfigs)){
     sourcePayload=true;
     return addSourceConfigs(payload.sourceConfigs,
      payload.replaceSourceTypes);}
    if(payload.sourceConfig){
     sourcePayload=true;return addSourceConfig(payload.sourceConfig);}
    if(purpose==='encrypted-import'||Array.isArray(payload.channels)){
     if(payload.localLogos)mergeLogos(payload.localLogos);
     return payload.channels||[];}
    /* tv-fetch and credentials both load on this TV; credentials
       simply has no playlistUrl, so one is built from the login. */
    tvFetch=true;
    return loadPlaylistLocally({
     playlistUrl:payload.playlistUrl||creds.playlistUrl,
     providerBase:creds.providerBase||payload.providerBase,
     username:creds.username||payload.username,
     password:creds.password||payload.password});
   });
  });
 }).catch(function(e){
  if(/No credential relay|already delivered/.test(e.message))
   return localCatalogueRows();
  throw e;
 }).then(function(rows){
  if(!rows||!rows.length){
   if(sourcePayload){
    /* Authoritative empty sync pruned everything: still ready. */
    localStorage.setItem('kanalisto.ready','1');
    scheduleSnapshotUpload();
    return apiRetry('/devices/'+deviceId+'/onboarding/ready',
     {method:'POST',body:'{}'}).catch(function(){});}
   setPairStatus('Phone paired. Add a provider on your phone — the Sources tab opens automatically.');
   return null;}
  if(catalogue.length>250&&rows.length>=catalogueIndex.rawCount())
   mergeCatalogueBehind(rows);
  else if(rows.length&&rows[0].sourceType&&catalogue.length&&
   !/^(Demo|Sample)/.test(source))mergeCatalogueBehind(rows);
  else setCatalogue(rows,'Your catalogue');
  localStorage.setItem('kanalisto.ready','1');
  setPairStatus('Ready — '+catalogue.length+' channels.');
  scheduleSnapshotUpload();fetchTrending();
  return apiRetry('/devices/'+deviceId+'/onboarding/ready',{method:'POST',body:'{}'}).catch(function(){});
 }).catch(function(e){
  if(isLostDevice(e)){recoverLostDevice();return;}
  if(sourcePayload){
   /* Source failure must stay visible (0.6.82): success-wins masked
      56 YouTube feeds all failing behind a healthy playlist. */
   setPairStatus('Source failed: '+safeErrorMessage(e),false);
   api('/devices/'+deviceId+'/onboarding/error',{method:'POST',
    body:JSON.stringify({message:safeErrorMessage(e),
     code:e.code||(/illegal invocation/i.test(String(e&&e.message||e))
      ?'source_unreachable':null)})}).catch(function(){});
   return;}
  if(catalogue.length>250&&!/^(Demo|Sample)/.test(source)){
   /* Channels arrived despite the error: success wins, no error
      report to the phone, confirm ready so stale errors clear. */
   localStorage.setItem('kanalisto.ready','1');
   setPairStatus('Ready \u2014 '+catalogue.length+' channels.',false);
   apiRetry('/devices/'+deviceId+'/onboarding/ready',{method:'POST',body:'{}'}).catch(function(){});
   return;}
  setPairStatus('Loading failed: '+safeErrorMessage(e)+(e.code?' (code: '+e.code+')':''),false);
  if(tvFetch){ /* tell the phone; it offers upload/paste instead */
   api('/devices/'+deviceId+'/onboarding/error',{method:'POST',
    body:JSON.stringify({message:safeErrorMessage(e),
     code:e.code||(/illegal invocation/i.test(String(e&&e.message||e))
      ?'source_unreachable':null)})}).catch(function(){});}
 }).then(function(){onboardingBusy=false;});
}
function fetchServiceCataloguePages(offset,acc,onProgress){
 /* First page small + relevant-country live first (service orders
    it): Home opens on Portugal channels without transferring/
    indexing 5,000 combined rows (variants included) up front. */
 var limit=offset===0?1000:5000;
 var filter={kind:'live',country:preferredCountry()||country!=='All'
  ?(preferredCountry()||country):null};
 return KanalistoTvService.getChannelsPage(offset,limit,
   KanalistoBoot.TIMEOUTS.servicePageMs,filter).then(function(page){
  var batch=page.channels||[];var rows=acc.concat(batch);
  var pg=KanalistoBoot.paging(offset,batch.length,limit,page.total,rows.length);
  if(onProgress)onProgress(rows.length,pg.total,rows);
  if(!pg.done)return yieldPage(function(){
   return fetchServiceCataloguePages(pg.nextOffset,rows,onProgress);});
  return rows;});}
var prefsDiag={updatedAt:prefsUpdatedAt||null,source:'local',
 lastPollAt:null,lastError:null,applied:0};
function prefsDiagLine(){
 return 'Prefs: v '+(prefsDiag.updatedAt||'none')+' \u00b7 '+
  prefsDiag.source+' \u00b7 default '+(preferredCountry()||'All')+
  ' \u00b7 visible '+((prefs.visibleCountries||[]).join(',')||'all')+
  ' \u00b7 hideOther '+(prefs.hideOtherCountries?'yes':'no')+
  ' \u00b7 showing '+country+' \u00b7 device '+
  String(deviceId||'none').slice(-6)+
  ' \u00b7 applied '+prefsDiag.applied+
  ' \u00b7 last poll '+(prefsDiag.lastPollAt||'never')+
  (prefsDiag.lastError?' \u00b7 error '+prefsDiag.lastError:'');}
function applyPreferences(next,updatedAt,source){
 prefsDiag.updatedAt=updatedAt||prefsDiag.updatedAt;
 prefsDiag.source=source||'encrypted';prefsDiag.applied++;
 var prevDefault=prefs.defaultCountry||null;
 prefsVersion++;invalidateCaches();prefs=next;prefsUpdatedAt=updatedAt||prefsUpdatedAt;
 try{localStorage.removeItem('kanalisto.prefs');
  localStorage.setItem('kanalisto.prefsUpdatedAt',prefsUpdatedAt);}catch(e){}
 saveCountryPrefs();
 if(window.KanalistoSecureStore)
  KanalistoSecureStore.set('prefs',{prefs:prefs,updatedAt:prefsUpdatedAt});
 if(Array.isArray(prefs.favourites)){
  favourites=prefs.favourites.slice();
  if(window.KanalistoSecureStore)
   KanalistoSecureStore.set('favourites',favourites);
  if(!(window.KanalistoSecureStore&&KanalistoSecureStore.locked))
   try{localStorage.removeItem('kanalisto.favourites');}catch(e){}}
 /* Browser config must visibly propagate: saving Portugal-only /
    default PT switches the TV to PT even if it was on All, and a
    now-hidden current country falls back to the default. */
 if(preferredCountry()!==prevDefault)country='All';
 enforceCountrySelection(true);
 if(group!=='All'&&((prefs.hiddenTopics||[]).indexOf(group)>=0||
  (prefs.hiddenGroups||[]).indexOf(group)>=0))group='All';
 /* Duplicate country/topic/order subset to the account sync record
    (never favourites/groups/titles) so other TVs/phones restore. */
 if(source!=='sync')pushSyncPreferences();
 renderCountries();renderGroups();search();
 persistStartCacheSoon();preloadRelevantIconsSoon();
 scheduleSyncBundleUpload();
 var keep=nav.currentId();if(keep)refreshNav(keep);}
/* Sync preferences (country/topic/order only): the backend stores
   ONLY this allowlisted subset for the account; this TV keeps its
   own local duplicate (prefs + countryPrefs + start cache) and
   merges the synced subset over it, preserving device-local
   favourites/groups. Restores Portugal/topic choices after
   reinstall/re-pair even before the phone resends encrypted prefs.
   Titles/favourites/groups/credentials are never sent. */
var SYNC_PREF_FIELDS=['defaultCountry','visibleCountries','countryOrder',
 'hideOtherCountries','hiddenTopics','topicOrder'];
var syncPrefsUpdatedAt=localStorage.getItem('kanalisto.syncPrefsUpdatedAt')||'';
function syncPrefsSubset(source){
 var out={};
 SYNC_PREF_FIELDS.forEach(function(k){out[k]=source?source[k]:undefined;});
 out.defaultCountry=out.defaultCountry||null;
 out.visibleCountries=Array.isArray(out.visibleCountries)?
  out.visibleCountries:null;
 out.countryOrder=Array.isArray(out.countryOrder)?out.countryOrder:[];
 out.hideOtherCountries=!!out.hideOtherCountries;
 out.hiddenTopics=Array.isArray(out.hiddenTopics)?out.hiddenTopics:[];
 out.topicOrder=Array.isArray(out.topicOrder)?out.topicOrder:[];
 return out;}
function hasSyncPrefs(subset){
 return !!(subset&&(subset.defaultCountry||
  (subset.visibleCountries&&subset.visibleCountries.length)||
  subset.countryOrder.length||subset.hiddenTopics.length||
  subset.topicOrder.length));}
function pushSyncPreferences(){
 if(!deviceId||!deviceToken)return Promise.resolve(null);
 var subset=syncPrefsSubset(prefs);
 if(!hasSyncPrefs(subset))return Promise.resolve(null);
 return api('/devices/'+deviceId+'/sync-preferences',{method:'PUT',
  body:JSON.stringify({preferences:subset,
   updatedAt:prefsUpdatedAt||new Date().toISOString()})})
 .then(function(res){
  if(res&&res.updatedAt){syncPrefsUpdatedAt=res.updatedAt;
   try{localStorage.setItem('kanalisto.syncPrefsUpdatedAt',
    syncPrefsUpdatedAt);}catch(e){}}
  return res;}).catch(function(){return null;});}
function pollSyncPreferences(){
 if(!deviceId||!deviceToken)return Promise.resolve(null);
 return api('/devices/'+deviceId+'/sync-preferences').then(function(data){
  if(!data||!data.preferences){
   /* First sync for this account: seed backend from this TV's
      local duplicate so other devices restore from it. */
   return pushSyncPreferences();}
  if(data.updatedAt&&data.updatedAt===syncPrefsUpdatedAt)return null;
  /* This TV's local duplicate is newer: push it up instead. */
  if(prefsUpdatedAt&&data.updatedAt&&prefsUpdatedAt>data.updatedAt&&
   hasSyncPrefs(syncPrefsSubset(prefs)))return pushSyncPreferences();
  var subset=syncPrefsSubset(data.preferences);
  var merged={};Object.keys(prefs).forEach(function(k){merged[k]=prefs[k];});
  SYNC_PREF_FIELDS.forEach(function(k){merged[k]=subset[k];});
  var changed=JSON.stringify(syncPrefsSubset(prefs))!==
   JSON.stringify(subset);
  syncPrefsUpdatedAt=data.updatedAt||syncPrefsUpdatedAt;
  try{localStorage.setItem('kanalisto.syncPrefsUpdatedAt',
   syncPrefsUpdatedAt);}catch(e){}
  /* Apply when newer than local prefs, or when local has no country
     choice yet (fresh reinstall stranded on All). */
  if(changed&&((data.updatedAt||'')>=(prefsUpdatedAt||'')||
   !prefs.defaultCountry))
   applyPreferences(merged,data.updatedAt,'sync');
  return data;}).catch(function(){return null;});}
var prefsPolling=false,lastPrefsCiphertext='';
function pollPreferences(){
 if(!deviceId||prefsPolling)return;prefsPolling=true;
 (function tick(){
  api('/devices/'+deviceId+'/preferences').then(function(data){
   prefsDiag.lastPollAt=new Date().toISOString();
   prefsDiag.lastError=null;
   /* Encrypted only: no encryptedPreferences = keep local prefs.
      Plaintext preferences are never read or applied. */
   if(!data||!data.encryptedPreferences)return null;
   var cipher=data.encryptedPreferences.ciphertext||'';
   if(cipher&&cipher===lastPrefsCiphertext)return null;
   return KanalistoCrypto.decryptRelay(data.encryptedPreferences)
   .then(function(next){
    lastPrefsCiphertext=cipher;
    if(!next||typeof next!=='object')return;
    /* Content OR version change applies: same updatedAt with
       different local prefs (stale cache) must not strand the TV. */
    var changed=data.updatedAt!==prefsUpdatedAt||
     JSON.stringify(next)!==JSON.stringify(prefs);
    if(changed)applyPreferences(next,data.updatedAt,'encrypted');
    else{prefsDiag.updatedAt=data.updatedAt||prefsDiag.updatedAt;
     prefsDiag.source='encrypted';}
   });
  }).catch(function(e){
   prefsDiag.lastPollAt=new Date().toISOString();
   prefsDiag.lastError=(e&&e.status?e.status+' ':'')+
    String(e&&e.message||e).slice(0,80);})
  .then(function(){return pollSyncPreferences();})
  .then(function(){window.setTimeout(tick,5000);});})();}
var onboardingPolling=false;
var onboardingErrorSeen=null,onboardingErrorSeenAt=0;
function pollOnboarding(){
 /* Single chain (0.6.76): every boot/createPairing/adopt call
    used to spawn another 3s poll chain, multiplying requests
    and code regeneration. */
 if(!deviceId||onboardingPolling)return;
 onboardingPolling=true;
 (function tick(){
  if(!deviceId){onboardingPolling=false;return;}
  api('/devices/'+deviceId+'/onboarding').then(function(st){
  lostDeviceFailures=0;
  /* Live re-pair code owns Pair UI: old claimed device verdicts
     (paired_waiting_playlist -> "Paired") must not overwrite it.
     Relay pickup still runs so a source sync is not lost. */
  if(pairingCodeActive()&&st.onboardingStatus!=='loading_playlist'&&
   !st.credentialRelayPending)return;
  /* Relay pickup FIRST (0.6.89): paired_waiting_playlist +
     credentialRelayPending used to enter the paired branch and
     never reach pickup — phone waited, relay unconsumed. */
  if(st.credentialRelayPending||
   st.onboardingStatus==='loading_playlist'||
   st.onboardingStatus==='loading_catalogue'){
   setPairStatus('Receiving sources from your phone\u2026',true);
   processPlaylist();return;}
  if(st.onboardingStatus==='waiting_pair'){
   if(!hasPairCode||(Date.now()>pairingExpiresAt&&pairingExpiresAt)){createPairing();return;}
   setPairStatus('Waiting for your phone…');
  }else if(st.onboardingStatus==='paired_waiting_playlist'){
   $('pairCode').textContent='Paired';
   if(st.onboardingError&&hasRealCatalogue()){
    /* Channels are loaded: this error came from a source sync (or
       is stale from before an update), not the playlist — never
       label it "Playlist failed" (0.6.88 screenshot: 365 Portugal
       channels + "Playlist failed: Illegal invocation"). Show the
       source verdict briefly so the phone can read it, then
       self-heal to ready, clearing the stale backend error. */
    if(onboardingErrorSeen!==st.onboardingError){
     onboardingErrorSeen=st.onboardingError;
     onboardingErrorSeenAt=Date.now();}
    if(Date.now()-onboardingErrorSeenAt>35000){
     onboardingErrorSeen=null;
     localStorage.setItem('kanalisto.ready','1');
     apiRetry('/devices/'+deviceId+'/onboarding/ready',
      {method:'POST',body:'{}'}).catch(function(){});
     setPairStatus('Ready \u2014 '+catalogue.length+' channels.',false);
    }else setPairStatus('Source failed: '+
     safeErrorMessage(st.onboardingError),false);
   }else setPairStatus(st.onboardingError
    ?('Playlist failed: '+safeErrorMessage(st.onboardingError))
    :'Phone paired. Add a provider on your phone — the Sources tab opens automatically.');
  }else if(st.onboardingStatus==='ready'){
   if(localStorage.getItem('kanalisto.ready')!=='1')processPlaylist();
  }
 }).catch(function(e){
  if(isLostDevice(e))recoverLostDevice();
  else setPairStatus('Connecting… waking server if needed.');})
 .then(function(){window.setTimeout(tick,3000);});
 })();
}
/* ---- blinded trending + encrypted snapshot (zero metadata) ---- */
var trendingEpoch=null; /* {epochId,epochKey,threshold} memory only */
var trendingTokenCache=null; /* per epochId + catalogue version */
var trendingConsentSynced='';
var trendingRefetchTimer=null;
function ensureTrendingConsent(enabled){
 if(!deviceId||!deviceToken)return Promise.resolve(false);
 var key=deviceId+':'+(enabled?'1':'0');
 if(trendingConsentSynced===key)return Promise.resolve(true);
 return api('/devices/'+deviceId+'/trending-consent',
  {method:'PUT',body:JSON.stringify({enabled:!!enabled})})
  .then(function(){trendingConsentSynced=key;return true;})
  .catch(function(){return false;});}
function fetchTrending(){
 if(!deviceId||!deviceToken||!window.KanalistoTrending)
  return Promise.resolve();
 return api('/trending').then(function(d){
  if(!d||!d.epochId||!d.epochKey)return null;
  trendingEpoch={epochId:d.epochId,epochKey:d.epochKey,
   threshold:d.threshold||0};
  var epochId=d.epochId,version=catalogueIndex.version();
  var cached=trendingTokenCache;
  var tokensP=(cached&&cached.epochId===epochId&&
   cached.catalogueVersion===version)?Promise.resolve(cached)
   :KanalistoTrending.computeTokens(catalogue,d.epochKey,{
     isStale:function(){return !trendingEpoch||
      trendingEpoch.epochId!==epochId||
      catalogueIndex.version()!==version;}})
    .then(function(res){
     if(res.stale)return null;
     trendingTokenCache={epochId:epochId,catalogueVersion:version,
      tokenToRow:res.tokenToRow,rowKeyToToken:res.rowKeyToToken};
     return trendingTokenCache;});
  return tokensP.then(function(cache){
   if(!cache){scheduleTrendingRefresh();return;}
   trending=KanalistoTrending.mapTrending(d.trending||[],
    cache.tokenToRow,{threshold:trendingEpoch.threshold,limit:20});
   if(section==='home'&&!$('search').value&&group==='All'&&
    document.querySelector('#view-browse.active'))renderHome();});
 }).catch(function(){});}
function scheduleTrendingRefresh(){
 if(trendingRefetchTimer)return;
 trendingRefetchTimer=window.setTimeout(function(){
  trendingRefetchTimer=null;fetchTrending();},3000);}
/* Consented play event: PUT consent first, then POST {epochId,token}
   only. No title/group ever leaves this TV. */
function reportTrendingPlay(c){
 if(!shareTrending||!deviceId||!window.KanalistoTrending)return;
 ensureTrendingConsent(true).then(function(ok){
  if(!ok||!shareTrending)return null;
  var epochP=trendingEpoch?Promise.resolve(trendingEpoch)
   :fetchTrending().then(function(){return trendingEpoch;});
  return epochP.then(function(epoch){
   if(!epoch)return null;
   var cache=trendingTokenCache;
   var token=cache&&cache.epochId===epoch.epochId&&
    cache.rowKeyToToken[KanalistoTrending.rowKey(c)];
   var tokenP=token?Promise.resolve(token)
    :KanalistoTrending.tokenForTitle(epoch.epochKey,
      c.displayName||c.name);
   return tokenP.then(function(tok){
    if(!tok)return null;
    return api('/devices/'+deviceId+'/trending/play',
     {method:'POST',body:JSON.stringify(
      {epochId:epoch.epochId,token:tok})}).catch(function(){});});
  });}).catch(function(){});}
function renderTrendingToggle(){$('trendingToggle').textContent=
 'Share anonymous popularity: '+(shareTrending?'on':'off');}
$('trendingToggle').onclick=function(){shareTrending=!shareTrending;
 localStorage.setItem('kanalisto.shareTrending',shareTrending?'1':'0');
 if(deviceId)ensureTrendingConsent(shareTrending);
 renderTrendingToggle();};
/* Encrypted catalogue snapshot for the phone: slim rows, gzip when
   available, encrypted to the phone public key, ciphertext chunked
   at 300k and posted sequentially. No phone key = no upload. */
var snapshotUploader=window.KanalistoSnapshot?
 KanalistoSnapshot.createUploader({
  getPhoneKey:function(){
   if(!deviceId||!deviceToken)return Promise.resolve(null);
   return api('/devices/'+deviceId+'/phone-key')
    .catch(function(){return null;});},
  encrypt:function(publicKeyJwk,payload){
   return KanalistoCrypto.encryptForPublicKey(publicKeyJwk,payload);},
  postChunk:function(body){
   return api('/devices/'+deviceId+'/snapshot/chunks',
    {method:'POST',body:JSON.stringify(body)});},
  getRows:function(){
   if(/^(Demo|Sample)/.test(source))return [];
   return KanalistoSnapshot.slimRowsAsync(catalogue,{
    logoOf:function(c){return window.KanalistoPoster?
     KanalistoPoster.logoUrl(c,{providerBase:providerBase,
      localLogos:localLogos,localLogosByName:localLogosByName,
      brokenLogos:brokenLogos}):'';},
    yearOf:function(c){return window.KanalistoDisplay?
     KanalistoDisplay.vodYear(c.displayName||c.name):0;}});},
  getPrefs:function(){return prefs;},
  debounceMs:4000}):null;
var snapshotPending=false,snapshotPendingTimer=null;
function scheduleSnapshotUpload(){
 if(typeof playerFullscreen==='function'&&playerFullscreen()){
  /* Defer while a stream starts, but never indefinitely: a user who
     keeps watching left the phone waiting forever (snapshot only
     flushed on player close). Upload is chunked/yielding, so flush
     after 45s even if still playing. */
  snapshotPending=true;
  if(!snapshotPendingTimer)snapshotPendingTimer=window.setTimeout(function(){
   snapshotPendingTimer=null;
   if(snapshotPending){snapshotPending=false;
    if(snapshotUploader&&deviceId)snapshotUploader.uploadNow();}
  },45000);
  return;}
 if(snapshotUploader&&deviceId)snapshotUploader.schedule();}
function uploadSnapshotNow(){
 if(snapshotUploader&&deviceId)snapshotUploader.uploadNow();}
/* Device-to-device sync (0.6.98): this TV's sources, playlist
   login, favourites, hidden items and customize prefs are bundled,
   encrypted to the paired phone's key, and relayed as ciphertext
   (backend ack-deletes after the phone decrypts it into its
   encrypted local store). The phone re-encrypts the bundle to a
   new/other TV only after the user approves restore there, or to
   already-set-up TVs as ongoing sync. Nothing readable, and no
   long-lived copy, ever sits on Kanalisto servers. */
var syncBundleTimer=null,syncBundleUploading=false;
var lastSyncBundleHash='';
try{lastSyncBundleHash=
 localStorage.getItem('kanalisto.syncBundleHash')||'';}catch(e){}
function syncBundleContent(){
 if(!window.KanalistoDeviceSync)return null;
 var prefsCopy={};Object.keys(prefs||{}).forEach(function(k){
  prefsCopy[k]=prefs[k];});
 prefsCopy.favourites=(favourites||[]).slice();
 return KanalistoDeviceSync.buildBundle({
  updatedAt:new Date().toISOString(),
  originDeviceId:deviceId||null,
  originName:(window.KanalistoPlatform&&
   KanalistoPlatform.deviceName)||'TV',
  playlist:tvUsername?{providerBase:providerBase,
   username:tvUsername,password:tvPassword}:null,
  sourceConfigs:sourceConfigs||[],
  prefs:prefsCopy,
  favourites:favourites||[]});}
function syncBundleHash(bundle){
 var copy={};Object.keys(bundle).forEach(function(k){
  if(k!=='updatedAt'&&k!=='originDeviceId'&&k!=='originName')
   copy[k]=bundle[k];});
 var text=JSON.stringify(copy),hash=0;
 for(var i=0;i<text.length;i++)
  hash=((hash<<5)-hash+text.charCodeAt(i))|0;
 return String(hash)+':'+text.length;}
function scheduleSyncBundleUpload(){
 if(!deviceId||!deviceToken||!window.KanalistoDeviceSync)return;
 if(syncBundleTimer)window.clearTimeout(syncBundleTimer);
 syncBundleTimer=window.setTimeout(function(){
  syncBundleTimer=null;uploadSyncBundleNow(false);},6000);}
function uploadSyncBundleNow(force){
 if(!deviceId||!deviceToken||syncBundleUploading||
  !window.KanalistoDeviceSync)return Promise.resolve(false);
 if(typeof playerFullscreen==='function'&&playerFullscreen()&&!force){
  /* Small payload, but stream stability is requirement 1:
     retry after playback instead of competing with it. */
  if(syncBundleTimer)window.clearTimeout(syncBundleTimer);
  syncBundleTimer=window.setTimeout(function(){
   syncBundleTimer=null;uploadSyncBundleNow(false);},45000);
  return Promise.resolve(false);}
 var bundle=syncBundleContent();
 if(!bundle||!KanalistoDeviceSync.hasSources(bundle))
  return Promise.resolve(false);
 var hash=syncBundleHash(bundle);
 if(!force&&hash===lastSyncBundleHash)return Promise.resolve(false);
 syncBundleUploading=true;
 return api('/devices/'+deviceId+'/phone-key').then(function(res){
  var key=res&&res.publicKeyJwk;
  if(!key)return false;
  return KanalistoCrypto.encryptForPublicKey(key,bundle)
  .then(function(envelope){
   return api('/devices/'+deviceId+'/sync-bundle',
    {method:'PUT',body:JSON.stringify(envelope)});})
  .then(function(){
   lastSyncBundleHash=hash;
   try{localStorage.setItem('kanalisto.syncBundleHash',hash);
    localStorage.setItem('kanalisto.syncBundleUpdatedAt',
     bundle.updatedAt);}catch(e){}
   return true;});
 }).catch(function(){return false;})
 .then(function(ok){syncBundleUploading=false;return ok;});}
function applyDeviceSyncBundle(raw){
 var bundle=window.KanalistoDeviceSync?
  KanalistoDeviceSync.sanitizeBundle(raw):null;
 if(!bundle)return Promise.resolve([]);
 var appliedAt='';
 try{appliedAt=
  localStorage.getItem('kanalisto.syncBundleUpdatedAt')||'';}catch(e){}
 var hasLocal=!!tvUsername||(sourceConfigs||[]).length>0;
 if(hasLocal&&appliedAt&&bundle.updatedAt<appliedAt){
  setPairStatus('Sync bundle is older than this TV \u2014 kept local sources.');
  return Promise.resolve(sourceRows||[]);}
 setPairStatus('Restoring sources and settings from your other device\u2026',true);
 if(bundle.prefs){
  var next={};Object.keys(bundle.prefs).forEach(function(k){
   next[k]=bundle.prefs[k];});
  next.favourites=bundle.favourites.slice();
  applyPreferences(next,bundle.updatedAt,'device-sync');}
 else if(bundle.favourites.length){
  favourites=bundle.favourites.slice();
  if(window.KanalistoSecureStore)
   KanalistoSecureStore.set('favourites',favourites);}
 sourceConfigs=(bundle.sourceConfigs||[]).map(function(rawCfg){
  return KanalistoSources.normalizeConfig(rawCfg);});
 persistSourceConfigs();
 try{localStorage.setItem('kanalisto.syncBundleUpdatedAt',
  bundle.updatedAt);}catch(e){}
 lastSyncBundleHash=syncBundleHash(bundle);
 try{localStorage.setItem('kanalisto.syncBundleHash',
  lastSyncBundleHash);}catch(e){}
 var sourceLoad=refreshSources().catch(function(){return [];});
 if(!bundle.playlist){
  return sourceLoad.then(function(rows){
   if(sourceConfigs.length&&!rows.length){
    var detail=sourceConfigs.map(function(c){
     return c.name+': '+(sourceErrors[c.id]||'no titles');}).join('; ');
    throw new Error('Restored sources but no content loaded ('+
     detail+').');}
   setPairStatus('Ready \u2014 restored '+sourceConfigs.length+
    ' source'+(sourceConfigs.length===1?'':'s')+' from your other device.');
   return rows;});}
 storeCredentials(bundle.playlist.providerBase,
  bundle.playlist.username,bundle.playlist.password);
 return loadPlaylistLocally({
  playlistUrl:bundle.playlist.playlistUrl,
  providerBase:bundle.playlist.providerBase,
  username:bundle.playlist.username,
  password:bundle.playlist.password})
 .then(function(playlistRows){
  return sourceLoad.then(function(sourceRowsFresh){
   setPairStatus('Ready \u2014 restored playlist'+
    (sourceConfigs.length?' + '+sourceConfigs.length+' sources':'')+
    ' from your other device.');
   return (playlistRows||[]).concat(sourceRowsFresh||[]);});});}
function renderDiagnosticsToggle(){var b=$('diagnosticsToggle');
 if(b)b.textContent='Diagnostics: '+(showDiagnostics?'on':'off');}
var diagnosticsToggle=$('diagnosticsToggle');
if(diagnosticsToggle)diagnosticsToggle.onclick=function(){
 showDiagnostics=!showDiagnostics;
 localStorage.setItem('kanalisto.showDiagnostics',showDiagnostics?'1':'0');
 renderDiagnosticsToggle();
 if(!showDiagnostics)$('streamDiag').classList.add('hidden');};
renderDiagnosticsToggle();
/* Settings > Account: paired account email, device, catalogue, versions,
   storage mode. No credentials are ever shown. */
var APP_VERSION='0.6.98';
/* Installed version visible everywhere: header (home/browse), side rail,
   pairing screen, settings About. Service version appended when it answers. */
function renderVersionBadges(serviceVersion){
 var label='v'+APP_VERSION+(serviceVersion?' · svc v'+serviceVersion:'');
 ['appVersion','sideVersion','pairVersion','aboutVersion'].forEach(function(id){
  var el=$(id);if(el)el.textContent=label;});}
function refreshServiceVersion(){
 if(window.KanalistoTvService&&KanalistoTvService.available()){
  KanalistoTvService.ping().then(function(pong){
   renderVersionBadges(pong&&pong.version);}).catch(function(){});}}
function fmtDate(iso){if(!iso)return '—';var d=new Date(iso);
 return isNaN(d)?'—':d.toLocaleString();}
function loadAccountInfo(){
 var box=$('accountInfo');if(!box)return;
 var local=['App version: '+APP_VERSION,
  'Country config: '+(countryRestricted()?
   preferredCountry()+' only':'default '+(preferredCountry()||'All'))+
   ' · showing '+country,
  prefsDiagLine(),startCacheDiagLine(),
  'Last boot: '+(lastBootReason||localStorage.getItem('kanalisto.lastBootReason')||'ok'),
  'Channels on this TV: '+catalogue.length+' ('+kindCounts().live+' live · '+
   kindCounts().movies+' movies · '+kindCounts().series+' series · '+
   (kindCounts().videos||0)+' videos)',
  logoDiagnostics()];
 if(!deviceId||!deviceToken){
  box.innerHTML=(hasLocalConfig()||hasRealCatalogue()
   ?'Re-pair phone in Pair tab — catalogue/settings on this TV are preserved.<br>'
   :'Not paired yet.<br>')+local.join('<br>');return;}
 box.textContent='Loading…';
 var serviceP=window.KanalistoTvService?KanalistoTvService.ping():Promise.resolve(null);
 Promise.all([api('/devices/'+deviceId+'/info'),serviceP]).then(function(r){
  var info=r[0],pong=r[1],lines=[];
  lines.push('Account: '+((info.account&&info.account.email)||
   're-pair phone in Pair tab — catalogue/settings on this TV are preserved'));
  lines.push('Device: '+(info.device.deviceName||'TV')+' · '+info.device.platform+
   ' · id '+String(info.device.deviceId).slice(0,8)+'…');
  lines.push('Catalogue: '+catalogue.length.toLocaleString()+
   ' channels on this TV only (never synced to the server)');
  lines.push(prefsDiagLine());
  lines.push(startCacheDiagLine());
  lines.push(logoDiagnostics());
  lines.push('App version: '+APP_VERSION+
   (pong&&pong.version?' · TV service: '+pong.version:''));
  lines.push('Server storage: '+(info.storage==='postgres'
   ?'Postgres (accounts persist)':'in-memory (resets on restart)'));
  box.innerHTML=lines.map(function(l){return escHtml(l);}).join('<br>');
 }).catch(function(){
  box.innerHTML=['Could not reach server.'].concat(local)
   .map(function(l){return escHtml(l);}).join('<br>');});}
function escHtml(s){return String(s).replace(/[&<>"]/g,function(c){
 return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c];});}
renderTrendingToggle();
var refreshBtn=$('refreshPlaylistBtn');
if(refreshBtn)refreshBtn.onclick=function(){refreshPlaylist();};
$('saveApi').onclick=function(){
 var v=$('apiBase').value.trim();
 if(v)localStorage.setItem('kanalisto.apiBase',v);else localStorage.removeItem('kanalisto.apiBase');
 $('apiStatus').textContent=v?'Advanced override saved.':'Using built-in server.';};
$('resetPairBtn').onclick=function(){
 ['kanalisto.deviceId','kanalisto.deviceToken','kanalisto.ready','kanalisto.catalogue',
  'kanalisto.startCache.v1','kanalisto.startCache.v2','kanalisto.prefs','kanalisto.prefsUpdatedAt',
  'kanalisto.providerBase','kanalisto.username','kanalisto.password','kanalisto.tvKeyJwk','kanalisto.localLogos','kanalisto.recent','kanalisto.countryPrefs','kanalisto.pendingPairing','kanalisto.installId']
  .forEach(function(k){localStorage.removeItem(k);});
 deviceId='';deviceToken='';providerBase='';tvUsername='';tvPassword='';hasPairCode=false;$('pairQr').innerHTML='';
 if(window.KanalistoSecureStore){
  KanalistoSecureStore.clear();
  KanalistoSecureStore.removeBlob&&KanalistoSecureStore.removeBlob('startCache');
  KanalistoSecureStore.removeBlob&&KanalistoSecureStore.removeBlob('catalogue');}
 startCacheSnapshot=null;instantStart=false;
 if(window.KanalistoTvService)KanalistoTvService.clear();
 catalogueIndex=window.KanalistoCatalogueIndex.create({});
 catalogue=catalogueIndex.list();
 indexRows((window.KANALISTO_SAMPLE||[]).slice());
 invalidateCaches();source='Demo catalogue (fake channels)';
 renderGroups();search();showView('pair');createPairing();};

/* Factory reset (0.6.82): full local wipe — catalogue, credentials,
   sources, prefs, pairing, vault/blobs, native service data, all
   local/session storage and the secure-store IndexedDB key — then
   reload into a fresh first-run pairing. Account untouched. */
var factoryResetting=false;
function hideFactoryReset(){
 $('factoryResetConfirm').classList.add('hidden');
 refreshNav('factoryResetBtn');}
function factoryReset(){
 if(factoryResetting)return;factoryResetting=true;
 var btn=$('factoryResetConfirmBtn');
 btn.disabled=true;btn.textContent='Erasing\u2026';
 var wipeJobs=[];
 if(window.KanalistoTvService&&KanalistoTvService.clear)
  wipeJobs.push(KanalistoTvService.clear());
 if(window.KanalistoSecureStore){
  wipeJobs.push(KanalistoSecureStore.clear());
  ['catalogue','startCache','sourceRows'].forEach(function(name){
   if(KanalistoSecureStore.removeBlob)
    wipeJobs.push(KanalistoSecureStore.removeBlob(name));});}
 function withTimeout(p,ms){return Promise.race([
  Promise.resolve(p).catch(function(){}),
  new Promise(function(r){window.setTimeout(r,ms);})]);}
 withTimeout(Promise.all(wipeJobs),4000).then(function(){
  var idbDone=Promise.resolve();
  try{if(window.indexedDB)idbDone=new Promise(function(resolve){
   var req=indexedDB.deleteDatabase('kanalisto-secure');
   req.onsuccess=req.onerror=req.onblocked=function(){resolve();};
  });}catch(e){}
  return withTimeout(idbDone,2000);
 }).then(function(){
  try{localStorage.clear();}catch(e){
   try{for(var i=localStorage.length-1;i>=0;i--)
    localStorage.removeItem(localStorage.key(i));}catch(e2){}}
  try{sessionStorage.clear();}catch(e){}
  var cacheDone=Promise.resolve();
  try{if(window.caches&&caches.keys)cacheDone=caches.keys()
   .then(function(keys){return Promise.all(keys.map(function(k){
    return caches.delete(k);}));});}catch(e){}
  return withTimeout(cacheDone,2000);
 }).then(function(){location.reload();});}
$('factoryResetBtn').onclick=function(){
 $('factoryResetConfirm').classList.remove('hidden');
 refreshNav('factoryResetCancelBtn');};
$('factoryResetCancelBtn').onclick=hideFactoryReset;
$('factoryResetConfirmBtn').onclick=factoryReset;

function showView(name,preferred){if(name==='settings'){try{loadAccountInfo();}catch(e){}}
 document.querySelectorAll('.sideBtn').forEach(function(b){
  var sec=b.getAttribute('data-section');
  b.classList.toggle('on',name==='browse'?sec===section:sec===name);});
 if(name!=='browse')$('sectionTitle').textContent=name==='loading'?'Home':(SECTION_TITLES[name]||'Home');
 document.querySelectorAll('.view').forEach(function(v){
  v.classList.toggle('active',v.id==='view-'+name);});
 /* Predictable entry focus per view; browse starts on hero Play. */
 /* Left from settings/pair content returns to that rail item. */
 if(name==='settings'||name==='pair')nav.model.memory.sidenav='side-'+name;
 var entry=preferred||(name==='browse'
   ?(homeFocusId())
   :name==='pair'?'pairBtn':'sampleBtn');
 refreshNav(entry);}
/* Left icon rail: Home / Live / Movies / Series / Videos / Search / Pair / Settings. */
var SECTION_TITLES={home:'Home',live:'Live TV',movies:'Movies',series:'Series',
 videos:'Videos',search:'Search',pair:'Pair phone',settings:'Settings'};
function setSection(name){
 document.querySelectorAll('.sideBtn').forEach(function(b){
  b.classList.toggle('on',b.getAttribute('data-section')===name);});
 $('sectionTitle').textContent=SECTION_TITLES[name]||'Home';
 if(name==='pair'){showView('pair');return;}
 if(name==='settings'){showView('settings');return;}
 section=name==='search'?'live':name;group='All';updateBrowseChrome();
 if(section==='movies'||section==='series'||section==='videos')country='All';
 /* Defer heavy render one frame so the nav pick paints first;
    stale picks are cancelled by token (rapid D-pad up/down). */
 var token=++cache.sectionToken;
 $('stats').textContent='Loading '+SECTION_TITLES[name]+'…';
 showView('browse','side-'+name);
 var defer=window.requestAnimationFrame?function(fn){window.requestAnimationFrame(fn);}:function(fn){window.setTimeout(fn,16);};
 defer(function(){window.setTimeout(function(){
  if(token!==cache.sectionToken)return;
  renderCountries();renderGroups();search();
  showView('browse',homeFocusId());
  if(name==='search')openSearch();
 },0);});}
document.querySelectorAll('.sideBtn').forEach(function(b){
 b.onclick=function(){setSection(b.getAttribute('data-section'));};});
$('countryBtn').onclick=function(){
 var row=$('countryRow'),opening=row.classList.contains('hidden');
 row.classList.toggle('hidden',!opening);
 refreshNav(opening?'country-'+country:'countryBtn');};
/* Search editor: keyboard opens only on explicit selection. */
function openSearch(){searchEditing=true;
 $('searchBtn').classList.add('hidden');$('search').classList.remove('hidden');
 $('search').focus();}
function closeSearch(focusId){searchEditing=false;
 $('search').blur();$('search').classList.add('hidden');
 $('searchBtn').classList.remove('hidden');
 $('searchLabel').textContent=$('search').value.trim()||'Search…';
 refreshNav(focusId||'searchBtn');}
$('searchBtn').onclick=openSearch;
var searchTimer=null;
$('search').addEventListener('input',function(){
 window.clearTimeout(searchTimer);searchTimer=window.setTimeout(search,120);});

/* Back: visible player controls -> hide (stream continues),
   second Back exits player; picker/dialog/list close first.
   Filter -> clear, section -> Home, Home -> custom exit
   confirm. History trap stops webOS supportBackHistoryAPI from
   showing its own exit dialog. */
var exiting=false;
function exitApp(){
 exiting=true;
 if(window.KanalistoPlatform&&KanalistoPlatform.exitApp){
  try{KanalistoPlatform.exitApp();return;}catch(e){}}
 try{if(window.PalmSystem&&PalmSystem.platformBack){PalmSystem.platformBack();return;}}catch(e){}
 try{window.close();}catch(e){}
}
function handleBack(){
 if(!$('factoryResetConfirm').classList.contains('hidden')){
  hideFactoryReset();return;}
 if(!$('exitConfirm').classList.contains('hidden')){
  $('exitConfirm').classList.add('hidden');refreshNav(homeFocusId());return;}
 if(!$('qualityPicker').classList.contains('hidden')){
  closeQualityPicker();return;}
 if(channelListOpen){closeChannelList('playerPlayPause');return;}
 if(playerFullscreen()&&overlayVisible){hidePlayerOverlay();return;}
 if(playerFullscreen()){minimizePlayer();return;}
 if($('search').value||group!=='All'){
  $('search').value='';group='All';renderGroups();search();
  refreshNav('searchBtn');return;}
 if(!document.querySelector('#view-browse.active')||
    section!=='home'){setSection('home');return;}
 $('exitConfirm').classList.remove('hidden');
 refreshNav('exitStayBtn');}
$('exitStayBtn').onclick=function(){
 $('exitConfirm').classList.add('hidden');refreshNav(homeFocusId());};
$('exitBtn').onclick=exitApp;
try{
 history.pushState({kanalisto:true},'');
 window.addEventListener('popstate',function(){
  if(exiting)return;
  history.pushState({kanalisto:true},'');
  if(searchEditing){closeSearch('searchBtn');return;}
  handleBack();});
}catch(e){}
/* D-pad / Magic Remote: explicit rows via KanalistoFocus. */
document.addEventListener('keydown',function(e){
 var back=e.keyCode===461||e.keyCode===10009||e.keyCode===27||e.key==='GoBack'; /* 461 LG, 10009 Samsung */
 if(searchEditing){
  if(back){closeSearch('searchBtn');e.preventDefault();}
  else if(e.keyCode===13){ /* Enter: done typing, go to first result */
   closeSearch(homeFocusId());
   e.preventDefault();}
  else if(e.keyCode===40){closeSearch('chip-'+group);e.preventDefault();}
  else if(e.keyCode===38){closeSearch('searchBtn');e.preventDefault();}
  return; /* left/right move the text cursor */
 }
 if(back){
  e.preventDefault();handleBack();return;}
 if(playerFullscreen()&&channelListOpen&&
    $('qualityPicker').classList.contains('hidden')){
  if(e.keyCode===38){moveChannelList(-1);e.preventDefault();return;}
  if(e.keyCode===40){moveChannelList(1);e.preventDefault();return;}
  if(e.keyCode===33){moveChannelList(-10);e.preventDefault();return;}
  if(e.keyCode===34){moveChannelList(10);e.preventDefault();return;}
  if(e.keyCode===13){zapFromChannelList(channelListFocus);
   e.preventDefault();return;}
  if(e.keyCode===39){closeChannelList('playerPlayPause');
   e.preventDefault();return;}
  if(e.keyCode===37){e.preventDefault();return;}}
 if(playerMini&&playerOpen()&&
    $('qualityPicker').classList.contains('hidden')){
  if(e.keyCode===413){closePlayer();e.preventDefault();return;}
  if(e.keyCode===415||e.keyCode===19||e.keyCode===10252){
   togglePlayPause();e.preventDefault();return;}
  if(e.keyCode===427){zapChannel(1);e.preventDefault();return;}
  if(e.keyCode===428){zapChannel(-1);e.preventDefault();return;}
  if(e.keyCode===70||e.key==='f'||e.key==='F'||
     e.keyCode===404||e.keyCode===457||e.keyCode===1017){
   expandPlayer();e.preventDefault();return;}
  /* OK on the card that is already playing in mini maximizes it
     instead of restarting the stream. */
  if(e.keyCode===13&&current){
   var focusedCard=nav.currentElement();
   if(focusedCard&&focusedCard.classList.contains('poster')&&
      ((focusedCard.getAttribute('data-key')&&
        focusedCard.getAttribute('data-key')===current.displayKey)||
       fold(focusedCard.getAttribute('data-name'))===
        fold(current.displayName||current.name))){
    expandPlayer();e.preventDefault();return;}}}
 if(playerFullscreen()&&$('qualityPicker').classList.contains('hidden')){
  var wasHidden=!overlayVisible;
  if(e.keyCode===427){if(isVodCurrent())seekBy(60);
   else zapChannel(1);e.preventDefault();return;}
  if(e.keyCode===428){if(isVodCurrent())seekBy(-60);
   else zapChannel(-1);e.preventDefault();return;}
  if(e.keyCode===417){seekBy(10);e.preventDefault();return;}
  if(e.keyCode===412){seekBy(-10);e.preventDefault();return;}
  if(isVodCurrent()&&nav.currentId&&nav.currentId()==='seekBar'&&
     (e.keyCode===37||e.keyCode===39)&&overlayVisible){
   seekBy(e.keyCode===39?10:-10,'seekBar');e.preventDefault();return;}
  if(e.keyCode===415||e.keyCode===19||e.keyCode===10252){
   togglePlayPause();e.preventDefault();return;}
  if(e.keyCode===457||e.keyCode===1017||e.key==='i'||e.key==='I'){
   showPlayerOverlay('playerQuality');
   if(current)openQualityPicker(current);
   e.preventDefault();return;}
  showPlayerOverlay();
  if(wasHidden&&(e.keyCode===13||(e.keyCode>=37&&e.keyCode<=40))){
   /* First press only wakes the overlay; never click/move blind. */
   refreshNav('playerPlayPause');e.preventDefault();return;}}
 if(e.keyCode===457||e.keyCode===1017||e.key==='i'||e.key==='I'){
  var el2=nav.currentElement();
  if(el2&&el2.classList.contains('poster')){
   var ch=findChannel(el2.getAttribute('data-name'),null,el2.getAttribute('data-key'));
   if(ch)openQualityPicker(ch);
   e.preventDefault();return;}}
 var map={37:'left',38:'up',39:'right',40:'down'};
 if(map[e.keyCode]){
  var now=Date.now();
  if(e.repeat&&now-(window._lastNavMove||0)<70){e.preventDefault();return;}
  window._lastNavMove=now;
  /* Grid edge: expand the next page instead of dead-ending at the
     first 60 — "All" must reach every filtered channel. */
  var gm=/^(grid|result)-(\d+)$/.exec(nav.currentId()||'');
  if(gm&&window.KanalistoGridPaging){
   var gw=gridWindow(),gIdx=Number(gm[2]);
   if(KanalistoGridPaging.shouldExpand(map[e.keyCode],gIdx,
       gw.rendered,gw.total)&&
      expandGrid(gm[1]+'-'+KanalistoGridPaging.targetIndex(
       map[e.keyCode],gIdx,gw.total),true)){
    e.preventDefault();return;}
   if(gw.hasPrev&&gIdx<=gw.start+5&&
      (map[e.keyCode]==='up'||map[e.keyCode]==='left')&&
      shiftGrid(-1,gm[1]+'-'+Math.max(0,gIdx-
       (map[e.keyCode]==='up'?6:1)),true)){
    e.preventDefault();return;}}
  nav.move(map[e.keyCode]);e.preventDefault();}
 else if(e.keyCode===13){var el=nav.currentElement();
  if(el){el.click();e.preventDefault();}}
 if(e.keyCode===415)$('video').play();
 if(e.keyCode===19)$('video').pause();
});
/* Magic Remote wheel pages the grid at the RENDERED window edge
   (0.6.46), not the document bottom: 18,219 movies put the bottom
   ~1.3Mpx of blank spacer away, so only 1-120 were reachable. */
['home','results'].forEach(function(id){var el=$(id);if(!el)return;
 el.addEventListener('scroll',function(){
  /* Throttle (0.6.47): rect reads per scroll event janked wheel
     scrolling over poster grids. */
  var nowMs=Date.now();
  if(nowMs-(el._scrollCheckAt||0)<90){
   if(!el._scrollTrail){el._scrollTrail=window.setTimeout(function(){
    el._scrollTrail=null;
    el.dispatchEvent(new Event('scroll'));},95);}
   return;}
  el._scrollCheckAt=nowMs;
  var direction=el.scrollTop-(el._lastScrollTop||0);
  el._lastScrollTop=el.scrollTop;
  /* Ignore the scroll event our own window-shift compensation
     causes, or expands cascade to the end of the list. */
  if(Date.now()-(window._gridShiftAt||0)<350||!direction)return;
  if(!window.KanalistoGridPaging)return;
  var cards=el.querySelectorAll(
   '[data-focus-id^="grid-"],[data-focus-id^="result-"]');
  if(!cards.length)return;
  var w=gridWindow(),box=el.getBoundingClientRect(),
   first=cards[0].getBoundingClientRect(),
   last=cards[cards.length-1].getBoundingClientRect();
  var dir=KanalistoGridPaging.scrollShiftDirection({
   direction:direction,scrollTop:el.scrollTop,
   clientHeight:el.clientHeight,
   renderedTop:el.scrollTop+first.top-box.top,
   renderedBottom:el.scrollTop+last.bottom-box.top,
   hasMore:w.hasMore,hasPrev:w.hasPrev,threshold:1200});
  if(dir)shiftGrid(dir,nav.currentId(),false);});});
document.addEventListener('mousemove',function(){
 if(playerOpen()&&!channelListOpen&&
    $('qualityPicker').classList.contains('hidden'))
  showPlayerOverlay();});
document.addEventListener('mouseover',function(e){
 if(e.target.classList&&e.target.classList.contains('focusable')&&
    e.target.getAttribute('data-nav-row'))nav.focusElement(e.target);});

renderVersionBadges();refreshServiceVersion();
/* Fetch saved country config immediately at boot (not after catalogue
   restore): Portugal must apply before Home paints, not seconds later. */
if(deviceId&&deviceToken)pollPreferences();
pollPendingPairing();
annotateAll();
enforceCountrySelection(true);
updateBrowseChrome();renderCountries();renderGroups();search();fetchTrending();window.setInterval(fetchTrending,5*60*1000);
/* Restore first, pair only if truly unpaired: secure-store/start
   cache -> TV service local store -> pairing screen. The backend
   holds no catalogue to restore from. */
/* Configured = paired/ready/credentials/catalogue count on this TV.
   A configured TV must NEVER land on the boot error splash: partial
   or demo Home + background re-pair/refresh instead. (0.6.13: these
   helpers were called but never defined, so localOrPair threw
   ReferenceError and the deadline showed the error splash.) */
var lastBootReason='';
function hasLocalConfig(){
 return !!(deviceId||deviceToken||providerBase||tvUsername||
  localStorage.getItem('kanalisto.ready')==='1'||
  Number(localStorage.getItem('kanalisto.catalogueCount')||0)>250);}
function bootHomeUnavailable(reason){
 lastBootReason=reason||'Catalogue unavailable.';
 try{localStorage.setItem('kanalisto.lastBootReason',lastBootReason);}catch(e){}
 var rows=bootPartialRows.length?bootPartialRows:catalogue;
 if(rows.length){
  try{setCatalogue(rows.slice(),'Your catalogue (partial)');}
  catch(e){showView('browse',homeFocusId());}
 }else{
  /* Configured TV, catalogue still restoring: empty real Home,
     never demo channels mixed with real trending. */
  source='Your catalogue';invalidateCaches();
  renderCountries();renderGroups();search();}
 showView('browse',homeFocusId());
 $('stats').textContent=lastBootReason+
  ' Restoring your catalogue — refresh playlist in Settings or re-pair phone (playlist/settings preserved).';
 if(deviceId&&deviceToken){pollCommands();pollOnboarding();pollPreferences();}
 else createPairing();
 loadLogosBehind();refreshCatalogueBehind();}
function bootPairing(){
 showView('pair');
 if(deviceId&&deviceToken){pollCommands();pollOnboarding();pollPreferences();}
 else createPairing();}
function bootBrowse(rows){
 loadLogosBehind();
 setCatalogue(rows,'Your catalogue');
 fetchTrending();
 localStorage.setItem('kanalisto.ready','1');
 showView('browse',homeFocusId());
 if(deviceId&&deviceToken){pollCommands();pollOnboarding();pollPreferences();}
 else createPairing();}
/* Merge the full catalogue behind an already-open Home (first-page
   boot / cached refresh): preserve section/country/group/focus, never
   switch views, never steal focus from the player. */
var mergeQueue=null,mergeRunning=false;
function mergeCatalogueBehind(rows){
 /* Chunked merge (0.6.76): unseen-scan + index of a full 52k
    catalogue in one synchronous pass locked the UI for seconds
    on every boot/refresh/source sync. Now slices of 1,500 rows
    with yields; a merge requested mid-merge queues the newest
    rows only. Resolves when fully merged + rendered. */
 if(!rows||!rows.length)return Promise.resolve(false);
 if(sourceRows&&sourceRows.length&&rows!==sourceRows)
  rows=rows.concat(sourceRows);
 if(mergeRunning){mergeQueue=rows;return mergeRunning;}
 var gen=catalogueGen;
 mergeRunning=(function run(current){
  var i=0,addedAny=false;
  var keepSection=section,keepCountry=country,keepGroup=group,
   keepFocus=nav.currentId(),browseActive=
    !!document.querySelector('#view-browse.active');
  function step(){
   if(gen!==catalogueGen)return Promise.resolve(false);
   var start=Date.now();
   while(i<current.length){
    var slice=current.slice(i,i+1500);i+=slice.length;
    var unseen=catalogueIndex.unseenRows(slice);
    if(unseen.length){addedAny=true;indexRows(unseen);}
    if(Date.now()-start>=8)break;}
   if(i<current.length)return yieldUi().then(step);
   if(addedAny){
    cache.countryList=null;
    source='Your catalogue';
    section=keepSection;country=keepCountry;group=keepGroup;
    enforceCountrySelection();
    try{localStorage.setItem('kanalisto.catalogueCount',
     String(current.length));}catch(e){}
    persistStartCacheSoon();preloadRelevantIconsSoon();
    if(snapshotUploader)snapshotUploader.noteCatalogueMerge();
    scheduleTrendingRefresh();
    if(!playerFullscreen()&&browseActive){
     renderCountries();renderGroups();search();
     if(keepFocus)refreshNav(keepFocus);}}
   if(mergeQueue){var next=mergeQueue;mergeQueue=null;
    return run(next);}
   mergeRunning=false;
   return Promise.resolve(addedAny);}
  return step();})(rows);
 return mergeRunning;}
/* ---- Boot splash: staged, time-boxed, never infinite (0.6.13) ----
   Full-screen splash first; main UI hidden until boot settles at
   Home (cached/service local catalogue), Pair (truly unpaired),
   or an error state with Retry / Open Home. Hard deadline +
   generation token: late restore results cannot yank the user. */
var bootGen=0,bootSettled=false,bootPartialRows=[],bootDeadlineTimer=null,bootWatchdog=null;
function bootStage(text,pct){
 $('bootStage').textContent=text;
 if(pct!=null)$('bootProgress').style.width=
  Math.max(3,Math.min(100,pct))+'%';}
function clearBootTimers(){
 if(bootDeadlineTimer){window.clearTimeout(bootDeadlineTimer);bootDeadlineTimer=null;}
 if(bootWatchdog){window.clearInterval(bootWatchdog);bootWatchdog=null;}}
function finishBoot(){
 bootSettled=true;clearBootTimers();
 $('bootSplash').classList.add('hidden');
 document.body.classList.remove('booting');}
function bootFail(gen,reason){
 if(gen!==bootGen||bootSettled)return;
 /* Partial restore still beats an error screen. */
 /* Deadline/failure with a usable partial catalogue: open Home now. */
 var partial=bootPartialRows.length>250?bootPartialRows:
  (catalogue.length>250?catalogue:null);
 if(partial){finishBoot();
  /* Paint splash removal before catalogue work, or the last splash
     frame stays on screen while JS runs (the 35000/40000 freeze). */
  window.setTimeout(function(){try{bootBrowse(partial);}
   catch(e){showView('browse',homeFocusId());}},0);
  return;}
 if(hasLocalConfig()){finishBoot();
  window.setTimeout(function(){bootHomeUnavailable(reason);},0);return;}
 bootSettled=true; /* unconfigured only: actionable error splash */
 clearBootTimers();
 bootStage('Could not load your catalogue',100);
 $('bootErrorText').textContent=reason+
  ' Retry, or open Home with demo channels and refresh the playlist in Settings.';
 $('bootError').classList.remove('hidden');
 refreshNav('bootRetryBtn');}
function bootRestore(){
 var gen=++bootGen;bootSettled=false;bootPartialRows=[];
 /* Instant start: snapshot rows already rendered above — paint
    Home now, no splash, and refresh catalogue/prefs/logos behind. */
 if(instantStart&&catalogue.length){
  finishBoot();showView('browse',homeFocusId());
  if(deviceId&&deviceToken){pollCommands();pollOnboarding();pollPreferences();}
  else if(hasLocalConfig())createPairing();
  fetchTrending();
  preloadRelevantIcons();refreshCatalogueBehind();loadLogosBehind();return;}
 document.body.classList.add('booting');
 $('bootSplash').classList.remove('hidden');
 $('bootError').classList.add('hidden');
 bootStage('Starting…',5);clearBootTimers();
 var bootStartedAt=Date.now();
 bootDeadlineTimer=window.setTimeout(function(){
  bootFail(gen,'Loading took too long.');},
  KanalistoBoot.TIMEOUTS.deadlineMs);
 /* Watchdog: deadline holds even if a page callback stalls timers. */
 bootWatchdog=window.setInterval(function(){
  if(gen===bootGen&&!bootSettled&&
     Date.now()-bootStartedAt>=KanalistoBoot.TIMEOUTS.deadlineMs)
   bootFail(gen,'Loading took too long.');},1000);
 function alive(){return gen===bootGen&&!bootSettled;}
 var opened=false;
 function openRows(rows){
  bootStage('Opening your channels…',100);finishBoot();
  window.setTimeout(function(){if(gen===bootGen)bootBrowse(rows);},0);}
 function done(rows){
  if(!alive())return;
  opened=true;openRows(rows);}
 /* First page (5000) opens Home; remaining pages keep loading and
    merge behind Home. A stalled late page can no longer trap boot. */
 function openFirstPage(rows,total){
  if(opened||!alive()||!KanalistoBoot.shouldOpenHome(rows.length,total))
   return false;
  opened=true;bootPartialRows=rows;openRows(rows);return true;}
 function mergedBehind(rows){
  if(gen!==bootGen||!rows||!rows.length)return;
  bootPartialRows=rows;
  window.setTimeout(function(){if(gen===bootGen)mergeCatalogueBehind(rows);},0);}
 function localOrPair(){
  if(!alive())return;
  /* Local only: secure-store/start-cache rows already in memory,
     else Home-unavailable (background local refresh), else Pair.
     There is no backend catalogue fetch anymore. */
  if(catalogue.length>250)done(catalogue);
  else if(hasLocalConfig()){finishBoot();bootHomeUnavailable();}
  else{finishBoot();bootPairing();}}
 if(catalogue.length>250){
  /* Cached catalogue on disk: straight Home, service refresh behind. */
  done(catalogue);refreshCatalogueBehind();return;}
 if(window.KanalistoTvService&&KanalistoTvService.available()){
  bootStage('Restoring catalogue from this TV…',15);
  (function pingRetry(attempt){
    return KanalistoTvService.ping(KanalistoBoot.TIMEOUTS.pingMs)
     .then(function(pong){
      if(pong&&pong.channels)return pong;
      /* Service restoring a 57k local index blocks ping: wait for
         it instead of giving up on the local catalogue. */
      if(attempt<4&&alive()){bootStage('Restoring catalogue from this TV…',18+attempt*2);
       return new Promise(function(r){window.setTimeout(r,1500);})
        .then(function(){return pingRetry(attempt+1);});}
      return pong;});})(0)
  .then(function(pong){
   if(!alive())return null;
   if(!pong||!pong.channels)throw new Error('no service catalogue');
   bootStage('Restoring catalogue from this TV…',25);
   return KanalistoTvService.getCredentials(
     KanalistoBoot.TIMEOUTS.credentialsMs).then(function(data){
    if(data&&data.credentials)storeCredentials(data.credentials.providerBase,
     data.credentials.username,data.credentials.password);
    return fetchServiceCataloguePages(0,[],function(n,total,rows){
     bootPartialRows=rows;
     if(openFirstPage(rows,total))return;
     if(alive())bootStage('Loading channels… '+n+' / '+total,
      KanalistoBoot.percent(n,total,25,95));});});
  }).then(function(rows){
   if(opened){mergedBehind(rows);return;}
   if(!alive())return;
   if(rows&&rows.length){bootPartialRows=rows;done(rows);}
   else localOrPair();
  }).catch(function(){if(!opened&&alive())localOrPair();});
 }else localOrPair();
}
/* Background refresh after cached Home: update rows in place only,
   never switch views or steal focus from what the user opened. */
var browserRefreshBehind=false;
function refreshCatalogueBehind(){
 if(!window.KanalistoTvService||!KanalistoTvService.available()){
  /* No native service (Samsung): if the encrypted local catalogue
     did not survive (quota) but credentials did, reload from the
     provider behind Home. Never from the backend. */
  if(browserRefreshBehind||!tvUsername||catalogue.length>250)return;
  browserRefreshBehind=true;
  loadPlaylistLocally(tvCreds()).then(function(rows){
   if(rows&&rows.length){
    if(catalogue.length)mergeCatalogueBehind(rows);
    else setCatalogue(rows,'Your catalogue');
    localStorage.setItem('kanalisto.ready','1');
    scheduleSnapshotUpload();fetchTrending();}
  }).catch(function(){}).then(function(){browserRefreshBehind=false;});
  return;}
 (function retry(attempt){
   return KanalistoTvService.ping(KanalistoBoot.TIMEOUTS.pingMs)
    .then(function(pong){
     if(pong&&pong.channels)return fetchServiceCataloguePages(0,[]);
     if(pong&&pong.hasCredentials&&attempt===0)
      return KanalistoTvService.refreshPlaylist({})
       .then(function(){return fetchServiceCataloguePages(0,[]);});
     if(attempt<6)return new Promise(function(r){window.setTimeout(r,3000);})
      .then(function(){return retry(attempt+1);});
     return null;});})(0)
 .then(function(rows){mergeCatalogueBehind(rows);loadLogosBehind();})
 .catch(function(){});}
/* Encrypted-at-rest init: decrypt vault (credentials/token/key),
   migrate legacy plaintext, load encrypted start-cache/catalogue,
   THEN boot. Decrypt is milliseconds; splash covers it. */
function initSecureStorage(){
 if(!window.KanalistoSecureStore)return Promise.resolve();
 return KanalistoSecureStore.init().then(function(){
  /* Vault get() is async — awaiting it is what restores the token/
     credentials (a sync read assigned Promises and broke polling). */
  return Promise.all([
   KanalistoSecureStore.get('providerBase'),
   KanalistoSecureStore.get('username'),
   KanalistoSecureStore.get('password'),
   KanalistoSecureStore.get('deviceToken'),
   KanalistoSecureStore.get('prefs'),
   KanalistoSecureStore.get('favourites'),
   KanalistoSecureStore.get('sources'),
   KanalistoSecureStore.get('pendingPairing')]);
 }).then(function(vals){
  providerBase=vals[0]||providerBase;
  tvUsername=vals[1]||tvUsername;
  tvPassword=vals[2]||tvPassword;
  deviceToken=vals[3]||deviceToken;
  var savedVaultPrefs=vals[4];
  if(savedVaultPrefs&&savedVaultPrefs.prefs&&
   (savedVaultPrefs.updatedAt||'')>=prefsUpdatedAt){
   prefs=savedVaultPrefs.prefs;
   prefsUpdatedAt=savedVaultPrefs.updatedAt||prefsUpdatedAt;
   if(Array.isArray(prefs.favourites))
    favourites=prefs.favourites.slice();}
  else if(savedPrefs){
   /* Migrate legacy plaintext prefs into the encrypted vault. */
   KanalistoSecureStore.set('prefs',
    {prefs:prefs,updatedAt:prefsUpdatedAt});}
  saveCountryPrefs();
  if(!(window.KanalistoSecureStore&&KanalistoSecureStore.locked))
   try{localStorage.removeItem('kanalisto.prefs');}catch(e){}
  if(vals[7]&&vals[7].deviceId&&vals[7].deviceToken&&
   vals[7].expiresAt>Date.now())pendingPairing=vals[7];
  else if(pendingPairing&&pendingPairing.deviceToken)
   savePendingPairing(); /* migrate legacy plaintext pending token */
  if(pendingPairing)pollPendingPairing();
  if(Array.isArray(vals[6]))sourceConfigs=vals[6];
  if(window.KanalistoSecureStore)
   KanalistoSecureStore.decryptBlob('sourceRows').then(function(text){
    try{var rows=text?JSON.parse(text):null;
     if(rows&&rows.length){sourceRows=rows;
      if(catalogue.length)mergeCatalogueBehind(rows);}}catch(e){}});
  if(Array.isArray(vals[5]))favourites=vals[5];
  else if(favourites&&favourites.length)
   KanalistoSecureStore.set('favourites',favourites);
  if(!(window.KanalistoSecureStore&&KanalistoSecureStore.locked))
   try{localStorage.removeItem('kanalisto.favourites');}catch(e){}
  return KanalistoSecureStore.migratePlain('startCache',
   window.KanalistoStartCache?KanalistoStartCache.KEY:'kanalisto.startCache.v2')
  .then(function(text){
   if(text&&!startCacheSnapshot){
    try{var snap=JSON.parse(text);
     if(snap&&snap.rows&&snap.rows.length){
      startCacheSnapshot=snap;
      if(kanalistoConfigured&&!catalogue.length){
       pendingInitialRows=snap.rows.concat(snap.homeRows||[]);
       instantStart=true;source='Your catalogue';
       indexRows(pendingInitialRows);pendingInitialRows=null;}
      if(snap.prefs&&snap.prefs.defaultCountry&&!preferredCountry()){
       prefs.defaultCountry=snap.prefs.defaultCountry;
       prefs.visibleCountries=snap.prefs.visibleCountries;
       prefs.countryOrder=snap.prefs.countryOrder||[];
       prefs.hideOtherCountries=!!snap.prefs.hideOtherCountries;
       prefsUpdatedAt=snap.prefsUpdatedAt||prefsUpdatedAt;
       saveCountryPrefs();enforceCountrySelection(true);}
      if(snap.logos)Object.keys(snap.logos).forEach(function(k){
       if(!localLogos[k])localLogos[k]=snap.logos[k];});
      rebuildLogoIndex();}}catch(e){}}
   return KanalistoSecureStore.migratePlain('catalogue',
    'kanalisto.catalogue');})
  .then(function(text){
   if(text&&!catalogue.length){
    try{var rows=JSON.parse(text);
     if(rows&&rows.length){indexRows(rows);
      source='Your catalogue';}}catch(e){}}});
 }).catch(function(){});}
$('bootRetryBtn').onclick=function(){bootRestore();};
$('bootHomeBtn').onclick=function(){
 bootGen++;finishBoot();
 if(hasLocalConfig())bootHomeUnavailable();
 else{setCatalogue(catalogue.length?catalogue:(window.KANALISTO_SAMPLE||[]),
   'Demo catalogue (fake channels)');showView('browse',homeFocusId());
  if(deviceId){pollCommands();pollOnboarding();pollPreferences();}
  else createPairing();}};
initSecureStorage().then(function(){bootRestore();
 window.setTimeout(function(){refreshSources();},4000);
 /* Seed the phone's encrypted sync copy from this TV (0.6.98):
    sources/playlist/prefs/favourites encrypted to the phone key,
    relay ack-deleted after the phone stores it. */
 window.setTimeout(function(){scheduleSyncBundleUpload();},8000);});
})();
