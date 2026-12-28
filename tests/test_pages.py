import copy
import hashlib
import json
from datetime import datetime, timedelta
from unittest.mock import patch
from html.parser import HTMLParser
from pathlib import Path
import re
import unittest
from urllib.parse import urljoin, urlsplit

from scripts.publish import ASSETS, GENERATED_CENTER_INDEX, SOURCES, qualify, recover_public_aviation, reviewed_viewer_backup, snapshots, stamp

ROOT = Path(__file__).resolve().parents[1]
WHEN = '2026-11-24T21:51:51.965Z'


def snapshot():
    status = {'mode': 'collector', 'storage': 'available', 'revision': WHEN}
    board = {**status, 'schema': 1, 'captured_at': WHEN, 'comparison': None,
             'sources': {s: {} for s in SOURCES}, 'attempts': {s: {} for s in SOURCES},
             'health': {s: {'status': 'ok', 'retrieved_at': WHEN} for s in SOURCES}}
    board['sources']['reports']['events'] = [{'title': 'Flood', 'source_url': 'https://mesonet.agron.iastate.edu/lsr/'}]
    return status, board, {'edition': None}


class PagesTests(unittest.TestCase):
    def test_airport_recovery_keeps_source_time_month_and_valid_notices(self):
        primary = {'status': 'unavailable', 'monthly_context': {'period': '2026-09'}}
        event = {'airport': 'DCA', 'kind': 'ground_stop', 'label': 'Ground stop',
                 'end_utc': '2026-11-24T21:45:00Z', 'source_url': 'https://nasstatus.faa.gov/'}
        packet = {'schema': 1, 'checked_at': WHEN, 'aviation': {
            'status': 'ok', 'as_of': '2026-11-24T21:46:00Z',
            'events': [event, {**event, 'airport': 'LAX', 'kind': 'arrival_delay'}]}}
        result = recover_public_aviation(primary, stamp(WHEN), lambda route: packet)
        self.assertEqual(result['airports'], ['DCA'])
        self.assertEqual(result['as_of'], packet['aviation']['as_of'])
        self.assertEqual(result['monthly_context'], primary['monthly_context'])
        self.assertEqual(recover_public_aviation(result, stamp(WHEN), lambda route: self.fail(route)), result)
        for field, value in [('as_of', '2026-11-24T20:00:00Z'), ('as_of', '2026-11-25T00:00:00Z'),
                             ('events', None), ('events', [{**event, 'source_url': 'https://example.com'}])]:
            with self.subTest(field=field, value=value):
                invalid = copy.deepcopy(packet)
                invalid['aviation'][field] = value
                self.assertIs(recover_public_aviation(primary, stamp(WHEN), lambda route: invalid), primary)

    def test_refresh_boundary_crosses_collector_due_time_and_rechecks(self):
        status, board, handoff = snapshot()
        now=stamp(WHEN)+timedelta(seconds=590)
        later=(stamp(WHEN)+timedelta(seconds=604)).isoformat().replace('+00:00','Z')
        fresh_status={**status,'revision':later}
        fresh_board={**board,'revision':later,'captured_at':later}
        with patch('scripts.publish.datetime',wraps=datetime) as clock, \
             patch('scripts.publish.read_public',side_effect=[status,fresh_status,fresh_board,handoff]) as reader, \
             patch('scripts.publish.time.sleep') as sleep:
            clock.now.return_value=now
            out,_=snapshots()
        self.assertEqual(out['revision'],later)
        self.assertEqual([c.args[0] for c in reader.call_args_list],['status','status','board','handoff'])
        sleep.assert_called_once_with(14)

    def test_boundary_retains_explicit_source_time_when_collector_has_not_advanced(self):
        status, board, handoff = snapshot()
        now=stamp(WHEN)+timedelta(seconds=605)
        with patch('scripts.publish.datetime',wraps=datetime) as clock, \
             patch('scripts.publish.read_public',side_effect=[status,status,board,handoff]), \
             patch('scripts.publish.time.sleep') as sleep:
            clock.now.return_value=now
            out,_=snapshots()
        self.assertEqual(out['revision'],WHEN)
        self.assertEqual(out['health']['ero']['retrieved_at'],WHEN)
        sleep.assert_not_called()

    def test_current_snapshot_and_explicit_partial_coverage_are_retained(self):
        status, board, handoff = snapshot()
        board['health']['winter']['status'] = 'partial'
        out, shift = qualify(status, board, handoff, stamp(WHEN))
        self.assertEqual(out['health']['winter']['status'], 'partial')
        self.assertEqual(out['revision'], WHEN)
        self.assertIsNone(shift['edition'])

    def test_viewer_backup_preserves_exact_reviewed_bytes_and_dates(self):
        status, board, handoff = snapshot()
        board['impacts'] = {k:{'status':'unavailable'} for k in ('aviation','power','ground','exposure')}
        board['weather'] = {k:{'status':'unavailable'} for k in ('radar','mpd','winter','observations')}
        board['published_at'] = WHEN
        raw = {'board.json':json.dumps(board).encode(), 'handoff.json':json.dumps(handoff).encode()}
        raw['release.json'] = json.dumps({name[:-5]:hashlib.sha256(data).hexdigest() for name,data in raw.items()}).encode()
        out, shift, contents, manifest = reviewed_viewer_backup(stamp(WHEN)+timedelta(hours=1), lambda name,query:raw[name])
        self.assertEqual(out['published_at'],WHEN)
        self.assertEqual(contents['board'],raw['board.json'])
        self.assertEqual(contents['handoff'],raw['handoff.json'])
        self.assertEqual(manifest,hashlib.sha256(raw['release.json']).hexdigest())
        raw['board.json'] += b' '
        with self.assertRaises(ValueError):
            reviewed_viewer_backup(stamp(WHEN), lambda name,query:raw[name])

    def test_unified_fallback_requires_fresh_atomic_transport(self):
        status, board, handoff = snapshot()
        board['impacts'] = {k:{'status':'unavailable'} for k in ('aviation','power','ground','exposure')}
        board['weather'] = {k:{'status':'unavailable'} for k in ('radar','mpd','winter','observations')}
        board['published_at'] = WHEN
        raw = {'board.json':json.dumps(board).encode(), 'handoff.json':json.dumps(handoff).encode()}
        def update_manifest():
            raw['release.json'] = json.dumps({n[:-5]:hashlib.sha256(v).hexdigest() for n,v in raw.items() if n!='release.json'}).encode()
        update_manifest()
        with self.assertRaisesRegex(ValueError, 'Invalid reviewed manifest'):
            reviewed_viewer_backup(stamp(WHEN),lambda n,q:raw[n],require_transport=True)
        bundle = json.dumps({'schema':'wpc-idss-transport-v1','generatedAt':WHEN,'feeds':{}}).encode()
        header = {'schema':'wpc-idss-transport-release-v1','generatedAt':WHEN,'bytes':len(bundle),'sha256':hashlib.sha256(bundle).hexdigest()}
        raw['transport.json'] = bundle
        raw['transport-release.json'] = json.dumps(header).encode()
        update_manifest()
        out,shift,contents,manifest = reviewed_viewer_backup(stamp(WHEN),lambda n,q:raw[n],require_transport=True)
        self.assertEqual(set(contents),{'board','handoff','transport','transport-release'})
        self.assertEqual(out['published_at'],WHEN)
        with self.assertRaisesRegex(ValueError,'stale'):
            reviewed_viewer_backup(stamp(WHEN)+timedelta(minutes=23),lambda n,q:raw[n],require_transport=True)
        header['bytes'] += 1
        raw['transport-release.json'] = json.dumps(header).encode()
        update_manifest()
        with self.assertRaisesRegex(ValueError,'Invalid transportation'):
            reviewed_viewer_backup(stamp(WHEN),lambda n,q:raw[n],require_transport=True)

    def test_stale_bootstrap_and_regressing_revisions_do_not_publish(self):
        status, board, handoff = snapshot()
        now = stamp(WHEN)
        with self.assertRaises(ValueError):
            qualify(status, board, handoff, now + timedelta(minutes=21))
        with self.assertRaises(ValueError):
            qualify(status, {**board, 'mode':'reviewed_snapshot'}, handoff, now)
        with self.assertRaises(ValueError):
            qualify({**status, 'revision':'2026-11-24T22:10:00Z'}, board, handoff, now)

    def test_unknown_source_and_private_report_fields_are_rejected(self):
        status, board, handoff = snapshot()
        changed = copy.deepcopy(board)
        changed['sources']['extra'] = {}
        with self.assertRaises(ValueError):
            qualify(status, changed, handoff, stamp(WHEN))
        board['sources']['reports']['events'][0]['remark'] = 'Unreviewed text'
        with self.assertRaises(ValueError):
            qualify(status, board, handoff, stamp(WHEN))

    def test_nested_private_fields_unapproved_links_and_future_editions_are_rejected(self):
        status, board, handoff = snapshot()
        for item in ({'email':'private@example.invalid'}, {'url':'https://weather.gov.example.invalid/'}, {'url':'https://docs.google.com/spreadsheets/d/example'}):
            with self.subTest(item=item):
                board['sources']['messages']['items'] = [item]
                with self.assertRaises(ValueError):
                    qualify(status, board, handoff, stamp(WHEN))
        del board['sources']['messages']['items']
        handoff['edition'] = {'slot':'2026-11-25T00Z', 'captured_at':'2026-11-25T00:01:00Z'}
        with self.assertRaises(ValueError):
            qualify(status, board, handoff, stamp(WHEN))

    def test_past_shift_edition_keeps_its_own_public_sources(self):
        status, board, handoff = snapshot()
        brief = {'title':'National shift briefing', 'area':'National', 'scope':'All hazards', 'window':12,
                 'asof':'1205Z', 'snapshot':'1205Z', 'sections':[{'title':'Rainfall', 'lines':['See official outlook.']}],
                 'evidence':[{'label':'WPC', 'url':'https://www.wpc.ncep.noaa.gov/'}]}
        handoff['edition'] = {'slot':'2026-11-24T12Z', 'captured_at':'2026-11-24T12:05:00Z', 'brief':brief}
        _, out = qualify(status, board, handoff, stamp(WHEN))
        self.assertEqual(out['edition']['brief']['evidence'], brief['evidence'])
        brief['extra'] = 'unexpected'
        with self.assertRaises(ValueError):
            qualify(status, board, handoff, stamp(WHEN))

    def test_css_navigation_and_modules_resolve_below_project_path(self):
        class References(HTMLParser):
            def __init__(self):
                super().__init__(); self.links = []
            def handle_starttag(self, tag, attrs):
                for key, value in attrs:
                    if key in ('src', 'href') and value and not value.startswith(('#','https:')):
                        self.links.append(value)
        parser = References(); parser.feed((ROOT/'index.html').read_text())
        refs = [('index.html', url) for url in parser.links]
        # The unified viewer embeds its styles and topography; its lazy modules
        # and their static module dependencies must still resolve below Pages.
        for url in re.findall(r"""import\(['"]([^'"]+)['"]\)""", (ROOT/'index.html').read_text()):
            if url.startswith('./live/'): refs.append(('index.html',url))
        for js in (ROOT/'live').glob('*.js'):
            refs += [('live/'+js.name, url) for url in re.findall(r"from ['\"]([^'\"]+)['\"]", js.read_text())]
        self.assertGreaterEqual(len(refs), 4)
        for stylesheet in (ROOT/'assets').rglob('*.css'):
            for raw in re.findall(r'url\(([^)]+)\)', stylesheet.read_text()):
                target = raw.strip(chr(39) + chr(34))
                if not target.startswith(('data:', '#', 'https:')):
                    refs.append((str(stylesheet.relative_to(ROOT)),target))
        for js in (ROOT/'assets').glob('*.js'):
            refs += [('assets/'+js.name, url) for url in re.findall(r"from ['\"]([^'\"]+)['\"]", js.read_text())]
        root = 'https://example.github.io/one-project/'
        for filename, url in refs:
            resolved = urljoin(root + filename, url)
            self.assertTrue(resolved.startswith(root), resolved)
            self.assertTrue((ROOT/urlsplit(resolved).path.removeprefix('/one-project/')).is_file(), f'{filename} → {url} → {resolved}')
        self.assertEqual(set(ASSETS), {str(p.relative_to(ROOT/'assets')) for p in (ROOT/'assets').rglob('*') if p.is_file() and p.name != GENERATED_CENTER_INDEX})

    def test_dedicated_workflow_has_no_cross_repository_trigger(self):
        workflow = (ROOT/'.github/workflows/publish.yml').read_text()
        self.assertNotIn('workflow_run:', workflow)
        self.assertNotIn('wpc-hydro-dashboard', workflow)
        self.assertIn('workflow_dispatch:', workflow)
        self.assertNotRegex(workflow, r'(?m)^\s*schedule\s*:')
        self.assertIn('branches: [main]', workflow)
        self.assertIn('python3 -m scripts.verify_pages', workflow)
        js = (ROOT/'assets/briefing.js').read_text()
        self.assertRegex(js, r"readRelease\(\s*'board'\s*[,)]")
        self.assertIn("readRelease('handoff')", js)
        self.assertNotIn("fetch('/api/", js)


if __name__ == '__main__':
    unittest.main()

