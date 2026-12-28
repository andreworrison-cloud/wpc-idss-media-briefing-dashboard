import {test} from 'node:test';
import assert from 'node:assert/strict';
import {resolveOfficialZones} from '../live/nws-zone-reference.js';
const zone='KYZ087',ref={has:(kind,id)=>kind==='forecast'&&id===zone,geometry:()=>({type:'Polygon',coordinates:[[[-84,37],[-83,37],[-83,38],[-84,37]]]})};
const base={unit:'CAP message',ugc:[zone],zone_urls:['https://api.weather.gov/zones/forecast/'+zone],title:'Special Weather Statement'};
test('explicit zone-based SPS gets only its official forecast zone',()=>{
 const x=resolveOfficialZones(base,ref);assert.equal(x.geometry.length,1);assert.deepEqual(x.missing,[]);
});
test('no zone substitution for storm-based flash flood warnings or untyped SPS',()=>{
 assert.equal(resolveOfficialZones({...base,title:'Flash Flood Warning'},ref),null);
 assert.equal(resolveOfficialZones({...base,zone_urls:[]},ref),null);
 assert.equal(resolveOfficialZones({...base,zone_urls:['https://api.weather.gov/zones/county/KYC013']},ref),null);
});
