import assert from 'node:assert/strict';
import fs from 'node:fs';
import {verifyBundle,feedResponse,KEYS,MAX_AGE} from './transport-release.mjs';
const dir=process.argv[2];
if(!dir)throw Error('Usage: node migration/test_transport.mjs <collected directory>');
const manifest=JSON.parse(fs.readFileSync(dir+'/transport-release.json','utf8'));
const bytes=fs.readFileSync(dir+'/transport.json'),now=Date.parse(manifest.generatedAt)+1000;
if(process.argv.includes('--live')) await verifyBundle(manifest,bytes,Date.now());
const bundle=await verifyBundle(manifest,bytes,now);
assert.deepEqual(Object.keys(bundle.feeds).sort(),[...KEYS].sort());
let accepted=0,failed=0;
for(const k of KEYS){
 const r=feedResponse(bundle,k,now);
 if(bundle.feeds[k].status==='ok'){assert.equal(r.status,200);assert.ok(r.headers.get('X-Transport-Checked'));accepted++;}
 else{assert.equal(r.status,503);failed++;}
}
assert.equal(feedResponse(bundle,'nec-wzdx',now).status,404);
assert.equal(feedResponse(bundle,'oh-incidents',now).status,404);
assert.equal(feedResponse(bundle,'ct-events',now).status,404);
assert.equal(feedResponse(bundle,'rwis-oh',now+MAX_AGE).status,503);
assert.equal(feedResponse({...bundle,feeds:{}},'rwis-oh',now).status,503);
assert.equal(feedResponse({...bundle,feeds:{'rwis-oh':{status:'ok',checkedAt:manifest.generatedAt,type:'json',payload:null}}},'rwis-oh',now).status,503);
await assert.rejects(verifyBundle(manifest,bytes,now+MAX_AGE),/stale/);
const corrupt=Buffer.from(bytes);corrupt[corrupt.length-10]^=1;
await assert.rejects(verifyBundle(manifest,corrupt,now),/checksum/);
await assert.rejects(verifyBundle({...manifest,generatedAt:'2099-01-01T00:00:00Z'},bytes,now),/invalid/);
console.log('Transport sidecar QA: '+accepted+' accepted / '+failed+' unavailable; checksum, stale, future, missing, malformed and excluded-source cases PASS.');
