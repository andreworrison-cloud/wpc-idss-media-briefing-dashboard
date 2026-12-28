import {mergeMedium} from './ero-medium.js';
import {normalizeNWS} from './nws-direct.js';
// Read-only, hash-verified production release. No GitHub writes or credentials.
import {regionalModel,forecastExposureSeries,REGIONS} from './regional-briefing.js';
import {activeDay,currentAlerts,moduleState,classifyFamily,messageState} from './logic.js';
import {activeAirEvents,currentRivers,freshImpact,exposureRecords,recent} from './impact-logic.js';
import {alertInventory} from './alert-inventory.js';
export {loadOfficialZones} from './nws-zone-reference.js';
import {sectionStatus,geometry as countyGeometry} from './outage-layer.js';
// Fixture selection is restricted to a local rehearsal server; never live or private hosted origin.
const LOCAL_FIXTURE=typeof location!=='undefined'&&['localhost','127.0.0.1'].includes(location.hostname)&&new URLSearchParams(location.search).get('release')==='fixture';
const ROOT=LOCAL_FIXTURE?new URL('./data/transport/',location.href).href:'https://raw.githubusercontent.com/andreworrison-cloud/wpc-idss-media-briefing-dashboard/idss-public-current/';
const ok=s=>['ok','partial','current','none'].includes(s);
const ms=60000, ts=Date.parse;
const arr=v=>Array.isArray(v)?v:[];
const goodDate=(v,now)=>Number.isFinite(ts(v))&&ts(v)<=now+2*ms;
const live=(p,now)=>p&&ok(p.status)&&Number.isFinite(ts(p.fresh_until))&&ts(p.fresh_until)>now&&(!p.valid_end||ts(p.valid_end)>now);
const empty=(p,status='unavailable')=>({...p,status,features:[]});
const allowedURL=v=>{try{const u=new URL(v);return u.protocol==='https:'&&!u.username&&!u.password?v:null}catch{return null}};
let verified=null,hash=null;
export function verifiedReleaseIdentity(){return verified&&hash?{revision:verified.revision,published:verified.published_at,sha256:hash}:null;}
async function req(url,timeout=20000){const r=await fetch(url,{credentials:'same-origin',cache:'no-store',signal:AbortSignal.timeout(timeout)});if(!r.ok)throw Error('HTTP '+r.status);return r}
function validBoard(b,now){return b?.schema===1&&goodDate(b.revision,now)&&goodDate(b.published_at,now)&&b.sources&&b.health&&b.impacts&&b.weather&&Array.isArray(b.sources.ero?.days)&&[1,2,3,4,5].every(n=>b.sources.ero.days.some(d=>d.day===n))}
export async function readVerified(now=Date.now()){
 const release=await (await req(ROOT+'release.json?t='+Math.floor(now/(2*ms)))).json(),h=release.board;
 if(!/^[a-f0-9]{64}$/.test(h))throw Error('Invalid release manifest');
 if(hash===h&&verified)return verified;
 const response=await req(ROOT+'board.json?v='+h);
 const bytes=await response.arrayBuffer();if(bytes.byteLength>30e6)throw Error('Oversized board');
 const actual=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),x=>x.toString(16).padStart(2,'0')).join('');
 if(actual!==h)throw Error('Release changed during check; retry next check');
 const board=JSON.parse(new TextDecoder().decode(bytes));if(!validBoard(board,now))throw Error('Incomplete or future-dated board');
 if(verified&&(ts(board.revision)<ts(verified.revision)||ts(board.published_at)<ts(verified.published_at)))throw Error('Older release rejected');
 verified=board;hash=h;return board
}
export async function readMedium(){return null;}
export async function readAlertZones(){return null;}
let countyWatchCache=null;
export async function readWatchCounties(){
 if(countyWatchCache)return countyWatchCache;
 const files=await Promise.all(['west','central','south','southeast','northeast','islands'].map(async name=>(await req(new URL('outage-geo-'+name+'.json',import.meta.url))).json()));
 const lookup=new Map();
 for(const f of files){if(f.v!==1||f.q!==10000||!Array.isArray(f.features))throw Error('Invalid Census county geography');for(const r of f.features){if(r[1]==='CT'||!/^\d{5}$/.test(r[0]))continue;const key=r[1]+'C'+r[0].slice(-3);if(lookup.has(key)){lookup.set(key,null);continue}lookup.set(key,{type:'MultiPolygon',coordinates:countyGeometry(f,r).map(p=>p.map(r=>r.map(pt=>[pt[1],pt[0]])))})}}
 return countyWatchCache=lookup;
}
let latestDirect=null;
export function verifiedDirectAlertEdition(){return latestDirect}
export async function readDirectAlerts(now=Date.now(),minimumSourceTime=null){
 if(LOCAL_FIXTURE)return null;
 // Public GitHub Pages performs direct official NWS retrieval.
 // The age-bounded ten-minute collector is the separate degraded fallback.
 // No private-review origin or credential is needed.
 const qualifies=a=>directCurrent(a,Date.now())&&(!minimumSourceTime||ts(a.source_time)>=ts(minimumSourceTime));
 const publicNWS=async()=>{const response=await fetch('https://api.weather.gov/alerts/active',{credentials:'omit',headers:{Accept:'application/geo+json'},signal:AbortSignal.timeout(22000)});if(!response.ok)throw Error('Public NWS HTTP '+response.status);const body=await response.text();if(body.length>13*1024*1024)throw Error('Oversized public NWS feed');const a=normalizeNWS(JSON.parse(body),Date.now());if(!qualifies(a))throw Error('Public NWS edition invalid, empty or older');return {...a,delivery_path:'browser-direct'}};
 const edition=await publicNWS();latestDirect=edition;return edition;
}
// One qualified result wins. An early failure triggers the alternate immediately;
 // a stalled request triggers the alternate after delay, without launching it
 // when the worker already supplied a verified edition.
export async function firstQualifiedAlerts(worker,publicNWS,delay=3000){
 let timer,started=false,done=false,primaryFailed=false,alternateFailed=false,primaryError,alternateError;
 return new Promise((resolve,reject)=>{
  const finish=a=>{if(done)return;done=true;clearTimeout(timer);resolve(a)};
  const fail=()=>{if(!done&&primaryFailed&&alternateFailed){done=true;clearTimeout(timer);reject(Error('NWS paths unavailable: '+String(primaryError?.message||primaryError).slice(0,100)+'; '+String(alternateError?.message||alternateError).slice(0,100)))}};
  const alternate=()=>{if(started||done)return;started=true;Promise.resolve().then(publicNWS).then(finish,e=>{alternateFailed=true;alternateError=e;fail()})};
  timer=setTimeout(alternate,delay);
  Promise.resolve().then(worker).then(finish,e=>{primaryFailed=true;primaryError=e;clearTimeout(timer);alternate();fail()});
 });
}
export function directCurrent(a,now=Date.now()){
 return a?.schema==='nws-direct-v1'&&a.status==='ok'&&a.source_url==='https://api.weather.gov/alerts/active'&&Array.isArray(a.events)&&a.events.length>0&&Number.isInteger(a.raw_message_count)&&a.raw_message_count>=a.events.length&&Number.isInteger(a.cap_message_count)&&Number.isInteger(a.ffw_count)&&a.cap_message_count+a.ffw_count===a.events.length&&Number.isFinite(ts(a.source_time))&&ts(a.source_time)<=now+60000&&now-ts(a.source_time)<=6*ms&&Number.isFinite(ts(a.retrieved_at))&&ts(a.retrieved_at)<=now+60000&&now-ts(a.retrieved_at)<=5*ms;
}
export function chooseAlertEdition(board,direct,now=Date.now()){
 const collector=board.sources?.alerts,collectorStatus=moduleState(board,'alerts',now),collectorTime=collector?.source_time||collector?.retrieved_at;
 // A ten-minute collector is a degraded fallback, never a substitute for
 // current warning delivery. An empty national inventory is unconfirmed.
 const qualified=['ok','current','partial'].includes(collectorStatus)&&Array.isArray(collector?.events)&&collector.events.length>0&&Number.isFinite(ts(collectorTime))&&ts(collectorTime)<=now+60000&&now-ts(collectorTime)<=15*ms&&Number.isFinite(ts(collector?.retrieved_at))&&ts(collector.retrieved_at)<=now+60000&&now-ts(collector.retrieved_at)<=15*ms;
 if(directCurrent(direct,now)&&(!qualified||!Number.isFinite(ts(collectorTime))||ts(direct.source_time)>=ts(collectorTime))){
  return {board:{...board,sources:{...board.sources,alerts:direct},health:{...board.health,alerts:{status:'ok',retrieved_at:direct.retrieved_at,checked_at:direct.retrieved_at,retained:false}},attempts:{...board.attempts,alerts:{retained:false}}},source:{mode:'direct',delivery_path:direct.delivery_path||'browser-direct',source_time:direct.source_time,retrieved_at:direct.retrieved_at}};
 }
 return {board:qualified?board:{...board,health:{...board.health,alerts:{...board.health?.alerts,status:'unavailable'}}},source:{mode:qualified?'collector':'unavailable',source_time:qualified?collectorTime:null,retrieved_at:qualified?collector?.retrieved_at:null}};
}
// Watchdog logic is tested independently of the browser clock and scheduler.
export function alertRefreshDue(state,now=Date.now(),force=false){
 return !state.loading&&(force||!state.attemptAt||now-state.attemptAt>=(state.error?60000:115000));
}
export function alertHealth(data,state={},now=Date.now()){
 const source=data?.alertSource,stamp=ts(source?.source_time),total=data?.alertTotal,complete=data?.alertComplete;
 if(!source||source.mode==='unavailable'||!Number.isInteger(total)||total<=0||!Number.isFinite(stamp)||stamp>now+60000||now-stamp>(source.mode==='direct'?6:15)*ms)return {state:state.loading&&!state.error?'checking':'unavailable',reason:'Live alert inventory not verified'};
 if(!Number.isInteger(complete)||complete<total||(data.alertPartial||0)>0||data.zoneCoverage?.official!=='verified'||state.referenceError)return {state:'incomplete',reason:'Alert geometry not fully verified'};
 if(source.mode==='collector')return {state:'degraded',reason:'Collector fallback; independent NWS update unavailable or older'};
 if(state.error)return {state:'degraded',reason:'Latest independent check failed; last verified edition only'};
 return {state:'healthy',reason:'Current direct NWS edition; all alert records completely mapped'};
}
export function convertBoard(board,seed,now=Date.now(),medium=null,zones=null,counties=null,direct=null,officialRef=null){
 const selection=chooseAlertEdition(board,direct,now);board=selection.board;const alertSource=selection.source;
 board=mergeMedium(board,medium,now);
 const sources=board.sources, weather=board.weather||{}, imp=board.impacts||{}, health=Object.fromEntries(Object.keys(seed.health).map(k=>[k,{...board.health[k],status:moduleState(board,k,now)}]));
 const ero=Array.from({length:5},(_,i)=>{const d=sources.ero.days.find(x=>x.day===i+1),v=activeDay(board,i+1,now);return v?{...v,features:arr(v.features)}:{...empty(d||{day:i+1},d?'stale':'unavailable'),highest_risk:'Unavailable',no_risk_area:false}});
 const winter=seed.winter.map(old=>{const d=arr(weather.winter?.layers).find(x=>x.id===old.id);return live(d,now)?{...d,features:arr(d.features)}:{id:old.id,label:old.label,...empty(d||{},d?'stale':'unavailable')}});
 const matrix=Object.fromEntries([1,2,3,4,5].map(n=>[n,regionalModel(board,n,now)]));
 const exposure=Object.fromEntries(['US',...REGIONS.map(r=>r.id)].map(r=>[r,forecastExposureSeries(board,r,now).map(({edition,...x})=>({...x,valid_start:edition?.valid_start,valid_end:edition?.valid_end}))]));
 const w= winter.find(x=>x.id==='wssi_d1_3'),wr=exposureRecords(board,now).find(r=>r.group==='winter'&&['wssi-d1-3','wssi-all-d1-3'].includes(r.id)&&['issued','valid_start','valid_end'].every(k=>Number.isFinite(ts(r[k]))&&ts(r[k])===ts(w?.[k]))&&ok(r.status)&&Array.isArray(r.bands)&&r.bands.every(b=>Number.isFinite(b.population)&&Array.isArray(b.states)));
 const winterExposure=wr?{...wr,verified:true}:{bands:[],population:null,verified:false,status:'unavailable',valid_start:w?.valid_start,valid_end:w?.valid_end};
 const inventory=alertInventory(currentAlerts(board,now),winter.find(w=>w.id==='winter_alerts'),zones,now,counties,officialRef);
 const {alerts}=inventory;
 if(alertSource.mode==='direct'){
  const i=winter.findIndex(x=>x.id==='winter_alerts'),rows=alerts.filter(a=>/blizzard|snow squall|ice storm|winter storm|winter weather|lake effect snow|extreme cold|cold weather|freeze|frost|wind chill|freezing fog/i.test(a.title));
  if(i>=0){const base=winter[i],features=rows.flatMap(a=>a.geometry.map(geometry=>({type:'Feature',geometry,properties:{event:a.title,area:a.area,color:a.color,source_url:a.source_url,valid_end:a.expires,event_id:a.id}})));winter[i]={...base,status:'current',retrieved_at:alertSource.retrieved_at,issued:alertSource.source_time,features,events:rows,issues:rows.filter(a=>a.geometry_partial||!a.geometry.length).map(a=>a.title+' boundary incomplete'),fresh_until:new Date(ts(alertSource.retrieved_at)+5*ms).toISOString(),valid_end:new Date(now+5*ms).toISOString()}}
 }

 const tracked=['flood','severe','wind'].map(family=>({family,records:alerts.filter(a=>classifyFamily(a)===family).length,unlocated:alerts.filter(a=>classifyFamily(a)===family&&!a.states?.length).length}));
 // Do not allow unmapped alert families to falsely imply an incomplete unrelated family.
 for(const {family,unlocated} of tracked)if(health.alerts.status==='ok'&&!unlocated)for(const m of Object.values(matrix))for(const {region,cells} of m){const rows=[...new Map(alerts.filter(a=>classifyFamily(a)===family&&a.states?.some(x=>region.states.includes(x))).map(a=>[a.id,a])).values()],top=rows.slice().sort((a,b)=>a.priority-b.priority)[0];cells[family]={label:String(rows.length),detail:top?.title||'No active '+family+' alert records in source',color:top?.color||'',partial:false}}
 const p=imp.power||{},powerFresh=freshImpact(p,now,35),powerGeo=sectionStatus(p,'state',now).status==='current';
 const power={source_url:seed.power.source_url,...p,status:powerFresh?p.status:p.as_of?'stale':'unavailable',customers_out:powerFresh?p.customers_out:null,customers_tracked:powerFresh?p.customers_tracked:null,coverage_percent:powerFresh?p.coverage_percent:null,states:powerGeo?arr(p.states):[],counties:sectionStatus(p,'county',now).status==='current'?arr(p.counties):[],history:powerFresh&&recent(p.history?.as_of,now,35)?p.history:null};
 const a=imp.aviation||{},airFresh=freshImpact(a,now,30),aviation={source_url:seed.aviation.source_url,flight_counts:seed.aviation.flight_counts,...a,status:airFresh?a.status:a.as_of?'stale':'unavailable',active:activeAirEvents(a,now),verified:airFresh};
 const g=imp.ground?.rivers||{},riverFresh=freshImpact(g,now,60),active=currentRivers(g,now),river={sourceUrl:seed.river.sourceUrl,...g,status:riverFresh?g.status:g.asOf?'stale':'unavailable',active,verified:riverFresh,counts:Object.fromEntries(['major','moderate','minor'].map(k=>[k,riverFresh?active.filter(r=>r.category===k).length:null]))};
 const mp=weather.mpd,mpd=live(mp,now)?{...mp,features:arr(mp.features).filter(f=>ts(f.properties?.valid_end)>now)}:{...empty(mp||{},mp?'stale':'unavailable'),explicit_no_mpd:false};
 const r=weather.radar,radar=live(r,now)&&allowedURL(r.image_url)&&Array.isArray(r.bounds)?r:{...r,status:r?'stale':'unavailable',image_url:null,color_table:arr(r?.color_table)};
 const ext=sources.outlook,extOk=ok(health.outlook.status)&&Number.isFinite(ts(ext?.valid_end_date+'T00:00:00Z'))&&ts(ext.valid_end_date+'T00:00:00Z')+86400000>now;
 const extended=extOk?{...ext,features:arr(ext.features)}:empty(ext||{},ext?'stale':'unavailable');
 const messages=arr(sources.messages?.items).filter(m=>messageState(board,m,now)==='active');
 return {revision:board.revision,published:board.published_at,snapshot:new Date(now).toISOString(),health,ero,winter,matrix,exposure,winterExposure,...inventory,alertSource,alertTotal:ok(health.alerts.status)?alerts.length:null,mpd,radar,extended,power,aviation,river,ground:imp.ground?.reports||{status:'unavailable'},observations:weather.observations||seed.observations,messages,matrixCoverage:{snapshot:alertSource.source_time||board.revision,alerts:{status:health.alerts.status,tracked}}}
}
