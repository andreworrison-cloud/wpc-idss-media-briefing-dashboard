import {activeDay, currentAlerts, moduleState, classifyFamily, isoTime, messageState, safeURL} from './logic.js';
import {activeAirEvents, currentRivers, currentGroundReports, exposureRecords, freshImpact, gaugeColors} from './impact-logic.js';
import {ERO_COLORS,WSSI_COLORS,alertStyle} from './hazard-palette.js';
import {availableRows,collectionState,reportWindowEnd,scopedReports,reportAmount} from './observed-graphics.js';
import {eligibleReport} from './report-evidence.js';
import {sectionStatus} from './outage-layer.js';

// FEMA regional groupings: https://www.fema.gov/about/organization/regions
// US jurisdictions in the public feeds only; no claim of Compact-nation coverage.
export const REGIONS=[
 ['I','New England','CT ME MA NH RI VT','FEMA1'],
 ['II','New York / Caribbean','NJ NY PR VI','FEMA2'],
 ['III','Mid-Atlantic','DE DC MD PA VA WV','FEMA3'],
 ['IV','Southeast','AL FL GA KY MS NC SC TN','FEMA4'],
 ['V','Great Lakes','IL IN MI MN OH WI','FEMA5'],
 ['VI','South Central','AR LA NM OK TX','FEMA6'],
 ['VII','Central Plains','IA KS MO NE','FEMA7'],
 ['VIII','Northern Plains / Rockies','CO MT ND SD UT WY','FEMA8'],
 ['IX','Pacific Southwest','AZ CA HI NV AS GU MP','FEMA9'],
 ['X','Pacific Northwest / Alaska','AK ID OR WA','FEMA10']
].map(([id,name,states,map])=>({id,name,states:states.split(' '),map}));
const offshore=new Set(['AK','HI','PR','VI','AS','GU','MP']);
const ok=s=>['ok','current','partial'].includes(s);
const available=s=>['ok','current'].includes(s);
const integer=n=>Number.isSafeInteger(n)&&n>=0;
const number=n=>Number.isFinite(n)?n.toLocaleString('en-US'):'—';
const short=n=>Number.isFinite(n)?new Intl.NumberFormat('en-US',{notation:'compact',maximumFractionDigits:1}).format(n):'—';
const cell=(label,detail='',color='',partial=false)=>({label,detail,color,partial});
const unknown=why=>cell('—',why);
const countCell=(n,unit,color,partial,detail)=>n===0&&partial?unknown('No verified count · partial coverage'):cell(number(n),unit+(partial?' · partial':''),n>0?color:'',partial,detail);
const intersects=(states,region)=>Array.isArray(states)&&states.some(s=>region.states.includes(s));
const tally=(rows,region)=>rows.filter(r=>region.states.includes(r.state));
const sameEdition=(r,d)=>r&&d&&['issued','valid_start','valid_end'].every(k=>Number.isFinite(Date.parse(r[k]))&&Date.parse(r[k])===Date.parse(d[k]));
function forecastCell(record,edition,region,kind){
 const limited=region.states.some(s=>offshore.has(s)), coverage=limited?' · CONUS only':'';
 if(!edition)return unknown('Current forecast unavailable'+coverage);
 if(kind==='ero'&&edition.no_risk_area===true)return cell('None issued','CONUS · verified');
 if(!record||!sameEdition(record,edition)||!ok(record.status))return unknown('Matched Census coverage unavailable'+coverage);
 const bands=(record.bands||[]).filter(b=>kind==='ero'||['Moderate','Major','Extreme'].includes(b.label)).map(b=>({...b,n:(b.states||[]).filter(s=>region.states.includes(s.code)&&integer(s.population)).reduce((sum,s)=>sum+s.population,0)})).filter(b=>b.n>0).sort((a,b)=>b.rank-a.rank);
 const total=bands.reduce((sum,b)=>sum+b.n,0),partial=record.status==='partial';
 if(!bands.length)return partial?unknown('Partial Census coverage'+coverage):cell('No match','No populated center'+coverage);
 const top=bands[0];
 return cell(top.label,(partial?'≥ ':'')+short(total)+' est.'+(partial?' · partial':'')+coverage,(kind==='ero'?ERO_COLORS:WSSI_COLORS)[top.label]||'',partial);
}
function alertCell(alerts,status,region,family){
 if(!ok(status))return unknown(status==='stale'?'NWS alert inventory stale':'NWS alert source unavailable');
 const rows=alerts.filter(a=>a.unit!=='VTEC warning'&&classifyFamily(a)===family&&intersects(a.states,region));
 const unique=[...new Map(rows.map(a=>[a.id,a])).values()];
 const rank=a=>alertStyle(a.title).priority;
 const top=unique.slice().sort((a,b)=>rank(a)-rank(b))[0];
 const partial=status==='partial'||alerts.some(a=>!a.states?.length);
 if(!top)return partial?unknown('Partial alert inventory'):cell('0','Active bulletins');
 return cell(number(unique.length),top.title+(partial?' · partial':''),alertStyle(top.title).color,partial);
}
function powerCell(p,region,now){
 if(sectionStatus(p,'state',now).status!=='current')return unknown('Current state outage data unavailable');
 const by=new Map();for(const state of p.states||[]){if(integer(state.customers_out))by.set(state.state,by.has(state.state)?null:state);}
 const covered=region.states.filter(s=>by.get(s));
 if(!covered.length)return unknown('No reporting jurisdiction');
 const n=covered.reduce((sum,s)=>sum+by.get(s).customers_out,0);
 const partial=p.status==='partial'||covered.length!==region.states.length||covered.some(s=>!(by.get(s).customers_tracked>0||by.get(s).coverage_percent>0));
 if(!n&&partial)return unknown('Zero not verified · partial utility coverage');
 return cell(number(n),'Customers · '+covered.length+'/'+region.states.length+' areas · '+isoTime(p.states_as_of)+(partial?' · partial':''),n>=100000?'#e65356':n>=10000?'#e88f40':n>0?'#cfb269':'',partial);
}
function countImpact(source,rows,region,now,age,key,unit,color,limited=false){
 if(!freshImpact(source,now,age))return unknown('Source unavailable or stale');
 const items=tally(rows,region);
 const partial=limited||source.status==='partial'||rows.some(r=>!r.state);
 const n=new Set(items.map(key).filter(Boolean)).size;
 return countCell(n,unit,color,partial);
}
export function regionalModel(board,day=1,now=Date.now()){
 const alerts=currentAlerts(board,now),status=moduleState(board,'alerts',now);
 const records=exposureRecords(board,now),edition=activeDay(board,day,now);
 const er=records.find(r=>r.group==='ero'&&r.day===day&&sameEdition(r,edition));
 const winter=board?.weather?.winter?.layers?.find(l=>l.id==='wssi_d1_3');
 const wi=winter&&ok(winter.status)&&Date.parse(winter.fresh_until)>now&&Date.parse(winter.valid_end)>now?winter:null;
 const wr=records.find(r=>r.group==='winter'&&['wssi-d1-3','wssi-all-d1-3'].includes(r.id)&&sameEdition(r,wi));
 const p=board?.impacts?.power,a=board?.impacts?.aviation,g=board?.impacts?.ground;
 const air=activeAirEvents(a,now),rivers=currentRivers(g?.rivers,now),ground=currentGroundReports(g?.reports,now);
 const road=ground.filter(r=>r.categories?.includes('roadClosure'));
 const riverLimited=Number.isInteger(g?.rivers?.availableCount)&&g.rivers.availableCount>(g.rivers.sites||[]).length;
 const groundLimited=Number.isInteger(g?.reports?.availableCount)&&g.reports.availableCount>(g.reports.items||[]).length;
 return REGIONS.map(region=>{
  const flood=tally(rivers,region),top=flood.find(r=>r.category==='major')||flood.find(r=>r.category==='moderate')||flood[0];
  return {region,cells:{
    ero:forecastCell(er,edition,region,'ero'),winter:forecastCell(wr,wi,region,'winter'),
    flood:alertCell(alerts,status,region,'flood'),severe:alertCell(alerts,status,region,'severe'),
    wind:alertCell(alerts,status,region,'wind'),
    power:powerCell(p,region,now),
    aviation:countImpact(a,air,region,now,30,r=>r.airport,'Airports','#5fc8df'),
    river:countImpact(g?.rivers,rivers,region,now,60,r=>r.id,'Flood gauges',gaugeColors[top?.category]||'#68c8bc',riverLimited),
    ground:countImpact(g?.reports,ground,region,now,60,r=>r.id,'Reports · 24 h','#d6a67c',groundLimited),
    road:countImpact(g?.reports,road,region,now,60,r=>r.id,'Closure reports','#d6a67c',groundLimited||!g?.reports?.supportedCategories?.includes('roadClosure'))
  }};
 });
}
const columns=[['ero','ERO'],['winter','WSSI D1–3'],['flood','Flood'],['severe','Severe'],['wind','Wind'],['power','Power'],['aviation','Aviation'],['river','River flood'],['road','Roads'],['ground','Ground']];
const node=(tag,text,cls)=>{const n=document.createElement(tag);if(text!=null)n.textContent=text;if(cls)n.className=cls;return n;};
export function forecastExposureSeries(board,regionId='US',now=Date.now()){
 const region=REGIONS.find(r=>r.id===regionId),records=exposureRecords(board,now);
 return Array.from({length:5},(_,i)=>{
  const day=i+1,edition=activeDay(board,day,now),record=records.find(r=>r.group==='ero'&&r.day===day&&sameEdition(r,edition));
  const base={day,edition,regionId,amount:null,bands:[],partial:false};
  if(!edition)return base;
  if(edition.no_risk_area===true)return {...base,amount:0};
  if(!record||!ok(record.status)||!Array.isArray(record.bands)||!record.bands.length)return base;
  const bands=record.bands.map(b=>{
    if(!ERO_COLORS[b.label])return null;
    let amount=b.population;
    if(region){
      if(!Array.isArray(b.states)||!integer(b.population)||b.states.some(s=>!integer(s.population))||b.states.reduce((sum,s)=>sum+s.population,0)!==b.population)return null;
      amount=b.states.filter(s=>region.states.includes(s.code)&&integer(s.population)).reduce((sum,s)=>sum+s.population,0);
    }
    return integer(amount)?{label:b.label,amount,color:ERO_COLORS[b.label]}:null;
  });
  if(bands.some(b=>!b))return base;
  const amount=bands.reduce((sum,b)=>sum+b.amount,0),partial=record.status==='partial';
  if(!region&&integer(record.population)&&record.population!==amount)return base;
  return {...base,amount:amount||!partial?amount:null,bands,partial};
 });
}
function renderEvolution(host,board,regionId,onSelect,day){
 const values=forecastExposureSeries(board,regionId),peak=Math.max(1,...values.map(d=>d.amount||0));host.replaceChildren();
 const region=REGIONS.find(r=>r.id===regionId);
 for(const v of values){
  const b=node('button',null,'exposure-day');b.type='button';b.dataset.day=String(v.day);b.setAttribute('aria-pressed',String(v.day===day));
  b.append(node('span','Day '+v.day,'exposure-day-label'),node('strong',v.amount===null?'—':(v.partial?'≥ ':'')+short(v.amount)));
  const track=node('span',null,'exposure-bar');track.setAttribute('aria-hidden','true');
  for(const band of v.bands){const part=node('i');part.style.background=band.color;part.style.width=(100*band.amount/peak)+'%';track.append(part);}
  b.append(track,node('small',v.amount===null?'Exposure unavailable':v.amount===0?'No matched residents':v.bands.filter(a=>a.amount>0).map(a=>a.label+' '+short(a.amount)).join(' · ')));
  if(v.edition)b.append(node('small',isoTime(v.edition.valid_start,true)+' – '+isoTime(v.edition.valid_end,true)));
  b.title='Day '+v.day+' · '+(v.amount===null?'Exposure unavailable':number(v.amount)+' estimated residents'+(v.partial?' · partial coverage':''))+' · CONUS';
  b.onclick=()=>onSelect(region,'ero',v.day,{label:'ERO Day '+v.day,detail:b.title});host.append(b);
 }
}
export function mountRegionalMatrix(host,onSelect){
 let board=null,day=1;
 const selector=document.getElementById('exposure-region'),evolution=document.getElementById('regional-exposure-forecast');
 for(const r of REGIONS){const option=node('option','Region '+r.id+' · '+r.name);option.value=r.id;selector.append(option);}
 selector.onchange=()=>renderEvolution(evolution,board,selector.value,onSelect,day);
 function render(){
  renderEvolution(evolution,board,selector.value,onSelect,day);
  const rows=regionalModel(board,day);
  const table=node('table',null,'regional-table');const head=node('thead');
  const group=node('tr');const regionHead=node('th','FEMA region');regionHead.rowSpan=2;regionHead.scope='col';group.append(regionHead);
  for(const [label,span] of [['Forecast threats',2],['Active NWS alerts',3],['Observed infrastructure & ground impacts',5]]){
   const h=node('th',label);h.colSpan=span;h.scope='colgroup';group.append(h);
  }
  const sub=node('tr');for(const [key,label] of columns){const h=node('th',key==='ero'?'ERO D'+day:label);h.scope='col';sub.append(h);}
  head.append(group,sub);const body=node('tbody');
  for(const {region,cells} of rows){
   const tr=node('tr'),th=node('th');th.scope='row';
   const b=node('button',null,'region-select');b.type='button';b.append(node('strong','Region '+region.id),node('small',region.name));b.title=region.states.join(', ');b.onclick=()=>onSelect(region,'brief',day);th.append(b);tr.append(th);
   for(const [key,label] of columns){
    const c=cells[key],td=node('td'),button=node('button',null,'matrix-cell');
    button.type='button';button.dataset.region=region.id;button.dataset.metric=key;button.dataset.partial=String(c.partial);if(c.color)button.style.setProperty('--matrix-signal',c.color);
    button.append(node('strong',c.label),node('small',c.detail));button.title=region.name+' · '+label+': '+c.label+' · '+c.detail;
    button.setAttribute('aria-label',button.title);button.onclick=()=>{selector.value=region.id;renderEvolution(evolution,board,region.id,onSelect,day);onSelect(region,key,day,c);};td.append(button);tr.append(td);
   }body.append(tr);
  }table.append(head,body);host.replaceChildren(table);
 }
 const field=document.getElementById('matrix-day');field.onchange=()=>{day=Number(field.value);render();};
 return {update(b){board=b;render();},setDay(d){if(d!==day){day=d;field.value=String(d);render();}}};
}
const leaderSpecs=[['snowfall','Snowfall','in','snow'],['iceAccretion','Ice accretion','in','ice'],['rainfall','Rainfall','in','rain'],['windGust','Wind gusts','mph','wind']];
export function measurementLeaders(obs,hours,now=Date.now()){
 const rows=scopedReports(availableRows(obs,now),{hours},reportWindowEnd(obs,now));
 return leaderSpecs.map(([type,title,unit,icon])=>{
  const seen=new Set();const values=rows.filter(r=>eligibleReport(r)&&r.measurementType===type&&r.unit===unit&&Number.isFinite(r.value)&&r.value>0&&!r.trace&&!/estimated/i.test(r.qualifier||'')&&safeURL(r.url)).sort((a,b)=>b.value-a.value).filter(r=>{
   const k=[r.place,r.state,r.observedAt,r.value,r.unit,r.durationHours,r.periodLabel].join('|');if(seen.has(k))return false;seen.add(k);return true;
  }).slice(0,5);return {title,unit,icon,values};
 });
}
export function mountExtremes(host,onSelect){
 let obs;const hours=document.getElementById('overview-report-hours');
 function render(){
  const now=Date.now(),state=collectionState(obs,now);host.replaceChildren();
  if(!ok(state)){host.append(node('p','Current measured-report inventory unavailable.','monitor-empty'));return;}
  const caption=node('p','Past '+hours.value+' h through '+isoTime(reportWindowEnd(obs,now),true)+(state==='partial'?' · Partial bulletin coverage':'')+' · Preliminary; accumulation periods may differ.','matrix-caption');
  const grid=node('div',null,'extremes-grid');
  for(const {title,icon,values} of measurementLeaders(obs,Number(hours.value),now)){
   const section=node('section',null,'extreme-card');section.append(node('h3',title));section.dataset.measure=icon;
   if(!values.length)section.append(node('p','No qualifying amount in available reports.','monitor-empty'));
   for(const r of values){const b=node('button',null,'extreme-row');b.type='button';b.append(node('span',[r.place,r.state].filter(Boolean).join(', ')),node('strong',reportAmount(r)));const track=node('span',null,'extreme-track'),bar=node('i');bar.style.width=(100*r.value/values[0].value)+'%';track.append(bar);b.append(track,node('small',isoTime(r.observedAt,true)+' · '+r.sourceType+' / '+r.office+(r.durationHours?' · '+r.durationHours+' h':'')));b.onclick=()=>onSelect(r);section.append(b);}
   grid.append(section);
  }host.append(caption,grid);
 }
 hours.onchange=render;return {update(o){obs=o;render();}};
}
export function renderFeaturedMessages(host,board,now=Date.now()){
 host.replaceChildren();
 const active=(board?.sources?.messages?.items||[]).filter(m=>m.owner==='WPC'&&messageState(board,m,now)==='active');
 if(!active.length){host.append(node('p','No active WPC Key Message graphic verified in the current collection.','monitor-empty'));return;}
 for(const m of active){const url=safeURL(m.source_url);if(!url)continue;
  const tile=node('article',null,'message-card'),a=node('a');a.href=url;a.target='_blank';a.rel='noopener';
  if(new URL(url).hostname.endsWith('wpc.ncep.noaa.gov')&&/\.png$/i.test(new URL(url).pathname)){
   const image=node('img');image.alt=m.title;image.loading='lazy';image.src=url;image.onerror=()=>{image.remove();};a.append(image);
  }
  a.append(node('strong',m.title));tile.append(a,node('small','Issued '+isoTime(m.issued_at,true)+' · Expires '+isoTime(m.valid_end,true)+' · Open exact official graphic to verify edition'));host.append(tile);
 }
}
