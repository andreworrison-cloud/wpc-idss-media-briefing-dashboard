// Active NWS records are not all CAP bulletins: the publisher replaces FF.W
// messages with one reconciled VTEC event. Keep that event in the inventory.
import {alertStyle} from './hazard-palette.js';
import {resolveOfficialZones,stormBasedAlert} from './nws-zone-reference.js';
const minute=60000, ms=Date.parse, arr=v=>Array.isArray(v)?v:[];
const geometries=v=>Array.isArray(v)?v:v?[v]:[];
const ring=r=>Array.isArray(r)&&r.length>=4&&r.every(p=>Array.isArray(p)&&Number.isFinite(p[0])&&Number.isFinite(p[1])&&Math.abs(p[0])<=180.001&&Math.abs(p[1])<=90)&&r[0][0]===r.at(-1)[0]&&r[0][1]===r.at(-1)[1];
const polygon=p=>Array.isArray(p)&&p.length>0&&p.every(ring);
export function validGeometry(g){return g?.type==='Polygon'?polygon(g.coordinates):g?.type==='MultiPolygon'&&Array.isArray(g.coordinates)&&g.coordinates.length>0&&g.coordinates.every(polygon)}
const uniqueGeometry=xs=>[...new Map(xs.filter(validGeometry).map(g=>[JSON.stringify(g),g])).values()];
const evidence=a=>new Set([...arr(a.evidence_ids),...arr(a.segments).map(s=>s.evidence_id),a.unit==='CAP message'?a.id:null].filter(Boolean));
const active=(p,now)=>Number.isFinite(ms(p.effective))&&ms(p.effective)<=now&&ms(p.expires)>now&&(!p.ends||ms(p.ends)>now);
export function alertInventory(current,winter,zones,now=Date.now(),counties=null,officialRef=null){
 const rows=[...new Map(arr(current).filter(a=>a.id&&a.title&&active(a,now)).map(a=>[a.id,a])).values()];
 const vtecEvidence=new Set(rows.filter(a=>a.unit==='VTEC warning').flatMap(a=>[...evidence(a)].map(id=>a.title+'|'+id)));
 const normalized=rows.filter(a=>a.unit!=='CAP message'||![...evidence(a)].some(id=>vtecEvidence.has(a.title+'|'+id)));
 // Winter source is independent; only use current features whose exact CAP ID and
 // product match a current inventory record. No state/county extrapolation.
 const winterBy=new Map();
 for(const f of arr(winter?.features)){const p=f.properties||{};if(!p.event_id||!p.event||!active(p,now)||!validGeometry(f.geometry))continue;const k=p.event+'|'+p.event_id;const a=winterBy.get(k)||[];a.push(f.geometry);winterBy.set(k,a)}
 const zoneBy=new Map(),zCurrent=zones&&Number.isFinite(ms(zones.checked_at))&&ms(zones.checked_at)<=now&&now-ms(zones.checked_at)<=7*minute;
 if(zCurrent)for(const f of arr(zones.features)){const p=f.properties||{};if(!p.cap_id||!p.prod_type||!validGeometry(f.geometry)||!Number.isFinite(p.idp_filedate)||p.idp_filedate>now+minute||now-p.idp_filedate>20*minute||!(ms(p.expiration)>now)||!(ms(p.issuance)<=now)||p.ends&&!(ms(p.ends)>now))continue;const k=p.prod_type+'|'+p.cap_id;const a=zoneBy.get(k)||[];a.push(f);zoneBy.set(k,a)}
 const alerts=normalized.map(a=>{
  const ids=evidence(a),native=uniqueGeometry(geometries(a.geometry));let geometry=native,basis=native.length?'NWS source polygon':null,missing=arr(a.missing_geometry_ugc),partial=missing.length>0||native.length<geometries(a.geometry).length||/partial source/i.test(a.geometry_status||'');
  // Native storm polygons stay primary. For alerts defined by counties or
  // zones, resolve every exact typed UGC against the official NWS reference.
  if(!geometry.length){
   const o=resolveOfficialZones(a,officialRef);
   if(o?.geometry.length){geometry=uniqueGeometry(o.geometry);basis=o.basis;missing=o.missing;partial=missing.length>0||o.geometry.some(g=>!validGeometry(g))}
  }
  // GIS geometries must agree with the exact CAP edition, including times.
  // Never replace storm-based polygons with an entire alert zone.
  if((!geometry.length||partial&&!native.length)&&a.unit==='CAP message'&&!stormBasedAlert(a.title)){
   const z=uniqueGeometry([...ids].flatMap(id=>arr(zoneBy.get(a.title+'|'+id))).filter(f=>ms(f.properties.expiration)===ms(a.expires)&&Math.abs(ms(f.properties.issuance)-ms(a.sent))<=2*minute&&(!a.ends||ms(f.properties.ends)===ms(a.ends))).map(f=>f.geometry));
   const w=uniqueGeometry([...ids].flatMap(id=>arr(winterBy.get(a.title+'|'+id))));
   if(w.length&&!geometry.length){geometry=w;basis='Verified NWS winter zones'}
   if(z.length&&!geometry.length){geometry=z;basis='NWS GIS zones (generalized)'}
  }
  // Only explicit county-based watches may use the corresponding official
  // Census county polygons; never expand a storm-based warning to counties.
  if(!geometry.length&&a.unit==='CAP message'&&/^(Tornado|Severe Thunderstorm|Flash Flood|Flood) Watch$/.test(a.title)&&arr(a.ugc).length&&counties instanceof Map){
   const shapes=a.ugc.map(id=>/^[A-Z]{2}C\d{3}$/.test(id)?counties.get(id):null);
   if(shapes.every(validGeometry)){geometry=uniqueGeometry(shapes);basis='NWS watch county UGC / Census county boundaries (generalized)'}
  }
  return {...a,...alertStyle(a.title),geometry,geometry_basis:basis,geometry_partial:partial,missing_geometry_ugc:missing};
 });
 const types=new Map();
 for(const a of alerts){const x=types.get(a.title)||{title:a.title,count:0,mapped:0,complete:0,partial:0,hidden:0,states:new Set(),color:a.color,priority:a.priority};x.count++;if(a.visible===false)x.hidden++;else if(a.geometry.length){x.mapped++;if(a.geometry_partial)x.partial++;else x.complete++;}arr(a.states).forEach(s=>x.states.add(s));types.set(a.title,x)}
 const alertTypes=[...types.values()].map(x=>({...x,states:[...x.states].sort()})).sort((a,b)=>a.priority-b.priority||a.title.localeCompare(b.title));
 const mapped=alerts.filter(a=>a.visible!==false&&a.geometry.length),ffw=alerts.filter(a=>a.title==='Flash Flood Warning');
 return {alerts,alertTypes,alertMapped:mapped.length,alertComplete:mapped.filter(a=>!a.geometry_partial).length,alertPartial:mapped.filter(a=>a.geometry_partial).length,alertHidden:alerts.filter(a=>a.visible===false).length,ffwCount:ffw.length,ffwMapped:ffw.filter(a=>a.visible!==false&&a.geometry.length&&!a.geometry_partial).length,ffeCount:ffw.filter(a=>a.ffe===true).length,capAlertTotal:alerts.filter(a=>a.unit==='CAP message').length,zoneCoverage:{official:officialRef?'verified':'unavailable',edition:officialRef?'2026-04-16':null,officialMatched:alerts.filter(a=>a.geometry_basis?.startsWith('NWS official typed UGC')).length,status:zCurrent?zones.status:'unavailable',checked_at:zCurrent?zones.checked_at:null,matched:alerts.filter(a=>a.geometry_basis==='NWS GIS zones (generalized)').length}};
}
