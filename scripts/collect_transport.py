#!/usr/bin/env python3
"""Collect public transportation sources into a bounded, source-shaped release.
No accounts, cookies, private API keys, raw pages or arbitrary user URLs.
The dashboard's existing evidence parsers still apply product/record freshness.
"""
import argparse, concurrent.futures, csv, datetime as dt, hashlib, html, io, json, math, pathlib, re, urllib.parse, urllib.request
from html.parser import HTMLParser
from xml.etree import ElementTree as ET

UTC=dt.timezone.utc
MAX=8*1024*1024
UPSTREAM={
 'ma-wzdx':'https://feed.massdot-swzm.com/massdot_wzdx_v4.1_work_zone_feed.geojson',
 'ri-travel-advisories':'https://www.dot.ri.gov/travel/traveladvisories.php',
 'mt-events':'https://mt.cdn.iteris-atis.com/geojson/icons/metadata/icons.events.geojson',
 'mt-conditions':'https://mt.cdn.iteris-atis.com/kml/mdt_conditions.kml',
 'me-turnpike':'https://www.maineturnpike.com/traveler-services/alert',
 'mi-bridge':'https://www.mackinacbridge.org/fares-traffic/conditions/',
 'oh-turnpike':'https://www.ohioturnpike.org/travel-alert',
 **{'wy-'+str(n):'https://www.wyoroad.info/pls/Browse/WRR.STATIC5?SelectedDistrict='+str(n) for n in range(1,6)}}
STATES='OH MI CT MA ME NH VT RI'.split()
VARS='tmpf,sknt,gust,tfs0,tfs0_text,tfs1,tfs1_text,tfs2,tfs2_text,tfs3,tfs3_text'
KEYS=tuple(UPSTREAM)+tuple('rwis-'+s.lower() for s in STATES)
def iso(t=None): return (t or dt.datetime.now(UTC)).isoformat().replace('+00:00','Z')
def parse_time(s):
 t=dt.datetime.fromisoformat(s.replace('Z','+00:00'))
 if t.tzinfo is None: raise ValueError('Timezone required')
 return t
def clip(s,n=500):
 s=re.sub(r'https?://\S+|[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}|(?:\+1[ -]?)?\(?\d{3}\)?[ .-]\d{3}[ .-]\d{4}', '[redacted]', str(s or ''))
 return re.sub(r'\s+',' ',s).strip()[:n]
class Text(HTMLParser):
 blocks={'h1','h2','h3','h4','h5','p','li','br','div','section','article','tr','td','th'}
 skip={'script','style','nav','header','footer','noscript','template','svg'}
 def __init__(self):super().__init__(convert_charrefs=True);self.parts=[];self.ignored=[];self.cells=[];self.row=None;self.cell=None
 def handle_starttag(self,tag,attrs):
  if self.ignored:
   if tag in self.skip:self.ignored.append(tag)
   return
  if tag in self.skip:self.ignored.append(tag);return
  if tag in self.blocks:self.parts.append(' ')
  if tag=='tr':self.row=[]
  if tag in ('td','th') and self.row is not None:self.cell=[]
 def handle_endtag(self,tag):
  if self.ignored:
   if tag==self.ignored[-1]:self.ignored.pop()
   return
  if tag in self.blocks:self.parts.append(' ')
  if tag in ('td','th') and self.cell is not None:
   self.row.append(clip(''.join(self.cell),500));self.cell=None
  if tag=='tr' and self.row is not None:
   if self.row:self.cells.append(self.row)
   self.row=None
 def handle_data(self,s):
  if not self.ignored:
   self.parts.append(s)
   if self.cell is not None:self.cell.append(s)
def doc(raw):
 p=Text();p.feed(raw);p.close();return p
def plain(raw,n=500):return clip(''.join(doc(raw).parts),n)
def geom(g):
 if not isinstance(g,dict): return None
 typ=g.get('type'); coords=g.get('coordinates')
 def pt(v):
  if not isinstance(v,list) or len(v)<2:return None
  if any(isinstance(x,bool) or not isinstance(x,(int,float)) or not math.isfinite(x) for x in v[:2]):return None
  x,y=v[:2]
  return [round(x,6),round(y,6)] if -180<=x<=180 and -90<=y<=90 else None
 def seq(v):return [p for a in v if (p:=pt(a))] if isinstance(v,list) else []
 if typ=='Point': result=pt(coords)
 elif typ in ('MultiPoint','LineString'):result=seq(coords)
 elif typ=='MultiLineString':result=[p for a in coords if len(p:=seq(a))>1] if isinstance(coords,list) else []
 else:return None
 return {'type':typ,'coordinates':result} if result else None
def primitive(d,k):
 v=d.get(k)
 return v if isinstance(v,(int,float,bool)) or v is None else clip(v,200)
def sanitize(key,raw):
 if len(raw.encode())>MAX:raise ValueError('Oversized response')
 if key.startswith('rwis-'):
  if raw.strip()=='Sorry, no results found for query!':return 'text',raw.strip()
  rows=list(csv.reader(io.StringIO(raw)))
  header=('station,obtime,longitude,latitude,'+VARS).split(',')
  if not rows or rows[0]!=header or len(rows)>100001:raise ValueError('Invalid RWIS schema')
  # Keep exact columns; omit malformed or unsafe text rather than republish arbitrary fields.
  accepted=[row for row in rows[1:] if len(row)==15 and re.fullmatch(r'[A-Za-z0-9_.-]{1,40}',row[0]) and re.fullmatch(r'\d{4}-\d\d-\d\d \d\d:\d\d(?::\d\d)?',row[1]) and all(re.fullmatch(r'[A-Za-z0-9 .+/_-]{0,100}',v) for v in row[2:])]
  return 'text','\n'.join(','.join(x) for x in [header]+accepted)+'\n'
 if key.startswith('wy-'):
  rows=doc(raw).cells
  if not rows:raise ValueError('No route tables')
  # Reconstruct only route inventory rows and segment rows; no source markup.
  keep=[r for r in rows if (len(r)==1 and re.match(r'^(Interstate\s+\d+|US\s+\d+|WY\s+\d+)',r[0],re.I)) or (len(r)>=4 and (r[0] in ('Town','Route') or re.match(r'^(Between|(?:EAST|WEST|NORTH|SOUTH)BOUND between)',r[1],re.I)))]
  if not keep:raise ValueError('No recognized route inventory')
  return 'text','<table>'+''.join('<tr>'+''.join('<td>'+html.escape(v)+'</td>' for v in row)+'</tr>' for row in keep)+'</table>'
 if key in ('ma-wzdx','mt-events'):
  d=json.loads(raw)
  if d.get('type')!='FeatureCollection' or not isinstance(d.get('features'),list):raise ValueError('Invalid feature schema')
  features=[]
  for f in d['features']:
   p=f.get('properties') or {}; g=geom(f.get('geometry'))
   if key=='mt-events':
    if not p.get('event_id'):continue
    prop={k:primitive(p,k) for k in ('event_id','category','route','last_update')}
    prop.update({k:plain(str(p.get(k) or ''),800) for k in ('headline','report','enhanced_report','location_description')})
   else:
    c=p.get('core_details') or {}
    prop={k:primitive(p,k) for k in ('start_date','end_date','vehicle_impact','is_start_date_verified','is_end_date_verified')}
    prop['core_details']={k:primitive(c,k) for k in ('event_type','direction')}
    prop['core_details']['road_names']=[clip(x,100) for x in c.get('road_names',[]) if isinstance(x,str)][:12]
    # Public road information, not free-form source contact/description text.
   features.append({'type':'Feature','id':clip(f.get('id'),128), 'geometry':g,'properties':prop})
  out={'type':'FeatureCollection','features':features}
  if key=='ma-wzdx':
   info=d.get('road_event_feed_info') or d.get('feed_info') or {}
   out['feed_info']={'update_date':primitive(info,'update_date')}
  return 'json',out
 if key=='mt-conditions':
  # Only condition attributes, geometry and observation time; reconstruct KML,
  # never preserve style assets, hyperlinks or arbitrary description markup.
  root=ET.fromstring(raw); out=ET.Element('kml'); container=ET.SubElement(out,'Document')
  places=root.findall('.//{*}Placemark')
  if not places:raise ValueError('No road placemarks')
  for p in places:
   name=p.findtext('{*}name') or ''; ident=p.get('id','')
   if not re.fullmatch(r'road_conditions_\d+',ident):continue
   q=ET.SubElement(container,'Placemark',id=ident)
   ET.SubElement(q,'name').text=clip(name,100)
   style=p.findtext('{*}styleUrl') or ''
   ET.SubElement(q,'styleUrl').text=clip(style,150)
   desc=html.unescape(p.findtext('{*}description') or '')
   cond=re.search(r'<Data\s+name="condition"\s*>\s*<value>\s*([a-z_,]+)\s*</value>',desc,re.I)
   loc=re.search(r'<Data\s+name="location"\s*>\s*<value>\s*([^<>]{1,240})\s*</value>',desc,re.I)
   if cond and loc:ET.SubElement(q,'description').text='<Data name="condition"><value>'+cond[1]+'</value></Data><Data name="location"><value>'+clip(loc[1],240)+'</value></Data>'
   fields={'condition','road_condition','roadcondition','pavement_condition','last_update','lastupdated','update_time'}
   ext=ET.SubElement(q,'ExtendedData')
   for v in p.findall('.//{*}Data')+p.findall('.//{*}SimpleData'):
    key2=(v.get('name') or '').lower()
    if key2 in fields:ET.SubElement(ET.SubElement(ext,'Data',name=key2),'value').text=clip(v.findtext('{*}value') or v.text,200)
   when=p.findtext('.//{*}when')
   if when:ET.SubElement(ET.SubElement(q,'TimeStamp'),'when').text=clip(when,100)
   for line in p.findall('.//{*}LineString'):
    coords=line.findtext('{*}coordinates') or ''
    if len(coords)<500000 and re.fullmatch(r'[0-9eE+.,\-\s]*',coords):
     pairs=[]
     for tup in coords.split():
      try:
       x,y=map(float,tup.split(',')[:2])
       if math.isfinite(x) and math.isfinite(y) and -180<=x<=180 and -90<=y<=90:pairs.append(f'{x:.5f},{y:.5f}')
      except ValueError:continue
     if len(pairs)>1:ET.SubElement(ET.SubElement(q,'LineString'),'coordinates').text=' '.join(pairs)
  return 'text',ET.tostring(out,encoding='unicode')
 # Corridor and RI context only: publish a narrow, escaped evidence excerpt.
 s=plain(raw,200000)
 if key=='mi-bridge':
  m=re.search(r'Current Bridge Conditions.{0,3600}?Status\s*:.{1,700}',s,re.I); t=m[0] if m else ''
 elif key=='me-turnpike':
  m=re.search(r'Active Travel Alerts(.{0,14000})',s,re.I);t=re.split(r'Traveler Services|Past Travel Alerts',m[1],maxsplit=1,flags=re.I)[0] if m else ''
  if not t:raise ValueError('Alert heading or evidence missing')
  return 'text','<h2>Active Travel Alerts</h2><p>'+html.escape(t)+'</p>'
 elif key=='oh-turnpike':
  m=re.search(r'Weather Event Travel Restriction.{0,500}',s,re.I) or re.search(r'no (?:current|active) (?:travel )?(?:alerts|restrictions)',s,re.I);t=m[0] if m else ''
 else:
  m=re.search(r'Travel Advisories\s+[A-Za-z]+\s+\d{1,2}\s*[-–]\s*\d{1,2},\s*\d{4}',s,re.I);t=m[0] if m else ''
 if not t:raise ValueError('Recognized evidence unavailable')
 return 'text','<p>'+html.escape(t)+'</p>'

class FixedRedirect(urllib.request.HTTPRedirectHandler):
 def redirect_request(self,req,fp,code,msg,headers,newurl):
  a,b=urllib.parse.urlsplit(req.full_url),urllib.parse.urlsplit(newurl)
  if (a.scheme,a.netloc)!=(b.scheme,b.netloc) or b.username or b.password:raise ValueError('Off-origin redirect')
  return super().redirect_request(req,fp,code,msg,headers,newurl)
def url_for(k,now):
 if k in UPSTREAM:return UPSTREAM[k]
 s=k[5:].upper(); q={'network':s+'_RWIS','stations':'_ALL','tz':'UTC','what':'txt','src':'atmos','sts':(now-dt.timedelta(minutes=90)).strftime('%Y-%m-%dT%H:%M'),'ets':now.strftime('%Y-%m-%dT%H:%M'),'gis':'true','vars':VARS}
 return 'https://mesonet.agron.iastate.edu/cgi-bin/request/rwis.py?'+urllib.parse.urlencode(q)
def build(out,indir=None,checked=None):
 now=dt.datetime.now(UTC); checked=parse_time(checked) if checked else now
 if checked>now+dt.timedelta(minutes=2):raise ValueError('Future check')
 def one(k):
  try:
   if indir:raw=(indir/k).read_text()
   else:
    with urllib.request.build_opener(FixedRedirect()).open(urllib.request.Request(url_for(k,now),headers={'User-Agent':'WPC-IDSS-public-feed-review/1.0','Accept':'*/*'}),timeout=18) as r: raw=r.read(MAX+1).decode('utf-8','replace')
   typ,payload=sanitize(k,raw)
   return k,{'status':'ok','checkedAt':iso(checked if indir else dt.datetime.now(UTC)),'type':typ,'payload':payload}
  except Exception as e:return k,{'status':'unavailable','checkedAt':iso(checked if indir else dt.datetime.now(UTC)),'reason':type(e).__name__}
 with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool: feeds=dict(pool.map(one,KEYS))
 envelope={'schema':'wpc-idss-transport-v1','generatedAt':iso(checked if indir else dt.datetime.now(UTC)),'feeds':feeds}
 if not indir:
  from heat_sidecar import collect
  envelope['heat']=collect()
  envelope['generatedAt']=iso(dt.datetime.now(UTC))
  print('HeatRisk products: '+str({k:len(v.get('rasters',{})) for k,v in envelope['heat'].items() if isinstance(v,dict)}),flush=True)
 data=json.dumps(envelope,ensure_ascii=False,separators=(',',':'),allow_nan=False).encode()
 if len(data)>16*1024*1024:raise ValueError('Transport sidecar too large')
 out.mkdir(parents=True,exist_ok=True)
 (out/'transport.json').write_bytes(data)
 manifest={'schema':'wpc-idss-transport-release-v1','generatedAt':envelope['generatedAt'],'sha256':hashlib.sha256(data).hexdigest(),'bytes':len(data)}
 (out/'transport-release.json').write_text(json.dumps(manifest,separators=(',',':'))+'\n')
 print(json.dumps({'accepted':sum(x['status']=='ok' for x in feeds.values()),'total':len(feeds),'unavailable':[k for k,v in feeds.items() if v['status']!='ok'],'bytes':len(data)}))
 return envelope
if __name__=='__main__':
 p=argparse.ArgumentParser();p.add_argument('--output-dir',type=pathlib.Path,required=True);p.add_argument('--input-dir',type=pathlib.Path);p.add_argument('--checked-at');a=p.parse_args()
 if a.input_dir and not a.checked_at:p.error('--checked-at required for replay')
 build(a.output_dir,a.input_dir,a.checked_at)
