/* WPC Excessive Rainfall Outlook. Public sources only. Works in Workers and Node 20+. */
const WPC = 'https://www.wpc.ncep.noaa.gov';
const DISPLAY = '/qpf/excessive_rainfall_outlook_ero.php';
const EAST = 'https://origin-east-www-wpc.woc.noaa.gov';
const REST = 'https://mapservices.weather.noaa.gov/vector/rest/services/hazards/wpc_precip_hazards/MapServer';
const HOUR = 3600000;
const RISKS = ['None', 'Marginal', 'Slight', 'Moderate', 'High'];
const ODDS = [0, 5, 15, 40, 70];
const labels = ['None Expected', ...RISKS.slice(1).map((r,i) => r + ' (At Least ' + ODDS[i+1] + '%)')];
const iso = date => new Date(date).toISOString().replace('.000Z', 'Z');
const directUrl = d => WPC + '/exper/eromap/geojson/Day' + d + '_Latest.geojson';
const serviceUrl = d => REST + '/' + (d-1) + '/query?where=1%3D1&outFields=product%2Coutlook%2Cissue_time%2Cstart_time%2Cend_time%2Cdn%2Cobjectid&outSR=4326&f=geojson';
const nationalScope = 'WPC contiguous U.S. Day 1 outlook, all forecast areas combined';
const ensure = (ok, message) => { if (!ok) throw Error(message); };

function parseTime(value) {
  ensure(typeof value === 'string' && /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}Z?$/.test(value), 'Missing or invalid UTC issue/valid time');
  const clean = value.replace(' ', 'T').replace(/Z$/, '') + 'Z';
  const millis = Date.parse(clean);
  ensure(Number.isFinite(millis) && iso(millis) === clean, 'Invalid calendar time');
  return clean;
}
function validRing(r) {
  if (!Array.isArray(r) || r.length < 4) return false;
  if (!r.every(p => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]) && Math.abs(p[0])<=180 && Math.abs(p[1])<=90)) return false;
  return r[0][0] === r.at(-1)[0] && r[0][1] === r.at(-1)[1];
}
function validArea(g) {
  if (!g || !['Polygon','MultiPolygon'].includes(g.type)) return false;
  const polygons = g.type === 'Polygon' ? [g.coordinates] : g.coordinates;
  return Array.isArray(polygons) && polygons.length > 0 && polygons.every(p => Array.isArray(p) && p.length > 0 && p.every(validRing));
}
function emptyDay(day, source_url, now, status='unavailable', reason='Product not retrieved') {
  return {day, status, reason, phase:'unknown', scope:'WPC contiguous U.S. outlook', issued:null, valid_start:null, valid_end:null, fresh_until:null, retrieved_at:iso(now), source_url, source_sha256:null, highest_risk:null, no_risk_area:null, features:[]};
}
// A new daytime cycle reassigns day numbers. Before 12Z WPC may display the
// ongoing cycle or the advance cycle. Never promote yesterday's D2 into today's D2.
function dayWindowMatches(day, end, now) {
  const utc = new Date(now);
  const dayZero = Date.UTC(utc.getUTCFullYear(),utc.getUTCMonth(),utc.getUTCDate(),12);
  const options = utc.getUTCHours()<12 ? [day-1,day] : [day];
  return options.some(n => end === dayZero + n*24*HOUR);
}
export function parseOutlook(body, day, now, url=directUrl(day)) {
  const result=emptyDay(day,url,now);
  ensure(body?.type==='FeatureCollection' && Array.isArray(body.features), 'Invalid forecast FeatureCollection');
  ensure(!body.exceededTransferLimit && !body.properties?.exceededTransferLimit && !(url.startsWith(REST) && body.features.length>=2000), 'Incomplete forecast GIS result');
  if (!body.features.length) return {...result,status:'unverified',reason:'Empty layer carries no issuance or no-area statement'};
  if (body.crs) ensure(/(CRS84|EPSG::(?:4269|4326))$/i.test(String(body.crs.properties?.name)), 'Unsupported geometry reference system');
  let dates=null, sentinel=false, rank=0;
  const features=[];
  for (const feature of body.features) {
    ensure(feature?.type==='Feature' && typeof feature.properties==='object' && feature.properties!==null, 'Invalid forecast feature');
    const p=Object.fromEntries(Object.entries(feature.properties).map(([k,v]) => [k.toLowerCase(),v]));
    ensure(typeof p.product==='string' && new RegExp('^Day '+day+' Excessive Rainfall (?:Potential Forecast|Outlook)$','i').test(p.product), 'Forecast day/product mismatch');
    const times=[parseTime(p.issue_time),parseTime(p.start_time),parseTime(p.end_time)];
    ensure(!dates || dates.every((t,i) => t===times[i]), 'Mixed issue or valid times within one forecast');
    dates=times;
    const category=p.dn;
    ensure(Number.isInteger(category) && category>=0 && category<=3 && typeof p.outlook==='string' && p.outlook.trim().toLowerCase()===labels[category].toLowerCase(), 'Unrecognized risk category or threshold');
    if (category===0) {
      // WPC represents "None Expected" with a dated placeholder point.
      ensure(!feature.geometry || feature.geometry.type==='Point', 'Unexpected no-area geometry');
      sentinel=true;
      continue;
    }
    ensure(validArea(feature.geometry), 'Missing or invalid forecast geometry');
    rank=Math.max(rank,category);
    features.push({type:'Feature',properties:{day,risk:RISKS[category],rank:category,threshold:ODDS[category]},geometry:{type:feature.geometry.type,coordinates:feature.geometry.coordinates}});
  }
  ensure(!(sentinel && features.length), 'Conflicting no-area and risk features');
  const [issued,valid_start,valid_end]=dates;
  const [i,s,e]=dates.map(Date.parse);
  const n=Number(now);
  ensure(i<e && s<e && e-s===24*HOUR && new Date(s).getUTCHours()===12 && new Date(s).getUTCMinutes()===0 && new Date(s).getUTCSeconds()===0 && i<=n, 'Future issuance or inconsistent valid interval');
  const maxAge=(day<=3 ? 18 : 30)*HOUR;
  const freshUntil=Math.min(i+maxAge,e-(day-1)*24*HOUR);
  const phase=n<s?'upcoming':n>=e?'ended':'in_effect';
  const current=n<freshUntil && dayWindowMatches(day,e,n);
  return {...result, status:current?'current':'stale', reason:current?(sentinel?'WPC explicitly issued no risk area':'Official WPC forecast'):'Forecast expired, issue is old, or day label has rolled over',
    phase, issued, valid_start, valid_end, fresh_until:iso(freshUntil), highest_risk:current?RISKS[rank]:null, no_risk_area:current?sentinel:null, features:current?features:[]};
}


const urls = day => [directUrl(day), EAST + '/exper/eromap/geojson/Day'+day+'_Latest.geojson',serviceUrl(day)];
const credibleIssue = (body,day,now) => {
  const found=[];
  for(const f of body?.features||[]){
    try{
      const a=Object.fromEntries(Object.entries(f.properties).map(([k,v])=>[k.toLowerCase(),v]));
      if(!new RegExp('^Day '+day+' Excessive Rainfall (?:Potential Forecast|Outlook)$','i').test(a.product))continue;
      const i=parseTime(a.issue_time),s=parseTime(a.start_time),e=parseTime(a.end_time);
      if(Date.parse(i)<=now && Date.parse(e)-Date.parse(s)===24*HOUR && dayWindowMatches(day,Date.parse(e),now))found.push(i);
    }catch{}
  }
  return found.sort().at(-1)||null;
};
const signature=d=>JSON.stringify([d.valid_start,d.valid_end,d.no_risk_area,d.highest_risk,[...new Set(d.features.map(f=>f.properties.rank))].sort()]);
async function read(url,fetchFn){
  const r=await fetchFn(url,{headers:{Accept:'application/json','Cache-Control':'no-cache'},redirect:'manual',signal:AbortSignal.timeout(10000)});
  if(!r.ok)throw Error('HTTP '+r.status);
  const limit=4_000_000;
  if(Number(r.headers.get('content-length'))>limit)throw Error('Oversize');
  const reader=r.body.getReader(),chunks=[];let n=0;
  try{while(true){const {done,value}=await reader.read();if(done)break;n+=value.length;if(n>limit)throw Error('Oversize');chunks.push(value)}}finally{await reader.cancel().catch(()=>{})}
  const data=new Uint8Array(n);let i=0;for(const b of chunks){data.set(b,i);i+=b.length}
  return {body:JSON.parse(new TextDecoder().decode(data)),sha:Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',data)),v=>v.toString(16).padStart(2,'0')).join('')};
}
export async function collectMedium(now=Date.now(),fetchFn=fetch){
  const days=await Promise.all([4,5].map(async day=>{
    const attempts=await Promise.all(urls(day).map(async url=>{
      try{
        const {body,sha}=await read(url,fetchFn),observed=credibleIssue(body,day,now);
        try{const record=parseOutlook(body,day,now,url);return {url,observed,record:{...record,source_sha256:sha},status:record.status}}
        catch(e){return {url,observed,status:'unverified',reason:e.message}}
      }catch(e){return {url,status:'unavailable',reason:String(e.message).slice(0,150)}}
    }));
    const newest=attempts.map(a=>a.observed).filter(Boolean).sort().at(-1)||null;
    const valid=attempts.filter(a=>a.record?.status==='current').map(a=>a.record).sort((a,b)=>Date.parse(b.issued)-Date.parse(a.issued));
    const best=valid[0],conflict=best&&valid.some(d=>d.issued===best.issued&&signature(d)!==signature(best));
    const accepted=best&&!conflict&&(!newest||best.issued>=newest)?best:null;
    return {day, status:accepted?'current':conflict?'conflict':newest?'unverified':'unavailable', observed_issue:newest,reason:accepted?accepted.reason:conflict?'Official sources disagree at the same issuance':newest?'New edition not verified':'No independently verified edition',record:accepted,attempts:attempts.map(({record,...a})=>a)};
  }));
  return {schema:'wpc-ero-medium-v1',checked_at:iso(now),days};
}
export function mediumCurrent(d,now){
  return [4,5].includes(d?.day)&&d.status==='current'&&urls(d.day).includes(d.source_url)&&/^[a-f0-9]{64}$/.test(d.source_sha256||'')&&Date.parse(d.issued)<=now&&Date.parse(d.fresh_until)>now&&dayWindowMatches(d.day,Date.parse(d.valid_end),now)&&Date.parse(d.valid_end)-Date.parse(d.valid_start)===24*HOUR&&Array.isArray(d.features)&&((d.no_risk_area===true&&d.features.length===0&&d.highest_risk==='None')||(d.no_risk_area===false&&d.features.length>0&&d.features.every(f=>validArea(f.geometry)&&[1,2,3].includes(f.properties?.rank))&&d.highest_risk===RISKS[Math.max(...d.features.map(f=>f.properties.rank))]));
}
export function mergeMedium(board,envelope,now=Date.now()){
  const stamp=Date.parse(envelope?.checked_at);
  if(envelope?.schema!=='wpc-ero-medium-v1'||!Number.isFinite(stamp)||stamp>now||now-stamp>22*60000||!Array.isArray(envelope.days))return board;
  const days=board.sources.ero.days.map(old=>{
    if(![4,5].includes(old.day))return old;
    const check=envelope.days.find(d=>d.day===old.day),d=check?.record;
    const oldIssue=Date.parse(old.issued),newIssue=Date.parse(d?.issued),blocked=Date.parse(check?.observed_issue);
    // A newer damaged issue or same-issue conflict supersedes a cached edition.
    if((check?.status==='conflict'||check?.status==='unverified')&&Number.isFinite(blocked)&&(!Number.isFinite(oldIssue)||blocked>=oldIssue))return {...old,status:'unverified',reason:check.reason,features:[],no_risk_area:null,highest_risk:null};
    if(check?.status!=='current'||!mediumCurrent(d,now)||d.day!==old.day||(Number.isFinite(oldIssue)&&newIssue<oldIssue))return old;
    // Preserve the published geometry and matched exposure for the same official edition.
    if(old.status==='current'&&old.issued===d.issued&&signature(old)===signature(d)&&(old.no_risk_area||old.source_sha256===d.source_sha256||JSON.stringify(old.features)===JSON.stringify(d.features))&&Date.parse(old.fresh_until)>now)
      return {...old,verification:'direct-wpc-review',verified_at:envelope.checked_at};
    return {...d,verification:'direct-wpc-review',verified_at:envelope.checked_at};
  });
  const replaced=days.filter((d,i)=>d.verification==='direct-wpc-review'&&d.features!==board.sources.ero.days[i].features).map(d=>d.day);
  const groups=board.impacts?.exposure?.groups;
  const impacts=groups&&replaced.length?{...board.impacts,exposure:{...board.impacts.exposure,groups:{...groups,ero:(groups.ero||[]).filter(r=>!replaced.includes(r.day))}}}:board.impacts;
  return {...board,...(impacts?{impacts}:{}),sources:{...board.sources,ero:{...board.sources.ero,days}}};
}
