// Official AWIPS geometry, published April 16, 2026. Every geometry is keyed
// by typed UGC, never a state centroid, approximate county or hazard severity.
const kinds=['forecast','fire','county','marine','offshore'],minute=60000;
const validUGC=/^[A-Z]{2}[CZ][0-9]{3}$/;
const isURL=/^https:\/\/api\.weather\.gov\/zones\/(forecast|county|fire|marine|coastal|offshore|public|land)\/([A-Z]{2}[CZ][0-9]{3})$/;
const stormBased=/^(Flash Flood (Warning|Statement)|Tornado Warning|Severe Thunderstorm Warning|Severe Weather Statement|Snow Squall Warning|Special Marine Warning|Extreme Wind Warning|Dust Storm Warning|Flood (Warning|Advisory|Statement)|Special Weather Statement)$/i;
export const stormBasedAlert=title=>stormBased.test(title);
const decodeRing=text=>{
 let pos=0,x=0,y=0,points=[];
 const value=()=>{let z=0,b,shift=0;do{if(pos>=text.length||shift>30)throw Error('Malformed NWS boundary');b=text.charCodeAt(pos++)-63;z|=(b&31)<<shift;shift+=5;}while(b>=32);return (z>>>1)^-(z&1)};
 while(pos<text.length){x+=value();y+=value();points.push([x/10000,y/10000])}
 if(points.length<4||points[0][0]!==points.at(-1)[0]||points[0][1]!==points.at(-1)[1])throw Error('Unclosed NWS boundary');
 return points;
};
export function geometryLookup(maps,meta){
 const cache=new Map();
 const has=(kind,id)=>Object.hasOwn(maps[kind]||{},id);
 return {meta,has,geometry(kind,id){
   const key=kind+':'+id;if(cache.has(key))return cache.get(key);
   if(!has(kind,id))return null;
   try{const g={type:'MultiPolygon',coordinates:maps[kind][id].map(p=>p.map(decodeRing))};cache.set(key,g);return g}catch{return null}
 }};
}
let pending=null;
export function loadOfficialZones(){
 if(pending)return pending;
 pending=(async()=>{
  const root=new URL('.',import.meta.url);
  const r=await fetch(new URL('nws-ugc-manifest.json',root),{credentials:'same-origin'});if(!r.ok)throw Error('NWS boundary manifest unavailable');
  const m=await r.json();if(m.schema!=='nws-ugc-reference-v1')throw Error('Invalid NWS zone reference manifest');
  const maps=Object.fromEntries(await Promise.all(kinds.map(async k=>{
   const p=m.entries[k];if(!p||p.file!=='nws-ugc-'+k+'.txt'||!/^[0-9a-f]{64}$/.test(p.packed_sha256)||Date.parse(p.valid_from)>Date.now())throw Error('Invalid zone archive edition');
   const response=await fetch(new URL(p.file+'?sha='+p.packed_sha256,root),{credentials:'same-origin'});if(!response.ok)throw Error('Zone archive unavailable');
   const bytes=Uint8Array.from(atob(await response.text()),x=>x.charCodeAt(0));
   const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),x=>x.toString(16).padStart(2,'0')).join('');
   if(hash!==p.packed_sha256)throw Error('NWS boundary checksum mismatch');
   const raw=await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).text();
   const d=JSON.parse(raw);if(Object.keys(d).length!==p.unique_ugc)throw Error('NWS zone index incomplete');
   return [k,d];
  })));
  return geometryLookup(maps,m);
 })().catch(e=>{pending=null;throw e});return pending;
}
function matchingKind(ref,id,hint,title){
 if(!validUGC.test(id))return null;
 if(hint==='county'||id[2]==='C')return hint&&hint!=='county'?null:(ref.has('county',id)?'county':null);
 if(hint==='fire')return ref.has('fire',id)?'fire':null;
 if(hint==='coastal'||hint==='marine')return ref.has('marine',id)?'marine':null;
 if(hint==='offshore')return ref.has('offshore',id)?'offshore':null;
 // api.weather.gov represents many marine zones using its forecast-zone
 // URL. Exact official ID resolves the distinction, not a state alias.
 if(['forecast','public','land'].includes(hint))return ['forecast','marine','offshore'].find(k=>ref.has(k,id))||null;
 if(/red flag|fire weather/i.test(title))return ref.has('fire',id)?'fire':null;
 const c=['forecast','marine','offshore'].filter(k=>ref.has(k,id));
 return c.length===1?c[0]:null;
}
export function resolveOfficialZones(a,ref){
 // A polygon-less Special Weather Statement can explicitly designate forecast zones.
 const zoneSPS=a.title==='Special Weather Statement'&&a.zone_urls?.length&&a.zone_urls.every(u=>/^https:\/\/api\.weather\.gov\/zones\/forecast\/[A-Z]{2}Z\d{3}$/.test(u))&&a.ugc?.length&&a.ugc.every(id=>/^[A-Z]{2}Z\d{3}$/.test(id));
 if(!ref||a.unit!=='CAP message'||stormBased.test(a.title)&&!zoneSPS)return null;
 const typed=new Map();
 for(const url of a.zone_urls||[]){const m=isURL.exec(url);if(m){const t=typed.get(m[2])||new Set();t.add(m[1]);typed.set(m[2],t)}}
 const ids=[...new Set((a.ugc?.length?a.ugc:[...typed.keys()]).filter(id=>typeof id==='string'&&validUGC.test(id)))];
 if(!ids.length)return null;
 const shapes=[],missing=[],matched=[];
 for(const id of ids){
  const options=typed.get(id),types=options?.size?[...options]:[null],resolved=[...new Set(types.map(t=>matchingKind(ref,id,t,a.title)).filter(Boolean))];
  const g=resolved.length===1?ref.geometry(resolved[0],id):null;
  if(g){shapes.push(g);matched.push(id)}else missing.push(id)
 }
 return {geometry:shapes,missing,matched,expected:ids.length,basis:'NWS official typed UGC boundaries (Apr 16, 2026; generalized)'};
}
