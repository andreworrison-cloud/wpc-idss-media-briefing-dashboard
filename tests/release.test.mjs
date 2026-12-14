import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash} from 'node:crypto';
import {readRelease} from '../assets/release.js';
const now=Date.parse('2026-11-24T23:00:00Z');
const board=delta=>({schema:1,revision:new Date(now-delta*60000).toISOString(),sources:{},health:{},impacts:{},weather:{radar:{},mpd:{},winter:{},observations:{}}});
const response=body=>body?Response.json(body):new Response('Missing',{status:404});
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
test('one version check supplies both current documents and avoids repeat downloads',async()=>{
 const calls=[], briefing=board(0), shift={edition:null};
 const fetcher=async url=>{
   calls.push(url);
   if(url.includes('release.json'))return response({board:digest(briefing),handoff:digest(shift)});
   return response(url.includes('board.json')?briefing:shift);
 };
 const [current,handoff]=await Promise.all([readRelease('board',fetcher,now),readRelease('handoff',fetcher,now)]);
 assert.deepEqual(current,briefing);
 assert.deepEqual(handoff,shift);
 assert.equal(calls.length,3);
 assert.ok(calls.every(url=>url.startsWith('https://raw.githubusercontent.com/andreworrison-cloud/wpc-idss-media-briefing-dashboard/idss-public-current/')));
 assert.equal(await readRelease('board',fetcher,now+120000),current);
 assert.equal(calls.length,4);
 assert.match(calls[3],/release\.json/);
});
test('an unavailable publication permits a complete Pages backup',async()=>{
 const b=await readRelease('board',async url=>response(url.startsWith('./')?board(15):null),now);
 assert.equal(b.revision,board(15).revision);
});
test('repeated collector times accept new packages, reject mismatched bytes and never revert',async()=>{
 const original={...board(5),published_at:board(3).revision};
 const update={...original,published_at:board(1).revision};
 let advertised=original, delivered=original;
 const fetcher=async url=>response(url.includes('release.json')?{board:digest(advertised)}:delivered);
 assert.deepEqual(await readRelease('board',fetcher,now),original);
 advertised=update;
 assert.deepEqual(await readRelease('board',fetcher,now),original);
 delivered=update;
 assert.deepEqual(await readRelease('board',fetcher,now),update);
 advertised=delivered=original;
 assert.deepEqual(await readRelease('board',fetcher,now),update);
});
