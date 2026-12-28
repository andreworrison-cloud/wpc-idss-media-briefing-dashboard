import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,webcrypto} from 'node:crypto';
import {verifyReleaseIdentity,verifyBundle,fetchPublished,verifiedTransportIdentity,KEYS,MAX_AGE} from './transport-release.mjs';
if(!globalThis.crypto)globalThis.crypto=webcrypto;
const encode=x=>new TextEncoder().encode(JSON.stringify(x));
const sha=b=>createHash('sha256').update(b).digest('hex');
const now=Date.now(), generatedAt=new Date(now-1000).toISOString();
const bundle={schema:'wpc-idss-transport-v1',generatedAt,feeds:Object.fromEntries(KEYS.map(k=>[k,{status:'ok',checkedAt:generatedAt,type:'json',payload:{}}]))};
const bytes=encode(bundle),header={schema:'wpc-idss-transport-release-v1',generatedAt,bytes:bytes.length,sha256:sha(bytes)},hBytes=encode(header);
const manifest={board:'a'.repeat(64),handoff:'b'.repeat(64),transport:sha(bytes),'transport-release':sha(hBytes)};
test('all four identities bind the transportation header to the board release',async()=>{
 assert.deepEqual(await verifyReleaseIdentity(manifest,hBytes),header);
 assert.deepEqual(await verifyBundle(header,bytes,now),bundle);
});
test('older two-file and incomplete manifests rejected',async()=>{
 for(const key of Object.keys(manifest)){const m={...manifest};delete m[key];await assert.rejects(verifyReleaseIdentity(m,hBytes),/Incomplete atomic/)}
});
test('mixed header, recomputed header with other payload, corrupted bytes all rejected',async()=>{
 await assert.rejects(verifyReleaseIdentity(manifest,encode({...header,generatedAt:new Date(now).toISOString()})),/header does not match/);
 const fake=encode({...header,sha256:'c'.repeat(64)});
 await assert.rejects(verifyReleaseIdentity({...manifest,'transport-release':sha(fake)},fake),/checksum does not match/);
 await assert.rejects(verifyBundle(header,encode({...bundle,feeds:{}}),now),/stale or invalid|checksum/);
});
test('stale release is not verified or returned as zero',async()=>{
 await assert.rejects(verifyBundle(header,bytes,now+MAX_AGE),/stale/);
});
test('static adapter: rejects inconsistent header, accepts exact verified release, expires identity',async()=>{
 const original=globalThis.fetch;
 let active={...manifest,'transport-release':'d'.repeat(64)};
 globalThis.fetch=async url=>{
   if(url.pathname.endsWith('/release.json'))return new Response(JSON.stringify(active));
   if(url.pathname.endsWith('/transport-release.json'))return new Response(hBytes);
   if(url.pathname.endsWith('/transport.json'))return new Response(bytes);
   return new Response('',{status:404});
 };
 try{
   assert.equal((await fetchPublished('https://example.invalid/','rwis-oh',now)).status,503);
   assert.equal(verifiedTransportIdentity(now),null);
   active=manifest;
   assert.equal((await fetchPublished('https://example.invalid/','rwis-oh',now)).status,200);
   assert.deepEqual(verifiedTransportIdentity(now),{sha256:manifest.transport,headerSha:manifest['transport-release'],boardSha:manifest.board,generatedAt});
   assert.equal(verifiedTransportIdentity(now+90001),null);
   assert.equal((await fetchPublished('https://example.invalid/','rwis-oh',now+MAX_AGE)).status,503);
 }finally{globalThis.fetch=original}
});
