// Official WPC HeatRisk GeoTIFFs. No inference from missing pixels or forecast coverage.
export const HEAT_LABELS=['Little/none','Minor','Moderate','Major','Extreme'];
export const HEAT_COLORS=['#e8f9e7','#f4f257','#f69632','#e22f33','#7a0e7f'];
export const HEAT_LINK='https://www.wpc.ncep.noaa.gov/heatrisk/';
export const PROB_LINK='https://www.wpc.ncep.noaa.gov/heatrisk/probs/';
const R=6378137, DEG=Math.PI/180, H=3600000, DAY=24*H;
import {fetchPublishedHeat} from './transport-release.js';
const api='https://raw.githubusercontent.com/andreworrison-cloud/wpc-idss-media-briefing-dashboard/idss-public-current/';
const cache=new Map();let decoder;
export function clearHeatCache(){cache.clear()}
function memo(key,fn,ttl=120000){const old=cache.get(key);if(old&&Date.now()-old.at<ttl)return old.promise;const promise=Promise.resolve().then(fn);cache.set(key,{at:Date.now(),promise});promise.catch(()=>{if(cache.get(key)?.promise===promise)cache.delete(key)});while(cache.size>15)cache.delete(cache.keys().next().value);return promise}
function parseDate(y,m,d,h=0){const n=Date.UTC(y,m-1,d,h);const v=new Date(n);if(v.getUTCFullYear()!==y||v.getUTCMonth()!==m-1||v.getUTCDate()!==d||v.getUTCHours()!==h)throw Error('Invalid source date');return n}
function fresh(t,now){if(!Number.isFinite(t)||t>now+120000||now-t>36*H)throw Error('HeatRisk issuance absent, future or stale')}
export function parseDetManifest(text,now=Date.now()){
 const m=text.match(/var file_times\s*=\s*(\{[^}]+\})\s*;/), u=text.match(/var last_updated\s*=\s*'(\d{4}-\d{2}-\d{2} \d{2}:\d{2}) UTC'/);
 if(!m||!u)throw Error('Unverified HeatRisk calendar');const issued=Date.parse(u[1].replace(' ','T')+':00Z');fresh(issued,now);
 const rows=JSON.parse(m[1]);let first;return Object.keys(rows).map(Number).sort((a,b)=>a-b).map((day,i)=>{if(day!==i+1||day>7)throw Error('Unexpected HeatRisk day');const x=String(rows[day]).match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);if(!x)throw Error('Invalid HeatRisk date');const date=parseDate(+x[3],+x[1],+x[2]);first??=date;if(date!==first+i*DAY||Math.abs(first-issued)>2*DAY)throw Error('Inconsistent source calendar');return {day,date,issued,key:'det-'+day,product:'det'}})
}
export function parseProbabilityManifest(list,now=Date.now()){
 if(!Array.isArray(list)||list.length>50)throw Error('Invalid probabilistic HeatRisk manifest');
 const seen=new Set(),rows=[];let issue;
 for(const file of list){const m=String(file).match(/^data\/latest\/HeatRisk\.(\d{4})(\d{2})(\d{2})\.t(\d{2})z\.probability\.(\d{2})(\d{2})\.Level([1-4])\.tif$/);if(!m)continue;
 const init=parseDate(+m[1],+m[2],+m[3],+m[4]);fresh(init,now);issue??=init;if(init!==issue)throw Error('Mixed probability cycles');const base=parseDate(+m[1],+m[2],+m[3]);let year=+m[1];if(+m[5]<+m[2]&&+m[2]===12&&+m[5]===1)year++;const date=parseDate(year,+m[5],+m[6]);const day=(date-base)/DAY+1;if(day<1||day>9)throw Error('Invalid probability valid day');const product='prob'+m[7],key='prob-'+m[1]+m[2]+m[3]+'.t'+m[4]+'z.'+m[5]+m[6]+'.Level'+m[7];if(seen.has(key))throw Error('Duplicate probability entry');seen.add(key);rows.push({day,date,issued:init,key,product})
 }if(!rows.length)throw Error('No verified probability entries');return rows
}
async function read(key,format){const r=await fetchPublishedHeat(api,key);if(!r.ok)throw Error('WPC HeatRisk source HTTP '+r.status);return r[format]()}
function manifest(product){return memo(product==='det'?'det-catalog':'prob-catalog',async()=>product==='det'?parseDetManifest(await read('filetimes','text')):parseProbabilityManifest(await read('prob-files','json')))}
function getDecoder(){if(globalThis.GeoTIFF)return Promise.resolve(globalThis.GeoTIFF);return decoder??=new Promise((resolve,reject)=>{const s=document.createElement('script');s.src=new URL('./geotiff.js',import.meta.url);s.onload=()=>globalThis.GeoTIFF?resolve(globalThis.GeoTIFF):reject(Error('GeoTIFF decoder unavailable'));s.onerror=()=>reject(Error('GeoTIFF decoder unavailable'));document.head.append(s)})}
export function xy(lon,lat){return [R*lon*DEG,R*Math.log(Math.tan(Math.PI/4+Math.max(-85,Math.min(85,lat))*DEG/2))]}
export function ll(x,y){return [Math.atan(Math.sinh(y/R))/DEG,x/R/DEG]}
export async function decode(buffer,library,entry){
 const image=await(await library.fromArrayBuffer(buffer)).getImage(),bounds=image.getBoundingBox(),w=image.getWidth(),h=image.getHeight();
 if(image.getGeoKeys().ProjectedCSTypeGeoKey!==3857||bounds.length!==4||!bounds.every(Number.isFinite)||w*h>12000000||w<1||h<1)throw Error('Unverified HeatRisk projection or size');
 const width=Math.min(w,1433),height=Math.round(h*width/w),data=await image.readRasters({samples:[0],interleave:true,width,height,resampleMethod:'nearest'}),prob=entry.product!=='det',nodata=Number(image.getGDALNoData()),palette=image.fileDirectory.ColorMap;
 if(data.length!==width*height||(!prob&&nodata!==5&&nodata!==255)||(prob&&(nodata!==255||palette?.length!==768)))throw Error('Unverified HeatRisk raster schema');
 let valid=0;for(const n of data){if(n===nodata||n===255)continue;if(!Number.isInteger(n)||n<0||n>(prob?100:4))throw Error('Unexpected HeatRisk value');valid++}if(!valid)throw Error('No verified HeatRisk pixels');
 return {entry,width,height,data,bounds,nodata,palette,prob,valid}
}
export async function loadHeat(product,day){const rows=await manifest(product),entry=rows.find(r=>r.day===day&&r.product===product);if(!entry)throw Error('No verified issuance for this period');
 return memo(entry.key+'-'+entry.issued,async()=>{const [buf,lib]=await Promise.all([read(entry.key,'arrayBuffer'),getDecoder()]);const raster=await decode(buf,lib,entry);if(product==='det'){const after=parseDetManifest(await read('filetimes','text'));if(!after.some(r=>r.day===day&&r.date===entry.date&&r.issued===entry.issued))throw Error('HeatRisk issuance changed during read; retry')}return {...raster,checked_at:new Date().toISOString()}},120000)}
export function isValid(r,n){return Number.isInteger(n)&&n!==r.nodata&&n!==255&&n>=0&&n<=(r.prob?100:4)}
export function pixel(r,lat,lon){const [x,y]=xy(lon,lat),[xmin,ymin,xmax,ymax]=r.bounds;const i=Math.floor((x-xmin)/(xmax-xmin)*r.width),j=Math.floor((ymax-y)/(ymax-ymin)*r.height);if(i<0||j<0||i>=r.width||j>=r.height)return null;const n=r.data[j*r.width+i];return isValid(r,n)?n:null}
export function color(r,n){if(!r.prob)return HEAT_COLORS[n];const p=r.palette;return '#'+[p[n],p[n+256],p[n+512]].map(v=>Math.round(v/257).toString(16).padStart(2,'0')).join('')}
export function canvasFor(r){const c=document.createElement('canvas');c.width=r.width;c.height=r.height;const ctx=c.getContext('2d'),img=ctx.createImageData(c.width,c.height);for(let i=0;i<r.data.length;i++){const n=r.data[i];if(!isValid(r,n))continue;const col=parseInt(color(r,n).slice(1),16);img.data.set([col>>16,(col>>8)&255,col&255,r.prob&&n===0?0:224],4*i)}ctx.putImageData(img,0,0);return c}
export function summary(r,states,regions){const mask=document.createElement('canvas');mask.width=r.width;mask.height=r.height;const ctx=mask.getContext('2d',{willReadFrequently:true}),[xmin,ymin,xmax,ymax]=r.bounds,point=([lon,lat])=>{const [x,y]=xy(lon,lat);return [(x-xmin)/(xmax-xmin)*r.width,(ymax-y)/(ymax-ymin)*r.height]},records=regions.map(x=>({id:x.id,max:null,count:0}));for(const s of states){if(['AK','HI','PR','VI','GU','MP','AS'].includes(s.code))continue;const i=regions.findIndex(r=>r.states.includes(s.code));if(i<0)continue;const g=s.geometry;ctx.beginPath();for(const poly of g.type==='Polygon'?[g.coordinates]:g.coordinates)for(const ring of poly){ring.forEach((p,k)=>{const q=point(p);k?ctx.lineTo(...q):ctx.moveTo(...q)});ctx.closePath()}ctx.fillStyle='rgb('+((i+1)*20)+',0,0)';ctx.fill('evenodd')}const bytes=ctx.getImageData(0,0,r.width,r.height).data;for(let i=0;i<r.data.length;i++){const n=r.data[i],red=bytes[i*4];if(!isValid(r,n)||bytes[i*4+3]!==255||red%20!==0||red<20||red>regions.length*20)continue;const x=records[red/20-1];x.count++;x.max=Math.max(x.max??0,n)}return records}
