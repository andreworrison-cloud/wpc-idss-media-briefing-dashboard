"""Build a static Pages release from the dedicated IDSS collector's public products."""
import hashlib
import json
import os
import re
import shutil
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from http.client import HTTPException
from pathlib import Path
from urllib.error import URLError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

ROOT = Path(__file__).resolve().parents[1]
COLLECTOR = 'https://wpc-impact-briefing.aorrison.chatgpt.site'
SOURCES = {'alerts', 'reports', 'ero', 'winter', 'outlook', 'messages'}
REPORT_FIELDS = set('id observation_id title family state states wfo city county valid issued lat lon magnitude unit qualifier trace impact_flags height_ft_agl height_estimated accumulation_hours preliminary revision revision_match source_url'.split())
RAW_KEYS = {'remarks', 'reporter', 'reporter_name', 'reported_by', 'email', 'spreadsheetid', 'private_key', 'access_token', 'raw_rows', 'raw_text'}
IMPACT_HOSTS = ('noaa.gov', 'weather.gov', 'iastate.edu', 'poweroutmap.com', 'poweroutage.us', 'ornl.gov', 'census.gov', 'faa.gov', 'flightaware.com', 'dot.gov', 'bts.gov')
WEATHER_HOSTS = ('noaa.gov', 'weather.gov', 'iastate.edu')
ASSETS = (
    'alert-zones.js', 'barlow.woff2', 'barlowcondensed-license.txt', 'briefing.css', 'briefing.js', 'browser-radar.js',
    'command-map.css', 'command-map.js', 'conus-reference.webp', 'county-reference.js', 'dm-sans.woff2',
    'dmsans-license.txt', 'geo-reference.json', 'geographic-base.js', 'hazard-palette.js', 'impact-logic.js',
    'impacts.js', 'leaflet/LICENSE', 'leaflet/images/layers-2x.png', 'leaflet/images/layers.png',
    'leaflet/images/marker-icon-2x.png', 'leaflet/images/marker-icon.png',
    'leaflet/images/marker-shadow.png', 'leaflet/leaflet.css', 'leaflet/leaflet.js',
    'leaflet/leaflet.js.map', 'logic.js', 'map-points.js', 'mark.svg', 'observed-graphics.js', 'offices.js',
    'outage-geo-central.json', 'outage-geo-islands.json', 'outage-geo-northeast.json',
    'outage-geo-south.json', 'outage-geo-southeast.json', 'outage-geo-states.json', 'outage-geo-west.json',
    'outage-layer.css', 'outage-layer.js', 'release.js',
    'briefing-focus.js', 'briefing-relief.webp', 'focus-desk.css', 'focus-desk.js',
    'spectral-license.txt', 'spectral-semibold.woff2', 'impact-strip.js', 'briefing-light-relief.webp',
    'active-alert-shapes.js', 'browser-recovery.js', 'recovery-observations.js', 'recovery-hazards.js',
    'recovery-population.js', 'report-evidence.js', 'overview.js', 'overview.css', 'forecast-previews.js',
    'point-browser.js', 'point-browser.css', 'regional-briefing.js', 'regional-briefing.css',
)

GENERATED_CENTER_INDEX = 'recovery-centers.bin.gz'


class FixedOrigin(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise ValueError('The fixed IDSS collector returned a redirect')


def read_public(route):
    request = Request(f'{COLLECTOR}/api/{route}?check={time.time_ns()}', headers={
        'Accept': 'application/json', 'Cache-Control': 'no-cache', 'User-Agent': 'WPC-IDSS-Pages/1.0',
    })
    with build_opener(FixedOrigin()).open(request, timeout=50) as response:
        if response.headers.get_content_type() != 'application/json':
            raise ValueError(f'Unexpected {route} response type')
        return json.load(response)


def stamp(value):
    if not isinstance(value, str) or not value.endswith('Z'):
        raise ValueError('Expected a UTC collection timestamp')
    return datetime.fromisoformat(value[:-1] + '+00:00')


def review_fields(obj, domains=('noaa.gov', 'weather.gov', 'iastate.edu'), hydro=False):
    if isinstance(obj, list):
        for member in obj:
            review_fields(member, domains, hydro)
    elif isinstance(obj, dict):
        for key, value in obj.items():
            if key.lower() in RAW_KEYS:
                raise ValueError('Unexpected raw or private field')
            review_fields(value, domains, hydro)
    elif isinstance(obj, str):
        if 'docs.google.com/spreadsheets' in obj.lower() or 'BEGIN PRIVATE KEY' in obj:
            raise ValueError('Unexpected private source')
        if obj.startswith(('https://', 'http://')):
            target = urlsplit(obj)
            host = target.hostname or ''
            allowed = any(host == end or host.endswith('.' + end) for end in domains)
            if hydro and host in {'andreworrison-cloud.github.io','raw.githubusercontent.com','github.com','api.github.com'}:
                prefix = {'andreworrison-cloud.github.io': '/wpc-hydro-dashboard/', 'api.github.com': '/repos/andreworrison-cloud/wpc-hydro-dashboard/'}.get(host, '/andreworrison-cloud/wpc-hydro-dashboard/')
                allowed = target.path.startswith(prefix) and not set(target.path.split('/')).intersection({'..','.'})
            if hydro and host in {'noaa-mrms-pds.s3.amazonaws.com', 'noaa-mrms-pds.s3.us-east-1.amazonaws.com', 's3.amazonaws.com'}:
                prefix = '/noaa-mrms-pds/' if host == 's3.amazonaws.com' else '/'
                allowed = target.path.startswith(prefix + 'CONUS/ReflectivityAtLowestAltitude_00.50/') and target.path.endswith('.grib2.gz')
            if domains == IMPACT_HOSTS and host == 'services.arcgis.com':
                allowed = target.path == '/xOi1kZaI0eWDREZv/arcgis/rest/services/NTAD_Aviation_Facilities/FeatureServer/0'
            if target.scheme != 'https' or not allowed or target.username or target.password:
                raise ValueError(f'Unexpected public evidence domain {host}')


def qualify(status, board, handoff, now):
    for obj in (status, board):
        if obj.get('mode') != 'collector' or obj.get('storage') != 'available':
            raise ValueError('A stored live collection is required')
    revision = stamp(board['revision'])
    if revision != stamp(board['captured_at']) or revision < stamp(status['revision']):
        raise ValueError('The rendered collection predates the verified status')
    if not -120 <= (now - revision).total_seconds() <= 1200:
        raise ValueError('The collector revision falls outside the publication window')
    if board.get('schema') != 1 or any(set(board.get(key, {})) != SOURCES for key in ('sources', 'health', 'attempts')):
        raise ValueError('Unexpected briefing schema or sources')
    for report in board['sources']['reports'].get('events', []):
        if set(report) - REPORT_FIELDS:
            raise ValueError('Unreviewed storm report fields')
    if not isinstance(handoff, dict) or set(handoff) != {'edition'}:
        raise ValueError('Unexpected handoff envelope')
    edition = handoff['edition']
    if edition is not None:
        if not re.fullmatch(r'\d{4}-\d{2}-\d{2}T(?:00|12)Z', edition['slot']):
            raise ValueError('Unexpected handoff edition')
        if stamp(edition['captured_at']) > revision:
            raise ValueError('The handoff is newer than the rendered board')
        if set(edition) != {'slot', 'captured_at', 'brief'}:
            raise ValueError('Unreviewed handoff fields')
        brief = edition['brief']
        brief_fields = {'title', 'area', 'scope', 'window', 'asof', 'snapshot', 'sections', 'evidence'}
        if set(brief) != brief_fields:
            raise ValueError('Unexpected briefing fields')
        for section in brief['sections']:
            if set(section) != {'title', 'lines'} or not all(isinstance(line, str) for line in section['lines']):
                raise ValueError('Unexpected briefing section')
        for source in brief['evidence']:
            if set(source) != {'label', 'url'}:
                raise ValueError('Unexpected briefing evidence')
    public_board = {key: board[key] for key in ('schema', 'revision', 'captured_at', 'sources', 'health', 'attempts', 'comparison', 'storage', 'mode')}
    public_handoff = {'edition': edition}
    review_fields(public_board)
    review_fields(public_handoff)
    return public_board, public_handoff


def recover_public_aviation(primary, now, reader=read_public):
    """Use the independent IDSS airport reading only while its original FAA time is current."""
    if primary.get('status') in {'ok', 'current', 'partial'}:
        return primary
    try:
        packet = reader('impact-now')
        if packet['schema'] != 1 or not -120 <= (now - stamp(packet['checked_at'])).total_seconds() <= 1500:
            return primary
        backup = packet['aviation']
        as_of = stamp(backup['as_of'])
        if backup['status'] not in {'ok', 'current', 'partial'} or not -120 <= (now - as_of).total_seconds() <= 1800:
            return primary
        if primary.get('as_of') and stamp(primary['as_of']) > as_of:
            return primary
        event_fields = {
            'airport', 'airport_name', 'city', 'state', 'icao', 'flight_counts_url', 'lat', 'lon',
            'kind', 'label', 'scope', 'reason', 'delay', 'phase', 'time_basis', 'start_utc',
            'end_utc', 'updated_utc', 'end_label', 'source_url',
        }
        kinds = {'ground_stop', 'ground_delay', 'arrival_delay', 'departure_delay',
                 'airport_closure', 'deicing', 'airport_restriction'}
        groups = {}
        for key in ('events', 'scheduled_events'):
            rows = backup['events'] if key == 'events' else backup.get(key, [])
            if not isinstance(rows, list):
                return primary
            groups[key] = []
            for row in rows:
                if not isinstance(row, dict) or not re.fullmatch(r'[A-Z0-9]{3,4}', row.get('airport') or ''):
                    return primary
                if row.get('kind') not in kinds or not isinstance(row.get('label'), str):
                    return primary
                event = {k: v for k, v in row.items() if k in event_fields}
                review_fields(event, IMPACT_HOSTS)
                start = stamp(event['start_utc']) if event.get('start_utc') else None
                end = stamp(event['end_utc']) if event.get('end_utc') else None
                if key == 'events' and ((start and start > now) or (end and end <= now and event['kind'] != 'ground_stop')):
                    continue
                groups[key].append(event)
        if backup['status'] == 'partial' and not groups['events']:
            return primary
        airports = sorted({row['airport'] for row in groups['events']})
        return {**primary, **groups, 'status': backup['status'], 'as_of': backup['as_of'],
                'as_of_basis': 'FAA reading from the IDSS impact collector',
                'airports': airports, 'affected_airports': len(airports), 'event_count': len(groups['events']),
                'source_label': 'FAA National Airspace System Status', 'source_url': 'https://nasstatus.faa.gov/',
                'detail': 'Airport notices from the independently collected FAA reading.'}
    except (KeyError, TypeError, ValueError, OSError, HTTPException):
        return primary


def snapshots():
    for attempt in range(3):
        try:
            # Status waits for due inputs. Read the board and handoff after that collection.
            status = read_public('status')
            # Cron and the collector have independent ten-minute clocks.
            # A request just before the collector is due can return a valid
            # but nearly ten-minute-old edition. Cross that boundary once,
            # and recheck rather than unnecessarily miss the entire cycle.
            age = (datetime.now(timezone.utc) - stamp(status['revision'])).total_seconds()
            if 570 <= age <= 1200:
                delay = max(0, min(35, 604-age))
                if delay:
                    print(f'Collector refresh boundary in {delay:.1f}s; rechecking before publication.', flush=True)
                    time.sleep(delay)
                candidate = read_public('status')
                if stamp(candidate['revision']) < stamp(status['revision']):
                    raise ValueError('Collector status regressed during recheck')
                if stamp(candidate['revision']) == stamp(status['revision']):
                    print('Collector did not advance at the refresh boundary; source timestamps and validity remain unchanged.', flush=True)
                status = candidate
            board = read_public('board')
            handoff = read_public('handoff')
            return qualify(status, board, handoff, datetime.now(timezone.utc))
        except (URLError, OSError, ValueError, KeyError, TypeError) as exc:
            if attempt == 2:
                raise
            print(f'Collection retry {attempt + 1}. {type(exc).__name__}', flush=True)
            time.sleep(5 * (attempt + 1))


# On an explicitly requested viewer deployment only, a collector interruption
# must not prevent publishing tested code. Reuse the exact last reviewed public
# bytes; never advance a data timestamp or move the current-data pointer.
CURRENT_RELEASE = 'https://raw.githubusercontent.com/andreworrison-cloud/wpc-idss-media-briefing-dashboard/idss-public-current/'


def read_reviewed_release_file(name, query=''):
    if name not in {'release.json', 'board.json', 'handoff.json', 'transport.json', 'transport-release.json'}:
        raise ValueError('Unexpected reviewed release file')
    request = Request(CURRENT_RELEASE + name + query, headers={
        'User-Agent': 'WPC-IDSS-Viewer-Fallback/1.0', 'Cache-Control': 'no-cache'})
    with build_opener(FixedOrigin()).open(request, timeout=25) as response:
        if response.status != 200:
            raise ValueError('Reviewed release response unavailable')
        data = response.read(32_000_001)
    if len(data) > 32_000_000:
        raise ValueError('Reviewed release exceeds data budget')
    return data


def validate_transport_release(header, bundle, digest, size, now):
    if (not isinstance(header,dict) or not isinstance(bundle,dict) or
        header.get('schema') != 'wpc-idss-transport-release-v1' or
        bundle.get('schema') != 'wpc-idss-transport-v1' or
        header.get('sha256') != digest or header.get('bytes') != size or
        not 0 < size <= 16*1024*1024 or
        bundle.get('generatedAt') != header.get('generatedAt') or
        not isinstance(bundle.get('feeds'),dict)):
        raise ValueError('Invalid transportation sidecar')
    generated = stamp(header.get('generatedAt'))
    if not now-timedelta(minutes=22) <= generated <= now+timedelta(minutes=2):
        raise ValueError('Transportation sidecar stale or future-dated')


def reviewed_viewer_backup(now, reader=read_reviewed_release_file, require_transport=False):
    manifest = reader('release.json', '?probe=' + str(time.time_ns()))
    if len(manifest) > 1024:
        raise ValueError('Invalid reviewed manifest size')
    hashes = json.loads(manifest)
    allowed = {'board','handoff','transport','transport-release'}
    inventories = [allowed] if require_transport else [allowed, {'board','handoff'}]
    if not isinstance(hashes,dict) or set(hashes) not in inventories or any(
        not isinstance(value,str) or not re.fullmatch(r'[a-f0-9]{64}', value) for value in hashes.values()):
        raise ValueError('Invalid reviewed manifest')
    contents = {}
    for name, digest in hashes.items():
        raw = reader(name + '.json', '?v=' + digest)
        if hashlib.sha256(raw).hexdigest() != digest:
            raise ValueError('Reviewed documents changed during backup')
        contents[name] = raw
    if 'transport' in contents:
        header, bundle = (json.loads(contents[name]) for name in ('transport-release','transport'))
        validate_transport_release(header, bundle, hashes['transport'], len(contents['transport']), now)
    board, handoff = (json.loads(contents[name]) for name in ('board','handoff'))
    if (board.get('schema') != 1 or stamp(board['revision']) != stamp(board['captured_at']) or
        stamp(board['revision']) > now + timedelta(minutes=2) or
        any(set(board.get(k, {})) != SOURCES for k in ('sources','health','attempts')) or
        set(board.get('impacts', {})) != {'aviation','power','ground','exposure'} or
        set(board.get('weather', {})) != {'radar','mpd','winter','observations'} or
        not isinstance(handoff,dict) or set(handoff) != {'edition'}):
        raise ValueError('Invalid reviewed backup inventory')
    if require_transport and (now-stamp(board['revision']) > timedelta(minutes=25) or
                              not board.get('published_at') or now-stamp(board['published_at']) > timedelta(minutes=25) or stamp(board['published_at']) > now+timedelta(minutes=2)):
        raise ValueError('Reviewed board is stale or invalid')
    review_fields(board, IMPACT_HOSTS, hydro=True)
    review_fields(handoff)
    return board, handoff, contents, hashlib.sha256(manifest).hexdigest()


def package_radar_frame(radar, radar_images, assets):
    """Publish only the actual, already verified bytes associated with this exact source edition."""
    if not radar or radar.get('status') != 'current':
        return
    valid, source, digest = (radar.get(key) for key in ('valid_time', 'image_url', 'image_sha256'))
    image = radar_images.get((valid, source, digest))
    if image is None or hashlib.sha256(image).hexdigest() != digest:
        return
    name = 'radar/' + stamp(valid).strftime('%Y%m%dT%H%M%SZ') + '-' + digest + '.png'
    path = assets / name
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(image)
    radar['local_image'] = name


def publish():
    from build_browser_centers import build as build_center_index
    from impact_pipeline import collect_impacts
    from weather_layers import collect_weather
    from weather_exposure import add_weather_exposure
    from winter_layers import prepare_wssi_display
    backup = None
    radar_images = {}
    try:
        board, handoff = snapshots()
    except (URLError, OSError, ValueError, KeyError, TypeError):
        if os.environ.get('IDSS_ALLOW_REVIEWED_VIEWER_FALLBACK') != 'true' or os.environ.get('IDSS_DATA_ONLY') == 'true':
            raise
        board, handoff, backup, manifest_sha = reviewed_viewer_backup(datetime.now(timezone.utc), require_transport=True)
        print('Viewer-only release: collector unavailable. Keeping exact reviewed data revision ' + board['revision'], flush=True)
        if os.environ.get('GITHUB_OUTPUT'):
            with open(os.environ['GITHUB_OUTPUT'],'a') as output:
                print('viewer_fallback=true', file=output)
                print('release_sha=' + manifest_sha, file=output)
    if backup is None:
        now = datetime.now(timezone.utc)
        import subprocess
        try:
            result=subprocess.run(['node',str(ROOT/'scripts/refresh_ero_medium.mjs')],input=json.dumps(board),text=True,stdout=subprocess.PIPE,check=True,timeout=30)
            candidate=json.loads(result.stdout)
            review_fields(candidate)
            board=candidate
        except (OSError,ValueError,subprocess.SubprocessError):
            print('Independent D4/D5 check unavailable; retaining qualified collector edition only.',flush=True)
        with ThreadPoolExecutor(max_workers=2) as pool:
            impacts = pool.submit(collect_impacts, board, lambda data: review_fields(data, IMPACT_HOSTS), now)
            layers = pool.submit(collect_weather, board, lambda data: review_fields(data, WEATHER_HOSTS, hydro=True), now, radar_images=radar_images)
            board['impacts'] = impacts.result()
            board['weather'] = layers.result()
        board['impacts']['aviation'] = recover_public_aviation(board['impacts']['aviation'], datetime.now(timezone.utc))
        add_weather_exposure(board, datetime.now(timezone.utc))
        prepare_wssi_display(board, datetime.now(timezone.utc))
        board['published_at'] = datetime.now(timezone.utc).isoformat(timespec='seconds').replace('+00:00','Z')
    # Publish only the explicitly listed viewer files and approved snapshot documents.
    # Actions uploads the completed directory only after this script exits successfully.
    with tempfile.TemporaryDirectory(dir=ROOT) as tmp:
        output = Path(tmp) / 'public'
        (output / 'data').mkdir(parents=True)
        if os.environ.get('IDSS_DATA_ONLY') != 'true':
            shutil.copyfile(ROOT / 'index.html', output / 'index.html')
            shutil.copytree(ROOT / 'live', output / 'live')
            for name in ASSETS:
                dest = output / 'assets' / name
                dest.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(ROOT / 'assets' / name, dest)
            build_center_index(output / 'assets' / GENERATED_CENTER_INDEX)
            package_radar_frame(board['weather'].get('radar'), radar_images, output / 'assets')
        for name, document in [('board', board), ('handoff', handoff)]:
            path = output / 'data' / f'{name}.json'
            if backup is not None:
                path.write_bytes(backup[name])
            else:
                path.write_text(json.dumps(document, ensure_ascii=False, separators=(',', ':'), allow_nan=False), encoding='utf-8')
        if backup is not None:
            for name in ('transport','transport-release'):
                (output / 'data' / f'{name}.json').write_bytes(backup[name])
        destination = ROOT / '_site'
        if destination.exists():
            shutil.rmtree(destination)
        output.rename(destination)
    print('Impact data: ' + ', '.join(f"{key} {value['status']}" for key, value in board['impacts'].items()), flush=True)
    print('Geographic layers: ' + ', '.join(f"{key} {value['status']}" for key, value in board['weather'].items()), flush=True)
    print(f"IDSS revision {board['revision']} confirmed. " + ', '.join(f"{key} {board['health'][key]['status']}" for key in sorted(SOURCES)))


if __name__ == '__main__':
    publish()

