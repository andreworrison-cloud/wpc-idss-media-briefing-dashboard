// Pages hosts the viewer. Each ten-minute publication replaces the two reviewed documents together.
import {collectorOnly,missingLiveImpacts,refreshSnapshot} from './browser-recovery.js?v=20261221';
const current='https://raw.githubusercontent.com/andreworrison-cloud/wpc-idss-media-briefing-dashboard/idss-public-current/';
const valid=(name,v)=>name==='board'?v?.schema===1&&v.sources&&v.health&&v.impacts&&v.weather?.radar&&
  v.weather.mpd&&v.weather.winter&&v.weather.observations&&Number.isFinite(Date.parse(v.revision)):v&&Object.hasOwn(v,'edition');
const minute=60000;
const releases=new WeakMap();

async function request(fetcher,url){
  const response=await fetcher(url,{cache:'no-store',credentials:'omit',signal:AbortSignal.timeout(15000)});
  if(!response.ok) throw Error('Briefing request failed');
  return response;
}

async function currentDocument(name,fetcher,cache,bucket){
  // Concurrent board and handoff requests share one small version check.
  if(!cache.pending){
    cache.pending=request(fetcher,current+'release.json?t='+bucket)
      .then(response=>response.json()).finally(()=>{cache.pending=null;});
  }
  const hash=(await cache.pending)[name];
  if(!/^[a-f0-9]{64}$/.test(hash)) throw Error('Invalid publication hash');
  if(cache[name]?.hash===hash) return cache[name].value;
  const response=await request(fetcher,current+name+'.json?v='+hash);
  const bytes=await response.arrayBuffer();
  const digest=new Uint8Array(await crypto.subtle.digest('SHA-256',bytes));
  const actual=Array.from(digest,n=>n.toString(16).padStart(2,'0')).join('');
  if(actual!==hash) throw Error('Public data changed during refresh');
  const value=JSON.parse(new TextDecoder().decode(bytes));
  if(!valid(name,value)) throw Error('Incomplete publication');
  const previous=cache[name]?.value;
  if(name==='board' && previous && (Date.parse(value.revision)<Date.parse(previous.revision) ||
      Date.parse(value.published_at)<Date.parse(previous.published_at))) return previous;
  cache[name]={hash,value};
  return value;
}

export async function readRelease(name,fetcher=fetch,now=Date.now()){
  if(!['board','handoff'].includes(name))throw Error('Unknown briefing product');
  const cache=releases.get(fetcher)||{};
  releases.set(fetcher,cache);
  const bucket=Math.floor(now/(2*minute));
  try{
    return await currentDocument(name,fetcher,cache,bucket);
  }catch{
    if(cache[name]) return cache[name].value;
  }
  // The deployment contains a reviewed backup for first visits during a service interruption.
  try{
    const local=await (await request(fetcher,'./data/'+name+'.json?t='+bucket)).json();
    if(valid(name,local)) return local;
  }catch{}
  if(name==='board')return collectorOnly(fetcher,now);
  throw Error('Briefing data unavailable');
}

const sessions=new WeakMap();
export async function recoverRelease(snapshot, options={}) {
  const now=options.now??Date.now(), fetcher=options.fetcher||fetch, saved=snapshot?.recovery?.publicationRevision||snapshot?.revision;
  const age=now-Date.parse(saved);
  if(!Number.isFinite(age)||age< -2*minute)return snapshot;
  const onlyMissing=!snapshot.recovery?.publicationUnavailable&&age<12*minute;
  if(onlyMissing&&!Object.values(missingLiveImpacts(snapshot,now)).some(Boolean))return snapshot;
  const last=sessions.get(fetcher);
  const edition=snapshot.published_at||saved;
  if(last?.edition===edition&&last.onlyMissing===onlyMissing&&now-last.started>=0&&now-last.started<5*minute) {
    if(last.board!==snapshot)options.onUpdate?.(last.board);
    return last.task;
  }
  const start=last?.edition===edition?last.board:snapshot;
  const session={edition,started:now,board:start,onlyMissing};
  sessions.set(fetcher,session);
  session.task=refreshSnapshot(start,{...options,fetcher,now,onlyMissing,onUpdate:board=>{session.board=board;options.onUpdate?.(board);}})
    .catch(()=>session.board);
  return session.task;
}

