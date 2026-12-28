"""Release-bound integration checks for the unified Operations / Media / Regional IDSS viewer.
Run on the approved GitHub runner only. No writes to the public data branch.
"""
import base64
import hashlib
import json
import os
import shutil
import socket
import subprocess
import tempfile
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from urllib.request import Request, urlopen
from urllib.error import HTTPError

from scripts.verify_pages import CURRENT, read

KEYS = {'board', 'handoff', 'transport', 'transport-release'}
MODES = ['alerts','radar','mpd','ero','winter','heat','extended','reports','pns','river','power','air','roads']
COLS = ['ero','winter','heat','flood','severe','wind','power','aviation','river','road','ground','pns']
ELEMENT = 'element-6066-11e4-a52e-4f735466cecf'


def expected_manifest(release_sha):
    """Bind to the exact intended release, not whatever edition the browser happens to encounter."""
    for _ in range(8):
        raw = read(CURRENT + 'release.json?browser=' + str(time.time_ns()))
        if hashlib.sha256(raw).hexdigest() == release_sha:
            hashes = json.loads(raw)
            if set(hashes) != KEYS:
                raise ValueError('Browser check requires the complete four-document release')
            return hashes
        time.sleep(5)
    raise ValueError('The intended manifest is no longer available')


def ero_expectations(board, now=None):
    """Match the viewer's time qualification, including retained ERO inputs."""
    now = now or datetime.now(timezone.utc)
    def epoch(v):
        try: return datetime.fromisoformat(v.replace('Z','+00:00')).timestamp()
        except (AttributeError,ValueError,TypeError): return float('-inf')
    t=now.timestamp()
    source=board['sources']['ero']
    health=board.get('health',{}).get('ero',{})
    first=source['days'][0] if source['days'] else {}
    retrieved=epoch(health.get('retrieved_at') or source.get('retrieved_at') or first.get('retrieved_at'))
    qualified=(health.get('status') in ('ok','partial') and
               not board.get('attempts',{}).get('ero',{}).get('retained') and t-retrieved<=90*60)
    result = {}
    for day in source['days']:
        direct=day.get('verification')=='direct-wpc-review' and 0<=t-epoch(day.get('verified_at'))<=22*60
        current=(day.get('status')=='current' and epoch(day.get('fresh_until'))>t and epoch(day.get('valid_end'))>t and (qualified or direct))
        result[str(day['day'])] = ('none' if day.get('no_risk_area') else 'current') if current else 'unavailable'
    if set(result) != set('12345'):
        raise ValueError('ERO daily inventory incomplete')
    return result


def check(url, revision, release_sha):
    hashes = expected_manifest(release_sha)
    raw = read(CURRENT+'board.json?v='+hashes['board'])
    if hashlib.sha256(raw).hexdigest() != hashes['board']:
        raise ValueError('Browser check board identity mismatch')
    board = json.loads(raw)
    if board['revision'] != revision:
        raise ValueError('Browser check board revision mismatch')
    ero_expectations(board)
    with socket.socket() as sock:
        sock.bind(('127.0.0.1',0))
        port = sock.getsockname()[1]
    binary = shutil.which('chromedriver')
    if not binary:
        raise RuntimeError('ChromeDriver is required for the interactive release check')
    driver = subprocess.Popen([binary,f'--port={port}'],stdout=subprocess.DEVNULL)
    endpoint = f'http://127.0.0.1:{port}'
    def api(path,data=None,method=None):
        body = None if data is None else json.dumps(data).encode()
        with urlopen(Request(endpoint+path,data=body,method=method,headers={'Content-Type':'application/json'}),timeout=50) as response:
            return json.load(response)['value']
    prefix = None
    downloads = Path(tempfile.mkdtemp(prefix='idss-browser-exports-'))
    try:
        for _ in range(40):
            if driver.poll() is not None:
                raise RuntimeError('ChromeDriver did not start')
            try:
                if api('/status')['ready']:
                    break
            except OSError:
                time.sleep(.25)
        options = {'args':['--headless=new','--no-sandbox','--disable-dev-shm-usage','--window-size=1440,1050'], 'prefs': {'download.default_directory':str(downloads),'download.prompt_for_download':False,'download.directory_upgrade':True}}
        if os.environ.get('CHROME_BIN'):
            options['binary'] = os.environ['CHROME_BIN']
        session = api('/session',{'capabilities':{'alwaysMatch':{'browserName':'chrome','pageLoadStrategy':'eager','goog:chromeOptions':options}}})['sessionId']
        prefix = '/session/'+session
        def js(code):
            return api(prefix+'/execute/sync',{'script':code,'args':[]})
        def wait(expr,label,seconds=30):
            until = time.monotonic()+seconds
            while time.monotonic()<until:
                if js('return !!('+expr+')'):
                    return
                time.sleep(.35)
            raise RuntimeError(label+' failed')
        def elem(css):
            return api(prefix+'/element',{'using':'css selector','value':css})
        def click(css):
            # Public-source completions re-render the DOM; locate again on
            # a transient stale/intercepted element rather than fail the edition.
            for attempt in range(7):
                try:
                    api(prefix+'/element/'+elem(css)[ELEMENT]+'/click',{})
                    return
                except HTTPError as exc:
                    issue=exc.read().decode(errors='replace')
                    if attempt==6 or not any(x in issue for x in ('stale element reference','no such element','element click intercepted','element not interactable')):
                        raise RuntimeError('Browser click '+css+': '+issue[:400]) from exc
                    time.sleep(.4)
        def choose(id_,value):
            # Browser selection change event; never mutate map or dashboard state directly.
            selector = '#'+id_+' option[value="'+str(value)+'"]'
            js('document.querySelector('+json.dumps('#'+id_)+').scrollIntoView({block:"center"})')
            click(selector)
            wait('document.querySelector('+json.dumps('#'+id_)+')?.value==='+json.dumps(str(value)),id_+' selection')
        def view(name):
            click('[data-concept="'+name+'"]')
            wait('document.body.classList.contains('+json.dumps(name)+') && document.querySelector(\'[data-concept="'+name+'"]\')?.getAttribute("aria-pressed")==="true" && document.querySelector("#atlas")?.clientWidth>0',name+' view')
        def mode(name):
            click('.map-mode[data-mode="'+name+'"]')
            wait('document.querySelector("#atlas")?.dataset.mode==='+json.dumps(name)+' && document.querySelector(\'.map-mode[data-mode="'+name+'"]\')?.getAttribute("aria-pressed")==="true"',name+' map')
        def snap(name):
            target=Path('browser-check')
            target.mkdir(exist_ok=True)
            (target/(name+'.png')).write_bytes(base64.b64decode(api(prefix+'/screenshot')))
        identity = (
            'document.querySelector("#live-status")?.dataset.releaseState==="verified" && '
            'document.querySelector("#live-status")?.dataset.boardSha==='+json.dumps(hashes['board'])+' && '
            'document.querySelector("#live-status")?.dataset.revision==='+json.dumps(revision)+' && '
            'document.querySelector("#live-status")?.dataset.published==='+json.dumps(board['published_at'])+' && '
            'document.documentElement.dataset.transportSha==='+json.dumps(hashes['transport'])+' && '
            'document.documentElement.dataset.transportHeaderSha==='+json.dumps(hashes['transport-release'])+' && '
            'document.documentElement.dataset.transportBoardSha==='+json.dumps(hashes['board'])+' && '
            'Date.now()-Date.parse(document.documentElement.dataset.transportGenerated)<=22*60000 && '
            'Date.parse(document.documentElement.dataset.transportGenerated)<=Date.now()+120000')
        api(prefix+'/url',{'url':url})
        wait(identity,'Exact weather and transportation release in the browser',90)
        wait('Number.isFinite(Number(document.querySelector("#live-status")?.dataset.collectorAgeMinutes)) && Math.abs(Number(document.querySelector("#live-status").dataset.collectorAgeMinutes)-Math.max(0,Math.floor((Date.now()-Date.parse('+json.dumps(revision)+'))/60000)))<=1','Visible upstream collector age')
        wait('[...document.querySelectorAll("#live-status .live-pills span")].some(e=>e.textContent.startsWith("Collector ")&&e.classList.contains(Number(document.querySelector("#live-status").dataset.collectorAgeMinutes)>=10?"degraded":"healthy"))','Collector lag is visibly distinguished')
        choose('global-scope','US')
        view('ops')
        for day,state in ero_expectations(board).items():
            mode('ero')
            choose('product-select',day)
            wait('document.querySelector("#atlas")?.dataset.day==='+json.dumps(day)+' && document.querySelector("#atlas")?.dataset.eroState==='+json.dumps(state)+' && document.querySelector("#atlas")?.dataset.mode==="ero"','ERO Day '+day)
            if state == 'unavailable':
                wait('/unavailable|not verified/i.test(document.querySelector("#map-sub")?.textContent+" "+document.querySelector("#map-note")?.textContent)','Unavailable forecast is not represented as no risk for Day '+day)
            if state == 'none':
                wait('/no risk/i.test(document.querySelector("#map-note")?.textContent+" "+document.querySelector("#map-status")?.textContent+" "+document.querySelector("#map-sub")?.textContent)','Explicit no-risk display for Day '+day)
            if day in ('4','5'):
                snap('ero-day-'+day)
        assert js('return [...document.querySelectorAll(".map-mode")].map(b=>b.dataset.mode)') == MODES
        mode('alerts')
        # The public viewer can obtain a newer independent NWS edition.
        # Compare its rendered inventory with that actual edition, not the
        # older ten-minute board. An unavailable direct feed retains the
        # existing collector-only regression check.
        alert_board=board
        alert_mode=js('return document.querySelector("#atlas")?.dataset.alertFeed')
        if alert_mode == 'direct':
            for attempt in range(4):
                edition=js('return document.querySelector("#atlas")?.dataset.alertEdition')
                direct=api(prefix+'/execute/async',{'script':"const done=arguments[arguments.length-1]; import('./live/review-live.js').then(m=>m.verifiedDirectAlertEdition()).then(done).catch(()=>done(null));",'args':[]})
                if direct and direct.get('schema')=='nws-direct-v1' and direct.get('source_time')==edition:
                    alert_board={**board,'sources':{**board['sources'],'alerts':direct},'health':{**board.get('health',{}),'alerts':{'status':'ok'}}}
                    break
                time.sleep(2)
            else:
                raise RuntimeError('Unable to reconcile direct NWS alert edition')
            assert js('return Number(document.querySelector("#atlas").dataset.alertComplete)>=0 && Number(document.querySelector("#atlas").dataset.alertPartial)>=0')
        if alert_board.get('health',{}).get('alerts',{}).get('status') in ('ok','current','partial'):
            # Match the browser's validity window and source IDs, not CAP
            # bulletin counts (FF.W uses reconciled VTEC events).
            browser_time = js('return Date.now()')/1000
            def epoch(value):
                try: return datetime.fromisoformat(value.replace('Z','+00:00')).timestamp()
                except (AttributeError,ValueError,TypeError): return float('-inf')
            def active(a):
                return epoch(a.get('effective')) <= browser_time < epoch(a.get('expires')) and (not a.get('ends') or epoch(a['ends']) > browser_time)
            records=[a for a in alert_board['sources']['alerts']['events'] if active(a)]
            fww=[a for a in records if a.get('unit')=='VTEC warning' and a.get('title')=='Flash Flood Warning']
            native=[a for a in fww if a.get('geometry') and all(epoch(z.get('effective'))<=browser_time<epoch(z.get('expires')) for z in a.get('segments',[]))]
            wait('Number(document.querySelector("#atlas")?.dataset.ffwCount)==='+str(len(fww)),'Active FF.W warning inventory')
            wait('Number(document.querySelector("#atlas")?.dataset.ffwMapped)>='+str(len(native)),'Reconciled FF.W source polygons plotted')
            if native:
                wait('document.querySelector("#map-legend").textContent.includes("Flash Flood Warning")','FF.W legend visible')
            for product in ('Tornado Warning','Severe Thunderstorm Warning','Snow Squall Warning','Flood Warning'):
                expected=sum(1 for a in records if a.get('title')==product and a.get('geometry') and a.get('unit')=='CAP message')
                if expected:
                    wait('JSON.parse(document.querySelector("#atlas").dataset.alertTypes).some(x=>x.title==='+json.dumps(product)+'&&x.mapped>='+str(expected)+')',product+' source polygons plotted')

        assert js('return !document.querySelector("#global-day") && !!document.querySelector("#refresh-all")')
        for name in MODES:
            mode(name)
            if name in ('winter','ero','reports','pns','roads'):
                wait('document.querySelector("#product-select")?.options.length>0',name+' periods')
                opts=js('return [...document.querySelector("#product-select").options].map(o=>o.value)')
                if len(opts)>1:
                    choose('product-select',{'reports':'all','pns':'ice','roads':'pavement'}.get(name,opts[-1]))
                    wait('document.querySelector("#atlas")?.dataset.mode==='+json.dumps(name),name+' filter preserves map mode')
        mode('ero')
        assert 'qpferd.html' in js('return document.querySelector("#product-links a").href')
        mode('power')
        choose('product-select','counties')
        wait('document.querySelector("#atlas")?.dataset.powerLevel==="county"','County reporting geography')
        wait('Number(document.querySelector("#atlas")?.dataset.powerFeatures)>0','County boundaries populated')
        choose('product-select','states')
        wait('document.querySelector("#atlas")?.dataset.powerLevel==="state"','State reporting geography')
        mode('heat')
        wait('["current","unavailable"].includes(document.querySelector("#atlas")?.dataset.heatStatus)','HeatRisk qualified forecast or explicit unavailable state')
        choose('product-select','prob3')
        wait('document.querySelector("#map-name").textContent.includes("Probabilistic")','Probability product switch')
        mode('ero')
        click('#map-expand')
        wait('document.querySelector("#map-expand")?.getAttribute("aria-pressed")==="true" && document.body.classList.contains("map-expanded")','Expand map')
        click('#map-reset')
        time.sleep(.4)
        base=js('return {...document.querySelector("#atlas").dataset}')
        origin=elem('#atlas')
        api(prefix+'/actions',{'actions':[{'type':'wheel','id':'wheel','actions':[{'type':'scroll','x':0,'y':0,'deltaX':0,'deltaY':-240,'duration':150,'origin':origin}]}]})
        wait('Number(document.querySelector("#atlas").dataset.zoom)>'+base['zoom'],'Native wheel zoom')
        zoomed=js('return {...document.querySelector("#atlas").dataset}')
        api(prefix+'/actions',{'actions':[{'type':'pointer','id':'mouse','parameters':{'pointerType':'mouse'},'actions':[{'type':'pointerMove','duration':100,'origin':origin,'x':0,'y':0},{'type':'pointerDown','button':0},{'type':'pointerMove','duration':450,'origin':'pointer','x':-120,'y':65},{'type':'pointerUp','button':0}]}]})
        api(prefix+'/actions',method='DELETE')
        wait('Math.abs(Number(document.querySelector("#atlas").dataset.centerLng)-('+zoomed['centerLng']+'))>0.1','Native map drag')
        click('#map-reset')
        wait('Math.abs(Number(document.querySelector("#atlas").dataset.zoom)-'+base['zoom']+')<0.3 && Math.abs(Number(document.querySelector("#atlas").dataset.centerLng)-('+base['centerLng']+'))<0.5','Reset national map extent')
        click('#map-expand')
        wait('document.querySelector("#map-expand")?.getAttribute("aria-pressed")==="false"','Collapse map')
        view('fema')
        wait('document.querySelectorAll(".matrix tbody tr").length===10 && document.querySelectorAll(".matrix tbody [data-cell]").length===120','Complete 10 × 12 FEMA matrix')
        keys=js('return [...new Set([...document.querySelectorAll("[data-cell]")].map(e=>e.dataset.cell.split("|")[1]))]')
        assert keys==COLS, keys
        choose('matrix-day','4')
        wait('document.querySelector("#matrix-day").value==="4" && document.querySelector("#atlas").dataset.day==="4"','Shared matrix forecast day')
        snap('fema-matrix')
        click('[data-cell="V|power"]')
        wait('document.querySelector("#details").open && document.querySelector("#cell-map") && /Region V/.test(document.querySelector("#detail-title").textContent)','Regional evidence drawer')
        click('#cell-map')
        wait('!document.querySelector("#details").open && document.querySelector("#global-scope").value==="V" && document.querySelector("#atlas").dataset.mode==="power"','Regional map drill-down')
        view('exec')
        wait('document.querySelector("#global-scope").value==="V" && document.querySelector("#atlas").dataset.day==="4"','Media view preserves scope and date')
        view('ops')
        choose('global-scope','US')
        choose('global-theme','light')
        wait('document.body.dataset.theme==="light"','Light theme')
        choose('global-theme','dark')
        wait('document.body.dataset.theme==="dark"','Dark theme')
        wait('document.querySelector(\'a[href="https://www.flightaware.com/miserymap/"]\') && document.querySelector(\'a[href*="flightaware.com/live/cancelled/"]\')','Aviation source access')
        click('#export')
        wait('document.querySelector("#details").open && document.querySelectorAll("[data-export]").length===4','Four briefing graphic options')
        for graphic in ('map','exposure','matrix','power'):
            click('[data-export="'+graphic+'"]')
            wait('document.querySelector("#export-result")?.textContent.startsWith("Prepared WPC-IDSS-'+graphic+'-")',graphic+' graphic generation',30)
            until=time.monotonic()+20
            while time.monotonic()<until:
                paths=list(downloads.glob('WPC-IDSS-'+graphic+'-*.png'))
                if paths and paths[0].stat().st_size>24:
                    break
                time.sleep(.25)
            else: raise RuntimeError(graphic+' PNG download missing')
            data=paths[0].read_bytes()
            assert data.startswith(b'\x89PNG\r\n\x1a\n') and int.from_bytes(data[16:20],'big')>0 and int.from_bytes(data[20:24],'big')>0, graphic+' invalid PNG'
        click('#close-detail')
        click('#present')
        wait('document.body.classList.contains("presenting") && document.querySelector("#present").getAttribute("aria-pressed")==="true"','Presentation mode')
        click('#present')
        wait('!document.body.classList.contains("presenting")','Exit presentation')
        snap('operations-desktop')
        api(prefix+'/goog/cdp/execute',{'cmd':'Emulation.setDeviceMetricsOverride','params':{'width':390,'height':844,'deviceScaleFactor':1,'mobile':True}})
        wait('document.documentElement.clientWidth<=392 && document.documentElement.scrollWidth<=392','Phone viewport without horizontal overflow')
        mode('reports')
        js('document.querySelector("#atlas").scrollIntoView({block:"center"})')
        wait('document.querySelector("#atlas").getBoundingClientRect().width>250','Phone map visible')
        snap('operations-phone')
        view('fema')
        wait('document.documentElement.scrollWidth<=392 && document.querySelector(".matrix-scroll").scrollWidth>document.querySelector(".matrix-scroll").clientWidth','Contained phone matrix scrolling')
        view('exec')
        wait('document.documentElement.scrollWidth<=392','Phone media view')
        wait(identity,'Exact release remains verified throughout interaction',45)
        print('PASS: expected four-document release, all five ERO days, 13 layers, mouse zoom/pan/reset, 120 matrix cells, regional drill-down, all three views, themes, presentation, exports and mobile layout.')
    except Exception:
        if prefix:
            try:
                snap('check-failure')
                print('Browser diagnostic:',js('return {url:location.href,board:document.querySelector("#live-status")?.dataset,map:document.querySelector("#atlas")?.dataset,transport:document.documentElement.dataset.transportSha}'),flush=True)
            except Exception:
                pass
        raise
    finally:
        if prefix:
            try: api(prefix,method='DELETE')
            except Exception: pass
        driver.terminate()
        driver.wait(timeout=6)
        shutil.rmtree(downloads,ignore_errors=True)


if __name__=='__main__':
    check(*sys.argv[1:])
