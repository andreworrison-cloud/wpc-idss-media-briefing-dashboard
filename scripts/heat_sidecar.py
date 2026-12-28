"""Public WPC HeatRisk files, coherently staged alongside verified transport evidence."""
import base64, concurrent.futures, datetime as dt, json, re
from urllib.request import Request, build_opener, HTTPRedirectHandler

ORIGIN='https://origin-east-www-wpc.woc.noaa.gov/heatrisk/'
CAP=8*1024*1024
PROB=re.compile(r'data/latest/HeatRisk\.(\d{8}\.t(?:[01]\d|2[0-3])z)\.probability\.(\d{4}\.Level[1-4])\.tif$')
class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self,*args): raise ValueError('Unexpected HeatRisk redirect')
def read(path):
    req=Request(ORIGIN+path,headers={'Accept':'*/*','User-Agent':'WPC-IDSS-public-briefing/1.0'})
    with build_opener(NoRedirect()).open(req,timeout=15) as r:
        b=r.read(CAP+1)
    if len(b)>CAP: raise ValueError('HeatRisk file too large')
    return b
def collect(reader=read):
    checked=lambda:dt.datetime.now(dt.timezone.utc).isoformat(timespec='seconds').replace('+00:00','Z')
    def group(product):
        mpath='data/FileTimes.js' if product=='det' else 'probs/data/latest/files.json'
        try:
            manifest=reader(mpath)
            if len(manifest)>10000: raise ValueError('Invalid catalog')
            if product=='det':
                if not re.search(rb'var file_times\s*=\s*\{[^}]+\}',manifest) or not re.search(rb'var last_updated\s*=',manifest):raise ValueError('Invalid calendar')
                files={'det-'+str(i):f'data/HeatRisk_{i}_Mercator.tif' for i in range(1,8)}
            else:
                names=json.loads(manifest)
                if not isinstance(names,list) or not 1<=len(names)<=50 or any(not isinstance(x,str) or not PROB.fullmatch(x) for x in names):raise ValueError('Invalid probabilistic catalog')
                files={'prob-'+PROB.fullmatch(x)[1]+'.'+PROB.fullmatch(x)[2]:'probs/'+x for x in names}
                if len(files)!=len(names): raise ValueError('Duplicate probabilities')
            def one(item):
                key,path=item
                try:
                    b=reader(path)
                    if not 8<=len(b)<=CAP or b[:4] not in (b'II*\0',b'MM\0*'):raise ValueError('Invalid TIFF')
                    return key,base64.b64encode(b).decode('ascii')
                except Exception:return key,None
            with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
                rasters={k:v for k,v in pool.map(one,files.items()) if v is not None}
            if reader(mpath)!=manifest:raise ValueError('HeatRisk issuance changed during collection')
            return {'checkedAt':checked(),'manifest':manifest.decode(),'rasters':rasters}
        except Exception as e:
            return {'checkedAt':checked(),'status':'unavailable','reason':type(e).__name__}
    with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
        data=dict(zip(('det','prob'),pool.map(group,('det','prob'))))
    # Do not let a large ancillary raster collection break critical weather publication.
    if len(json.dumps(data))>10*1024*1024:
        return {'schema':'wpc-idss-heat-v1','status':'unavailable','reason':'Size limit'}
    return {'schema':'wpc-idss-heat-v1',**data}
