// Sidecar adapter shared by static release rehearsal and eventual GitHub Pages.
// No private origin, credential, or unqualified fallback in static mode.
export const KEYS=Object.freeze([...Array.from({length:5},(_,i)=>'wy-'+(i+1)),'mt-events','mt-conditions','me-turnpike','mi-bridge','oh-turnpike','ma-wzdx','ri-travel-advisories',...'oh mi ct ma me nh vt ri'.split(' ').map(s=>'rwis-'+s)]);
export const MAX_AGE=22*60*1000;
export const fresh=(stamp,now)=>Number.isFinite(Date.parse(stamp))&&Date.parse(stamp)<=now+120000&&now-Date.parse(stamp)<=MAX_AGE;
const max=16*1024*1024;
const sha256=async bytes=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),x=>x.toString(16).padStart(2,'0')).join('');
export async function verifyReleaseIdentity(hashes,headerBytes){
 if(!hashes||!['board','handoff','transport','transport-release'].every(k=>/^[0-9a-f]{64}$/.test(hashes[k]||'')))throw Error('Incomplete atomic release manifest');
 if(headerBytes.byteLength>4096||await sha256(headerBytes)!==hashes['transport-release'])throw Error('Transport header does not match atomic release');
 const m=JSON.parse(new TextDecoder().decode(headerBytes));
 if(m.sha256!==hashes.transport)throw Error('Transport checksum does not match atomic release');
 return m;
}
export async function verifyBundle(manifest,bytes,now=Date.now()){
 if(manifest?.schema!=='wpc-idss-transport-release-v1'||!fresh(manifest.generatedAt,now)||!(/^[0-9a-f]{64}$/).test(manifest.sha256)||!Number.isInteger(manifest.bytes)||manifest.bytes!==bytes.byteLength||bytes.byteLength>max)throw Error('Transport release stale or invalid');
 const sha=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),x=>x.toString(16).padStart(2,'0')).join('');
 if(sha!==manifest.sha256)throw Error('Transport release checksum mismatch');
 const b=JSON.parse(new TextDecoder().decode(bytes));
 if(b.schema!=='wpc-idss-transport-v1'||b.generatedAt!==manifest.generatedAt||!b.feeds||Object.keys(b.feeds).some(k=>!KEYS.includes(k)))throw Error('Transport release schema mismatch');
 return b;
}
export function feedResponse(bundle,key,now=Date.now()){
 if(!KEYS.includes(key))return new Response('Unknown feed',{status:404});
 const f=bundle?.feeds?.[key];
 if(!fresh(bundle?.generatedAt,now)||!f||f.status!=='ok'||!fresh(f.checkedAt,now)||!['text','json'].includes(f.type)||f.type==='text'&&typeof f.payload!=='string'||f.type==='json'&&(!f.payload||typeof f.payload!=='object'))return new Response('Transport feed unavailable or stale',{status:503});
 return new Response(f.type==='json'?JSON.stringify(f.payload):f.payload,{headers:{'Content-Type':f.type==='json'?'application/json':'text/plain','X-Transport-Checked':f.checkedAt}});
}
let cache=null,inflight=null;
export function verifiedTransportIdentity(now=Date.now()){
 return cache&&fresh(cache.bundle.generatedAt,now)&&now-cache.checked<=90000?{sha256:cache.sha256,headerSha:cache.headerSha,boardSha:cache.boardSha,generatedAt:cache.bundle.generatedAt}:null;
}
async function loadPublished(base,now){
  if(!cache||cache.base!==base||now-cache.checked>90000||!fresh(cache.bundle.generatedAt,now)){
   if(!inflight)inflight=(async()=>{
    const req=async name=>{const r=await fetch(new URL(name,base),{cache:'no-store',credentials:'omit',signal:AbortSignal.timeout(20000)});if(!r.ok)throw Error('Transport release HTTP '+r.status);return r};
    const hashes=await (await req('release.json?t='+Math.floor(now/120000))).json();
    const header=await (await req('transport-release.json?v='+encodeURIComponent(hashes['transport-release']||''))).arrayBuffer();
    const m=await verifyReleaseIdentity(hashes,header);
    if(!fresh(m.generatedAt,now)||!Number.isInteger(m.bytes)||m.bytes>max)throw Error('Transport release unavailable or stale');
    const r=await req('transport.json?v='+encodeURIComponent(m.sha256));
    const b=await verifyBundle(m,await r.arrayBuffer(),now);
    cache={base,bundle:b,checked:now,sha256:m.sha256,headerSha:hashes['transport-release'],boardSha:hashes.board};return b;
   })().finally(()=>inflight=null);
   await inflight;
  }
  return cache.bundle;
}
export async function fetchPublished(base,key,now=Date.now()){
 if(!KEYS.includes(key))return new Response('Unknown feed',{status:404});
 try{return feedResponse(await loadPublished(base,now),key,now)}catch(e){return new Response('Transport release not verified',{status:503})}
}
export async function fetchPublishedHeat(base,key,now=Date.now()){
 const bundle=await loadPublished(base,now),heat=bundle.heat,group=key==='filetimes'||key.startsWith('det-')?heat?.det:heat?.prob;
 if(heat?.schema!=='wpc-idss-heat-v1'||!fresh(group?.checkedAt,now)||typeof group.manifest!=='string')throw Error('HeatRisk source unavailable or stale');
 if(key==='filetimes')return new Response(group.manifest);
 if(key==='prob-files')return new Response(group.manifest,{headers:{'Content-Type':'application/json'}});
 const packed=group.rasters?.[key];if(typeof packed!=='string'||packed.length>12*1024*1024)throw Error('HeatRisk grid unavailable');
 return new Response(Uint8Array.from(atob(packed),x=>x.charCodeAt(0)));
}
