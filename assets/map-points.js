import {eligibleReport} from './report-evidence.js';
const SVGS={
 snow:'<path d="M12 2v20M3.3 7l17.4 10M3.3 17L20.7 7M9 4l3 3 3-3M9 20l3-3 3 3M4 10l4-1-1-4M17 19l-1-4 4-1M4 14l4 1-1 4M17 5l-1 4 4 1"/>',
 ice:'<path d="M12 2 21 12 12 22 3 12ZM12 7v7m0 2v1"/>',
 rain:'<path d="M12 2C10 7 5 11 5 15a7 7 0 0 0 14 0c0-4-5-9-7-13Zm-3 13c0 2 1 3 3 4"/>',
 wind:'<path d="M2 9h11a3 3 0 1 0-3-3m-8 7h16a3 3 0 1 0-3-3M5 17h8a3 3 0 1 1-3 3"/>',
 hail:'<path d="m12 2 5 6-5 6-5-6Zm-7 12 3 4-3 4-3-4Zm12 0 3 4-3 4-3-4Z"/>',
 cold:'<path d="M10 4a2 2 0 0 1 4 0v10a5 5 0 1 1-4 0Zm2 7v6m4-11h4"/>',
 heat:'<circle cx="12" cy="12" r="4"/><path d="M12 2v3m0 14v3M2 12h3m14 0h3M5 5l2 2m10 10 2 2M5 19l2-2M17 7l2-2"/>',
 effect:'<path d="m12 3 10 17H2Zm0 5v6m0 2v1"/>',
 plane:'<path d="m12 2 2 7 7 4v2l-7-2-1 5 3 2v1l-4-1-4 1v-1l3-2-1-5-7 2v-2l7-4Z"/>',
 gauge:'<path d="M7 3v12m4-10H7m4 4H7m4 4H7M2 18q3-3 6 0t6 0 6 0"/>',
 impact:'<path d="m12 2 10 10-10 10L2 12Zm0 5v6m0 3v1"/>'
};
export const POINT_COLORS={snow:'#1970B7',ice:'#7545A5',rain:'#087F80',wind:'#327045',hail:'#6B4DA9',cold:'#23639A',heat:'#B24E24',effect:'#9D4D27',plane:'#215E92',gauge:'#3279A6',impact:'#915B2F'};
export const POINT_LABELS={snow:'Snow / sleet',ice:'Ice',rain:'Rain',wind:'Wind',hail:'Hail',cold:'Cold',heat:'Heat',effect:'Observed impact',plane:'Airport program',gauge:'River gauge',impact:'Ground impact'};
export const textValue=v=>v===null||v===undefined||v===''?'':String(v);
export const utc=v=>{
  const d=new Date(v||'invalid');return Number.isFinite(+d)?d.toLocaleString('en-US',{timeZone:'UTC',month:'short',day:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23'})+' UTC':'';
};
export const pointSources={
  LSR:{one:'local storm report',many:'local storm reports',badge:'LSR'},
  PNS:{one:'PNS observation',many:'PNS observations',badge:'PNS'},
  NWPS:{one:'river gauge',many:'river gauges',badge:'NWPS'},
  FAA:{one:'airport notice',many:'airport notices',badge:'FAA'}
};
export function pointKey(p) {
  return JSON.stringify([p.source,p.id??[p.place,p.lat,p.lon,p.observedAt,p.title],p.noticeKey]);
}
export function pointCounts(rows) {
  const counts=new Map();
  for(const p of rows)counts.set(p.source,(counts.get(p.source)||0)+1);
  return counts;
}
export function pointCountLabel(source,count) {
  const type=pointSources[source];
  return count+' '+(count===1?type?.one||'entry':type?.many||'entries');
}
function groupTooltip(records,anchor) {
  const counts=pointCounts(records);
  const weather=[...counts.keys()].every(s=>s==='LSR'||s==='PNS');
  const title=counts.size===1?pointCountLabel(anchor.source,records.length):
    records.length+(weather?' nearby storm observations':' nearby entries');
  const types=[...new Set(records.map(p=>p.measure||POINT_LABELS[p.cat]).filter(Boolean))];
  const times=records.map(p=>Date.parse(p.observedAt)).filter(Number.isFinite);
  const lines=[];
  if(counts.size>1)lines.push([...counts].map(([s,n])=>pointCountLabel(s,n)).join(' · '));
  if(anchor.place)lines.push('Marker near '+anchor.place);
  if(types.length)lines.push(types.slice(0,3).join(' · ')+(types.length>3?' +'+(types.length-3)+' more':''));
  if(times.length)lines.push('Latest observation '+utc(Math.max(...times)));
  lines.push('Select to browse this group.');
  return {kind:'Map group',title,lines};
}
const human=v=>String(v||'').replace(/[_-]+/g,' ');
function categoryOf(raw) {
  if(POINT_COLORS[raw.category])return raw.category;
  const str=(raw.phenomenon||raw.title||'').toLowerCase();
  if(/freezing rain|ice acc|ice storm/.test(str))return 'ice';
  if(/snow|sleet|blizzard/.test(str))return 'snow';
  if(/rain|precip/.test(str))return 'rain';
  if(/gust|wind/.test(str)&&!str.includes('damage'))return 'wind';
  if(/hail/.test(str))return 'hail';return 'effect';
}
export function reportPoint(r) {
  const lat=r.latitude??r.lat, lon=r.longitude??r.lon;
  if(!Number.isFinite(lat)||!Number.isFinite(lon)||Math.abs(lat)>85||Math.abs(lon)>180)return null;
  const source=r.sourceType||'LSR', cat=categoryOf(r), val=r.value??r.magnitude;
  const measurement=Number.isFinite(val)&&r.unit?val+' '+r.unit:'';
  const place=[r.place||r.city||r.location,r.state].filter(Boolean).join(', ');
  const phenomenon=r.phenomenon||r.title||POINT_LABELS[cat];
  const value=r.trace?'Trace':measurement, knownQ=r.qualifier&&!/^(unknown|not reported)$/i.test(r.qualifier)?r.qualifier:'';
  const label=r.label||phenomenon, head=value?(/estimated/i.test(knownQ)?'Estimated ':'')+value+' · '+phenomenon:label;
  const duration=r.durationHours??r.accumulation_hours;
  const lines=[place,r.verificationNote,(r.observedAt||r.valid)?'Observed '+utc(r.observedAt||r.valid):'Observation time unavailable',
    [source==='PNS'?'Public Information Statement':'Local Storm Report',r.office||r.wfo].filter(Boolean).join(' · '),
    !value?'No amount reported':'',
    Number.isFinite(duration)?duration+' h accumulation':r.periodLabel,
    [r.measurementType&&human(r.measurementType),knownQ&&human(knownQ)].filter(Boolean).join(' · '),
    (r.issuedAt||r.issued)?'Issued '+utc(r.issuedAt||r.issued):'',
    ...(r.impactFlags||r.impact_flags||[]).map(human)].filter(Boolean);
  return {id:r.id,lat,lon,cat,source,color:POINT_COLORS[cat],title:head,place,lines,detail:lines.join(' · '),
    url:Object.hasOwn(r,'url')?r.url:r.source_url,verificationUrl:r.verificationUrl,value,record:r,
    measure:label,observedAt:r.observedAt||r.valid,issuedAt:r.issuedAt||r.issued,office:r.office||r.wfo,
    period:Number.isFinite(duration)&&duration>0?duration+' h accumulation':r.periodLabel,
    qualifier:knownQ,verificationNote:r.verificationNote,county:r.county,
    impacts:(r.impactFlags||r.impact_flags||[]).map(human).join(', ')};
}
export function detailNode(doc,info,expanded=false) {
  const root=doc.createElement('div');root.className='idss-detail-content';
  root.setAttribute('data-testid',expanded?'idss-geo-popup':'idss-geo-tooltip');
  const add=(type,t,cls)=>{const n=doc.createElement(type);n.className=cls||'';n.textContent=t;root.append(n);return n;};
  if(info.kind||info.source)add('span',info.kind||info.source,'idss-detail-type');
  add('strong',info.title||'Map detail','idss-detail-title');
  const lines=info.lines?.length?info.lines:info.detail?[info.detail]:[];
  for(const line of lines.slice(0,expanded?18:5))if(line)add('span',line,'idss-detail-line');
  if(expanded&&info.url){try{const url=new URL(info.url);if(url.protocol==='https:'){const a=add('a','Open source ↗','idss-detail-source');a.href=url.href;a.target='_blank';a.rel='noopener';}}catch{}}
  if(expanded&&info.verificationUrl){try{const u=new URL(info.verificationUrl);if(u.protocol==='https:'&&/\.(weather\.gov|noaa\.gov|iastate\.edu)$/.test(u.hostname)){const a=add('a','Supporting observation ↗','idss-detail-source');a.href=u.href;a.target='_blank';a.rel='noopener';}}catch{}}
  return root;
}
export function decorate(L,layer,info,opts={}) {
  const doc=opts.document||document;
  layer.bindTooltip(()=>detailNode(doc,info),{sticky:opts.sticky!==false,direction:'top',offset:[0,-7],opacity:1,className:'idss-geo-tooltip'});
  if(opts.onInspect){
    layer.on('click',()=>{layer.closeTooltip();opts.onInspect(layer.getElement?.());});
    return layer;
  }
  layer.bindPopup(()=>detailNode(doc,info,true),{minWidth:200,maxWidth:330,maxHeight:340,autoPanPadding:[18,25],className:'idss-geo-popup'});
  layer.on('click',()=>opts.onDetail?.(info));
  return layer;
}
export function mapAmount(info) {
  if(!info.value || (info.record && !eligibleReport(info.record)))return '';
  // Keep a source's explicit zero or trace. An unqualified number cannot be a measurement label.
  const value=textValue(info.value).trim();
  if(value!=='Trace' && (!/\d/.test(value)||!/[a-z°%]/i.test(value)))return '';
  return (/estimated/i.test(info.qualifier||'')?'≈':'')+value;
}
export function pointIcon(L,doc,info,count=1,showValue=false) {
  const span=doc.createElement('span');span.className='idss-glyph';
  span.style.setProperty('--glyph-color',info.color||POINT_COLORS[info.cat]||POINT_COLORS.effect);
  span.dataset.category=info.cat;span.setAttribute('data-testid','idss-report-glyph');
  const body=doc.createElement('span');body.className='idss-glyph-shape';
  body.innerHTML='<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">'+(SVGS[info.cat]||SVGS.effect)+'</svg>';
  span.append(body);
  const isGroup=count>1;
  const label=isGroup?'×'+count:showValue?mapAmount(info):'';
  if(label){
    const tag=doc.createElement('small');
    tag.className=isGroup?'idss-glyph-count':'idss-glyph-amount';
    tag.textContent=label;tag.setAttribute('aria-hidden','true');span.append(tag);
  }
  return L.divIcon({html:span,className:'idss-marker',iconSize:[22,22],iconAnchor:[11,11],popupAnchor:[0,-9],tooltipAnchor:[0,-5]});
}
export function observationsOnMap(L,map,target,rows,{onDetail,onInspect,showAmounts=false,doc=document}={}) {
  const zoom=map.getZoom(), box=map.getBounds().pad(.15), buckets=new Map(), index=new Map();
  const width=map.getSize().x<600?32:zoom<5?31:26;
  const clusters=[];
  const near=lon=>lon+360*Math.round((map.getCenter().lng-lon)/360);
  for(const info of rows) {
    if(!info)continue;
    index.set(info.id,info);
    const at=L.latLng(info.lat,near(info.lon));if(!box.contains(at))continue;
    // Screen-distance grouping keeps nearby marks legible as the map zoom changes.
    const px=map.latLngToContainerPoint(at),x=Math.floor(px.x/width),y=Math.floor(px.y/width);
    let found=null,best=width;
    for(let i=x-1;i<=x+1;i++)for(let j=y-1;j<=y+1;j++){
      for(const seed of buckets.get(i+','+j)||[]){
        const distance=seed.pixel.distanceTo(px);
        if(distance<best){best=distance;found=seed;}
      }
    }
    if(found)found.records.push(info);
    else{
      const seed={pixel:px,records:[info]},cell=x+','+y;
      if(!buckets.has(cell))buckets.set(cell,[]);buckets.get(cell).push(seed);clusters.push(seed);
    }
  }
  for(const {records} of clusters){
    const first=records.find(r=>eligibleReport(r.record))||records[0],more=records.length-1,at=L.latLng(first.lat,near(first.lon));
    const info=more?groupTooltip(records,first):first;
    const weather=first.source==='LSR'||first.source==='PNS';
    const marker=L.marker(at,{icon:pointIcon(L,doc,first,records.length,weather?showAmounts:zoom>=6.2),alt:info.title,title:'',keyboard:true,autoPanOnFocus:false,pane:'idss-points',
      zIndexOffset:more?Math.min(30,more):0}).addTo(target);
    decorate(L,marker,info,{document:doc,onDetail,sticky:false,onInspect:onInspect&&((origin)=>onInspect(records,first,origin))});
    const el=marker.getElement();
    if(el){
      el.setAttribute('aria-label',more?['Browse '+info.title,...info.lines.slice(0,-1)].join(', '):
        [pointSources[first.source]?.one||first.source,first.title,first.place!==first.title?first.place:''].filter(Boolean).join(', '));
      el.dataset.observationId=String(first.id||'');el.dataset.pointCount=String(records.length);
      if(onInspect){
        el.setAttribute('aria-controls','nearby-panel');
        el.addEventListener('keydown',e=>{if(e.key===' '){e.preventDefault();e.stopPropagation();marker.fire('click');}});
      }
    }
  }
  return index;
}
