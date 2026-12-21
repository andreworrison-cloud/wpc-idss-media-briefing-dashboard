import test from 'node:test';
import assert from 'node:assert/strict';
import {regionalModel,REGIONS,measurementLeaders,forecastExposureSeries} from '../assets/regional-briefing.js';
import {recentOutageChange} from '../assets/overview.js';
import {previewData} from '../assets/forecast-previews.js';
import {briefingFocus} from '../assets/briefing-focus.js';
const now=Date.parse('2026-12-21T16:30Z');
const at=m=>new Date(now+m*60000).toISOString();
const polygon={type:'Polygon',coordinates:[[[-97,36],[-94,36],[-94,40],[-97,40],[-97,36]]]};
const snapshot=()=>{
 const d=n=>({day:n,status:'current',issued:at(-20),retrieved_at:at(-2),fresh_until:at(60),valid_start:at((n-1)*1440-60),valid_end:at(n*1440-60),features:n===1?[]:[{type:'Feature',geometry:polygon,properties:{rank:2,risk:'Slight'}}],no_risk_area:n===1});
 const days=Array.from({length:5},(_,i)=>d(i+1));
 const records=days.map(v=>({...v,id:'ero-d'+v.day,label:'Day '+v.day+' excessive rainfall',family:'Flood',population:v.day===1?0:3000,bands:v.day===1?[]:[{id:'slight',rank:2,label:'Slight',population:2000,states:[{code:'KS',population:1200},{code:'MO',population:800}]},{id:'marginal',rank:1,label:'Marginal',population:1000,states:[{code:'IA',population:1000}]}]}));
 return {sources:{ero:{status:'ok',retrieved_at:at(-2),days},alerts:{status:'ok',retrieved_at:at(-1),events:[{id:'test',title:'Tornado Warning',family:'Severe',states:['KS'],effective:at(-10),expires:at(30)}]}},impacts:{exposure:{status:'current',calculated_at:at(-1),groups:{ero:records}},power:{status:'current',as_of:at(-1),states_status:'current',states_as_of:at(-1),states:[{state:'KS',customers_out:50,customers_tracked:1000},{state:'MO',customers_out:20,customers_tracked:1000}]},aviation:{status:'ok',as_of:at(-1),events:[{airport:'MCI',state:'MO',kind:'departure_delay'},{airport:'MCI',state:'MO',kind:'arrival_delay'}]},ground:{rivers:{status:'ok',asOf:at(-1),periodHours:24,sites:[{id:'1',state:'MO',category:'major',observedAt:at(-5)}]},reports:{status:'partial',asOf:at(-1),periodHours:24,items:[]}}},weather:{observations:{status:'ok',asOf:at(-1),features:[],sources:{}}}};
};
const row=(b,day,id='VII')=>regionalModel(b,day,now).find(r=>r.region.id===id).cells;
test('FEMA jurisdictions partition 50 states, DC and five territories without double count',()=>{
 const codes=REGIONS.flatMap(r=>r.states);assert.equal(codes.length,56);assert.equal(new Set(codes).size,56);
});
test('forecast day changes only forecast cells; severe, power and aviation remain observed/current',()=>{
 const b=snapshot();const first=row(b,1),second=row(b,2);
 assert.equal(first.ero.label,'None issued');assert.equal(second.ero.label,'Slight');
 assert.match(second.ero.detail,/3K est\./);assert.deepEqual(first.power,second.power);assert.equal(second.power.label,'70');assert.equal(second.power.partial,true);
 assert.equal(second.severe.label,'1');assert.equal(second.aviation.label,'1');assert.equal(second.river.label,'1');assert.equal(second.ground.label,'—');
});
test('partial or stale records never masquerade as zero',()=>{
 const b=snapshot();b.impacts.power.states_as_of=at(-2);assert.equal(row(b,2).power.label,'70');
 b.impacts.power.states_as_of=at(-31);assert.equal(row(b,2).power.label,'—');
 b.impacts.exposure.groups.ero[1].issued=at(-30);assert.equal(row(b,2).ero.label,'—');
 assert.equal(row(b,2,'I').power.label,'—');
 b.sources.alerts.status='partial';assert.equal(row(b,2,'I').severe.label,'—');
});
test('Day 1–5 preview joins only the corresponding forecast exposure edition',()=>{
 const b=snapshot();for(let d=1;d<=5;d++){const p=previewData('ero'+d,b,now);assert.equal(p.population,d===1?0:3000);assert.equal(p.message,d===1?'No risk area issued':'Slight risk');}
 b.impacts.exposure.groups.ero[3].issued=at(-99);assert.equal(previewData('ero4',b,now).population,null);
});
test('explicit forecast focus never silently reverts to unrelated hazard',()=>{
 const b=snapshot();assert.equal(briefingFocus(b,'',now,1).selected.day,1);assert.match(briefingFocus(b,'',now,1).selected.label,/no risk area/);
 const d=briefingFocus(b,'',now,5).selected;assert.equal(d.day,5);assert.equal(d.population,2000);
});
test('measured leaders filter wrong units, expired observations and duplicate measurements',()=>{
 const b=snapshot(),base={sourceType:'LSR',measurementType:'snowfall',unit:'in',qualifier:'Measured',place:'Place',state:'KS',office:'TOP',url:'https://mesonet.agron.iastate.edu/a',observedAt:at(-5),issuedAt:at(-3),value:5};
 b.weather.observations.features=[{...base,id:'1'},{...base,id:'2'},{...base,id:'3',value:99,unit:'cm'},{...base,id:'4',value:10,observedAt:at(-400)},{...base,id:'5',value:11,qualifier:'Estimated'}];
 assert.deepEqual(measurementLeaders(b.weather.observations,6,now)[0].values.map(v=>v.id),['1']);
});

test('region exposure uses matching edition, exclusive bands and no incomplete zero',()=>{
 const b=snapshot(),series=forecastExposureSeries(b,'VII',now);
 assert.deepEqual(series.map(x=>x.amount),[0,3000,3000,3000,3000]);
 assert.deepEqual(series[1].bands.map(x=>x.amount),[2000,1000]);
 assert.equal(forecastExposureSeries(b,'I',now)[1].amount,0);
 b.impacts.exposure.groups.ero[1].status='partial';
 assert.equal(forecastExposureSeries(b,'I',now)[1].amount,null);
 b.impacts.exposure.groups.ero[2].bands[0].states.pop();
 assert.equal(forecastExposureSeries(b,'VII',now)[2].amount,null);
});
test('road column counts closure reports once, recognizes capped inventory and does not count stranded vehicles',()=>{
 const b=snapshot(),g=b.impacts.ground.reports;
 g.status='ok';g.supportedCategories=['roadClosure'];g.items=[{id:'a',state:'KS',observedAt:at(-3),categories:['roadClosure','rescue']},{id:'b',state:'KS',observedAt:at(-4),categories:['strandedVehicle']}];g.availableCount=2;
 assert.equal(row(b,2).road.label,'1');assert.equal(row(b,2).ground.label,'2');
 g.availableCount=3;assert.equal(row(b,2).road.partial,true);assert.equal(row(b,2,'I').road.label,'—');
});
test('CAP bulletin matrix avoids double counting reconciled VTEC warnings',()=>{
 const b=snapshot();b.sources.alerts.events.push({...b.sources.alerts.events[0],id:'vtec',unit:'VTEC warning'});
 assert.equal(row(b,2).severe.label,'1');
});
test('national outage change uses independently dated exact endpoints',()=>{
 const h={status:'current',as_of:at(0),start:at(-180),step_minutes:15,counts:Array.from({length:13},(_,i)=>100+i)};
 assert.equal(recentOutageChange(h,now).change,12);
 h.counts[0]=null;assert.equal(recentOutageChange(h,now),null);
});
