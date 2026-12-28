// NWS active CAP inventory. Pure, deterministic normalization shared by
// the private Site worker and regression tests. No credentials or mutable
// GitHub state are involved.
const NWS_ROOT='https://api.weather.gov/alerts/active';
const minute=60000, date=Date.parse, arr=x=>Array.isArray(x)?x:[];
const iso=x=>new Date(x).toISOString();
const uniq=x=>[...new Set(x)];
const LAND=new Set('AL AK AS AZ AR CA CO CT DE DC FL GA GU HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND MP OH OK OR PA PR RI SC SD TN TX UT VT VI VA WA WV WI WY'.split(' '));
const GEO=/^[A-Z]{2}[CZ][0-9]{3}$/;
const CAP=/^urn:oid:[A-Za-z0-9.:-]{5,240}$/;
const activeActions=new Set(['NEW','CON','EXT','EXA','EXB','COR','EXP']);
const terminalActions=new Set(['CAN','UPG']);
const safeTime=x=>typeof x==='string'&&Number.isFinite(date(x));
const clean=x=>typeof x==='string'?x.trim().slice(0,6000):'';
function vtTime(s){
 if(s==='000000T0000Z')return NaN;
 if(!/^\d{6}T\d{4}Z$/.test(s))return NaN;
 return date('20'+s.slice(0,2)+'-'+s.slice(2,4)+'-'+s.slice(4,6)+'T'+s.slice(7,9)+':'+s.slice(9,11)+':00Z');
}
function vtec(p){
 const values=arr(p.parameters?.VTEC);
 const parsed=values.map(x=>/^\/O\.([A-Z]{3})\.([A-Z]{4})\.([A-Z]{2})\.([A-Z])\.(\d{4})\.(\d{6}T\d{4}Z)-(\d{6}T\d{4}Z)\/$/.exec(x)).filter(Boolean);
 return parsed.map(m=>{
  const start=vtTime(m[6]),end=vtTime(m[7]),sent=date(p.sent);
  const refs=arr(p.references).map(r=>date(r?.sent)).filter(t=>Number.isFinite(t)&&t<=sent&&sent-t<7*86400000);
  const base=Number.isFinite(start)?start:Math.min(sent,...refs);
  return {action:m[1],office:m[2],phenom:m[3],sig:m[4],etn:m[5],start,end,key:new Date(base).getUTCFullYear()+'.'+[m[2],m[3],m[4],m[5]].join('.')};
 });
}
function family(title,ugc){
 if(/special marine|marine weather|gale|small craft|hurricane force wind|^storm (warning|watch)|hazardous seas|brisk wind|freezing spray/i.test(title))return 'Marine';
 if(/coastal flood|lakeshore flood|high surf|rip current|storm surge|beach hazards|tsunami/i.test(title))return 'Coastal';
 if(/flood|hydrologic|heavy rain/i.test(title))return 'Flood';
 if(/tornado|severe thunderstorm|extreme wind|dust storm/i.test(title))return 'Severe';
 if(/blizzard|snow|winter|ice storm|freezing rain|sleet|avalanche/i.test(title))return 'Winter';
 if(/extreme cold|cold weather|freeze|frost|wind chill/i.test(title))return 'Cold';
 if(/wind/i.test(title))return 'Wind';
 if(/heat/i.test(title))return 'Heat';
 if(/red flag|fire weather|fire warning/i.test(title))return 'Fire';
 if(/hurricane|tropical storm|typhoon|tropical cyclone/i.test(title))return 'Tropical';
 if(ugc.length&&ugc.every(x=>!LAND.has(x.slice(0,2))))return 'Marine';
 return 'Other';
}
const geom=g=>g&&['Polygon','MultiPolygon'].includes(g.type)&&Array.isArray(g.coordinates)&&g.coordinates.length?g:null;
function normalizeCAP(feature,now){
 const p=feature?.properties;
 if(!p||p.status!=='Actual'||p.scope&&p.scope!=='Public')return {excluded:'status'};
 if(!['Alert','Update','Cancel'].includes(p.messageType))return {excluded:'status'};
 const id=clean(p.id),title=clean(p.event),sent=date(p.sent),effective=date(p.effective),expires=date(p.expires),ends=p.ends?date(p.ends):null;
 if(!CAP.test(id)||!title||![sent,effective,expires].every(Number.isFinite)||ends!==null&&!Number.isFinite(ends)||sent>now+2*minute)return {excluded:'malformed'};
 const ugc=uniq(arr(p.geocode?.UGC).filter(x=>typeof x==='string'&&GEO.test(x)));
 const z=uniq(arr(p.affectedZones).filter(x=>typeof x==='string'&&/^https:\/\/api\.weather\.gov\/zones\/(?:forecast|county|fire|marine|coastal|offshore|public|land)\/[A-Z]{2}[CZ][0-9]{3}$/.test(x)));
 const refs=uniq(arr(p.references).map(r=>r?.identifier).filter(x=>CAP.test(x||'')));
 const vs=vtec(p),opVTEC=arr(p.parameters?.VTEC);
 // Test/exercise VTEC must never create an operational warning.
 if(opVTEC.length&&!vs.length)return {excluded:'status'};
 const office=vs[0]?.office||((arr(p.parameters?.WMOidentifier)[0]||'').match(/\b([KPT][A-Z]{3})\b/)?.[1]||'');
 const wfo=office.replace(/^[KPT](?=[A-Z]{3}$)/,'');
 const alert={id,title,unit:'CAP message',family:family(title,ugc),severity:clean(p.severity),states:uniq(ugc.map(x=>x.slice(0,2)).filter(x=>LAND.has(x))),ugc,zone_urls:z,sent:iso(sent),effective:iso(effective),onset:safeTime(p.onset)?iso(date(p.onset)):null,expires:iso(expires),ends:ends===null?null:iso(ends),area:clean(p.areaDesc),headline:clean(p.headline),office,wfo,source_url:'https://api.weather.gov/alerts/'+id,evidence_ids:[id],geometry:geom(feature.geometry)?[feature.geometry]:[],geometry_status:geom(feature.geometry)?'source polygon':'zone geometry unavailable',ffe:null};
 const isFF=title==='Flash Flood Warning'&&vs.some(v=>v.phenom==='FF'&&v.sig==='W');
 if(isFF)alert.ffe=arr(p.parameters?.flashFloodDamageThreat).some(x=>String(x).toUpperCase()==='CATASTROPHIC');
 return {alert,vs,refs,sent,effective,expires,ends,isFF,cancel:p.messageType==='Cancel'||(vs.length>0&&vs.every(v=>terminalActions.has(v.action))),active:effective<=now&&expires>now&&(ends===null||ends>now)&&(!vs.length||vs.some(v=>activeActions.has(v.action)&&(!Number.isFinite(v.end)||v.end>now)))};
}
function segment(r,ugc,geo){
 const a=r.alert;return {evidence_id:a.id,source_url:a.source_url,ugc,zone_urls:a.zone_urls,effective:a.effective,expires:a.expires,sent:a.sent,ends:a.ends,ffe:a.ffe,area:a.area,geometry:geo};
}
function normalizedGroup(items,key){
 const rows=items.slice().sort((a,b)=>b.sent-a.sent||b.alert.id.localeCompare(a.alert.id)),a=rows[0].alert,segments=rows.map(r=>segment(r,r.alert.ugc,r.alert.geometry));
 const ugc=uniq(segments.flatMap(s=>s.ugc)),geometry=[...new Map(segments.flatMap(s=>s.geometry).map(g=>[JSON.stringify(g),g])).values()];
 const max=values=>iso(Math.max(...values.map(date))),min=values=>iso(Math.min(...values.map(date)));
 const ffe=segments.some(s=>s.ffe===true);
 return {...a,id:key,unit:'VTEC warning',states:uniq(ugc.map(x=>x.slice(0,2)).filter(x=>LAND.has(x))),ugc,zone_urls:uniq(segments.flatMap(s=>s.zone_urls)),segments,geometry,geometry_status:geometry.length?(segments.every(s=>s.geometry.length)?'source polygon':'partial source polygons'):'storm polygon unavailable',effective:min(segments.map(s=>s.effective)),expires:max(segments.map(s=>s.expires)),ends:segments.every(s=>s.ends)?max(segments.map(s=>s.ends)):null,area:uniq(segments.map(s=>s.area)).join('; '),evidence_ids:segments.map(s=>s.evidence_id),ffe,ffe_ugc:uniq(segments.filter(s=>s.ffe).flatMap(s=>s.ugc)),missing_geometry_ugc:uniq(segments.filter(s=>!s.geometry.length).flatMap(s=>s.ugc))};
}
// CAP /active is a complete inventory, not a delta. Reject truncation, future
// editions, stale API metadata, and malformed operational rows. Do not interpret
// a failed fetch, incomplete response, or test product as no hazards.
function normalizeNWS(body,now=Date.now()){
 if(body?.type!=='FeatureCollection'||!Array.isArray(body.features)||body.pagination?.next||body.exceededTransferLimit||!safeTime(body.updated)||date(body.updated)>now+60000||now-date(body.updated)>6*minute)throw Error('NWS active alert source incomplete, future or stale');
 const parsed=new Map(),accounting={excluded_status_or_message_type:0,malformed:0,outside_cap_or_event_window:0,cancellations:0,superseded_current_messages:0};
 for(const f of body.features){
  const r=normalizeCAP(f,now);
  if(r.excluded){accounting[r.excluded==='malformed'?'malformed':'excluded_status_or_message_type']++;continue}
  if(parsed.has(r.alert.id)){const old=parsed.get(r.alert.id);if(JSON.stringify(old.alert)!==JSON.stringify(r.alert))throw Error('Conflicting duplicate CAP ID');continue}
  parsed.set(r.alert.id,r);
 }
 if(accounting.malformed)throw Error('Malformed operational NWS CAP records: '+accounting.malformed);
 // Keep newest issuance for each VTEC event and UGC. A cancellation or
 // upgrade can suppress only its exact event/zone, not unrelated hazards.
 const recs=[...parsed.values()].sort((a,b)=>b.sent-a.sent||Number(b.cancel)-Number(a.cancel)||b.alert.id.localeCompare(a.alert.id));
 const claimed=new Set(),references=new Map(),live=[],ff=new Map();
 for(const r of recs){
  const a=r.alert;
  if(r.cancel)accounting.cancellations++;
  if(r.effective>now)continue;
  const keys=r.vs.map(v=>v.key+'|'),codes=a.ugc.length?a.ugc:['*'];
  const remaining=codes.filter(u=>!keys.some(k=>claimed.has(k+u))&&!(references.get(a.id)?.has(u)||references.get(a.id)?.has('*')));
  // Record explicit references and event-zone updates even for an ended
  // message, so superseded or cancelled hazards cannot reappear.
  for(const k of keys)for(const u of codes)claimed.add(k+u);
  for(const id of r.refs){const prior=parsed.get(id);if(prior&&prior.alert.title!==a.title)continue;const set=references.get(id)||new Set();codes.forEach(u=>set.add(u));references.set(id,set)}
  if(r.cancel)continue;
  if(!r.active){accounting.outside_cap_or_event_window++;continue}
  if(!remaining.length){accounting.superseded_current_messages++;continue}
  if(a.ugc.length&&remaining.length!==a.ugc.length){
   // Warning polygons are indivisible without exact active segment geometry.
   // Preserve current textual evidence, never retain a polygon for a removed zone.
   a.ugc=remaining;a.states=uniq(remaining.map(x=>x.slice(0,2)).filter(x=>LAND.has(x)));a.zone_urls=a.zone_urls.filter(u=>remaining.includes(u.split('/').at(-1)));a.geometry=[];a.geometry_status='active segment polygon unavailable';a.area='Active UGC: '+remaining.join(', ');
  }
  if(a.title==='Flash Flood Warning'){
   const v=r.vs.find(v=>v.phenom==='FF'&&v.sig==='W'&&activeActions.has(v.action));
   if(!v)throw Error('Flash Flood Warning without operational FF.W identity');
   const group=ff.get(v.key)||[];group.push(r);ff.set(v.key,group);
  }else live.push(a);
 }
 for(const [key,rows] of ff)live.push(normalizedGroup(rows,key));
 live.sort((a,b)=>date(b.sent)-date(a.sent)||a.id.localeCompare(b.id));
 const ffw=live.filter(a=>a.unit==='VTEC warning');
 return {schema:'nws-direct-v1',status:'ok',source_url:NWS_ROOT,source_time:iso(date(body.updated)),retrieved_at:iso(now),as_of:iso(now),raw_message_count:body.features.length,cap_message_count:live.filter(a=>a.unit==='CAP message').length,ffw_count:ffw.length,ffe_count:ffw.filter(a=>a.ffe).length,record_accounting:accounting,events:live};
}
export {normalizeNWS};
