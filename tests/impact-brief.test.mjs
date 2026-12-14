import assert from 'node:assert/strict';
import test from 'node:test';
import {addImpactEvidence, exposureRecords, residentCount, activeAirEvents, alertTimes, publicWeatherEvidence} from '../assets/impact-logic.js';
const now=Date.parse('2026-11-24T23:00:00Z'), time=(m)=>new Date(now+m*60000).toISOString();
const record={id:'ero-d2',label:'Day 2 excessive rainfall',family:'Flood',status:'current',valid_end:time(100),fresh_until:time(30),population:1000,states:[{code:'FL',population:800},{code:'CA',population:200}],bands:[{id:'slight',label:'Slight',population:300,states:[{code:'FL',population:300}]}]};
const board={impacts:{exposure:{calculated_at:time(0),groups:{ero:[record]}},power:{status:'current',as_of:time(0),customers_out:7000,states_status:'current',states_as_of:time(0),states:[{state:'FL',name:'Florida',customers_out:50}]},aviation:{status:'ok',as_of:time(0),event_count:1,events:[{state:'CA',airport:'LAX',airport_name:'Los Angeles',kind:'departure_delay',label:'Departure delay',delay:'30 minutes'}]}}};
const make=(scope,at=now)=>addImpactEvidence(board,{states:[],wfos:[],family:'',...scope},at,()=>'',v=>v);
test('bulletin expiry controls visibility and never supplies the forecast end',()=>{
 const a={title:'Winter Weather Advisory',area:'Ottawa',office:'KGRR',states:['MI'],effective:time(-90),expires:time(30),valid_end:time(30),onset:time(70),ends:time(160)};
 const show=(e,at=now)=>publicWeatherEvidence({winter:{layers:[{id:'winter_alerts',status:'ok',retrieved_at:time(0),events:[e]}]}},{states:['MI'],wfos:['GRR'],family:'winter'},at,()=>'',v=>v).winter;
 assert.deepEqual(alertTimes(a,v=>v),['Hazard from '+a.onset+' through '+a.ends,'Bulletin expires '+a.expires]);
 assert.deepEqual(show(a),['Winter Weather Advisory for Ottawa from '+a.onset+' through '+a.ends+'.']);
 assert.deepEqual(show(a,Date.parse(a.expires)),[]);
 assert.deepEqual(show({...a,ends:null}),['Winter Weather Advisory for Ottawa beginning '+a.onset+'.']);
 assert.deepEqual(show({...a,onset:null,ends:null}),['Winter Weather Advisory for Ottawa. NWS bulletin expires '+a.expires+'.']);
 assert.deepEqual(alertTimes({...a,unit:'VTEC warning'},v=>v),['Bulletin expires '+a.expires]);
});
test('the alert population estimate is labeled with its snapshot time',()=>{
 const b={impacts:{exposure:{calculated_at:time(0),groups:{winter_alerts:[{...record,label:'Winter Weather Advisory',as_of:time(-1)}]}}}};
 const [line]=addImpactEvidence(b,{states:[],wfos:[]},now,()=>'',v=>v).exposureLines;
 assert.ok(line.includes('as of '+time(-1)));assert.ok(!line.includes(record.valid_end));
});
test('scoped brief cites only local accounts and the selected category',()=>{
 const result=make({states:['FL'],exposure_id:'ero-d2',band_id:'slight'});
 assert.match(result.lines.join(' '),/50 electric customer accounts/);assert.doesNotMatch(result.lines.join(' '),/7,000|Los Angeles/);
 assert.match(result.exposureLines.join(' '),/300 residents in FL/);
 assert.doesNotMatch(result.exposureLines.join(' '),/1,000/);
});
test('office-only and hazard-specific briefs preserve spatial and attribution limits',()=>{
 assert.deepEqual(make({wfos:['MFL']}),{lines:[],exposureLines:[]});
 assert.equal(make({states:['FL'],family:'flood'}).lines.length,0);
 assert.equal(residentCount({...record,status:'partial'},['AK']),null);
});
test('expired geometry and stale aviation are suppressed',()=>{
 assert.equal(exposureRecords(board,now+31*60000).length,0);
 assert.equal(activeAirEvents(board.impacts.aviation,now+31*60000).length,0);
});

test('FAA ground stops remain listed past the next advisory time while other expired notices fall out',()=>{
 const events=[{kind:'ground_stop',end_utc:time(-5)},{kind:'departure_delay',end_utc:time(-5)}];
 assert.deepEqual(activeAirEvents({status:'ok',as_of:time(0),events},now),[events[0]]);
});
