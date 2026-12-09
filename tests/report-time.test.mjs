import test from 'node:test';
import assert from 'node:assert/strict';
import {reportWindowEnd,scopedReports,sourceCountsLabel,timeBins} from '../assets/observed-graphics.js';

test('report time chart uses actual observation times and preserves source counts at both edges',()=>{
  const end=Date.parse('2026-11-25T00:00:00Z');
  const r=(hours,sourceType)=>({sourceType,observedAt:new Date(end-hours*3600000).toISOString()});
  const bins=timeBins([r(48,'LSR'),r(44,'PNS'),r(0,'PNS'),r(50,'LSR'),{sourceType:'PNS',issuedAt:new Date(end).toISOString()}],end,48);
  assert.equal(bins[0].LSR,1);
  assert.equal(bins[1].PNS,1);
  assert.equal(bins.at(-1).rows.length,1);
  assert.equal(bins.flatMap(b=>b.rows).length,3);
});

test('the map, list and histogram can use the collection cutoff even after a later refresh',()=>{
  const asOf='2026-12-09T14:50:00Z',now=Date.parse('2026-12-09T15:10:00Z');
  const end=reportWindowEnd({asOf,checkedAt:'2026-12-09T15:05:00Z'},now);
  assert.equal(end,Date.parse(asOf));
  assert.equal(reportWindowEnd({asOf:'2026-12-09T15:11:00Z'},now),now);
  const rows=[{sourceType:'LSR',observedAt:'2026-12-07T14:50:00Z'},{sourceType:'PNS',observedAt:asOf},{sourceType:'LSR',observedAt:'2026-12-09T14:51:00Z'}];
  assert.equal(scopedReports(rows,{hours:48},end).length,2);
  assert.equal(timeBins(rows,end,48).flatMap(b=>b.rows).length,2);
  assert.equal(sourceCountsLabel(1,2),'1 local storm report · 2 PNS observations');
  assert.equal(sourceCountsLabel(0,0,'PNS',{pns:{status:'unavailable'}}),'PNS coverage unavailable');
});
