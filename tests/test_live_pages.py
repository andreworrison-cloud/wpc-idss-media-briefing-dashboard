import unittest
import hashlib
import json
from unittest.mock import patch

from scripts.publish import SOURCES
from scripts.publish_current import release_manifest
from scripts.verify_pages import PendingPublication, read_current, validate_release, verify


class PublicReleaseTests(unittest.TestCase):
    def setUp(self):
        self.revision = '2026-11-24T22:24:07.510Z'
        self.board = {'schema': 1, 'revision': self.revision, 'sources': dict.fromkeys(SOURCES),
                      'weather': {name:{'status':'current'} for name in ('radar','mpd','winter','observations')},
                      'impacts':dict.fromkeys(('aviation','power','ground','exposure')), 'health': {source: {'status':'ok'} for source in SOURCES}}
        self.home = b'<html>Briefing board</html>'

    def test_exact_published_snapshot_preserves_partial_source_status(self):
        self.board['health']['alerts']['status'] = 'partial'
        validate_release(self.home, self.board, self.home, self.revision)

    def test_public_documents_must_match_even_when_the_collector_time_is_unchanged(self):
        board = json.dumps(self.board).encode()
        handoff = b'{"edition":null}'
        manifest = release_manifest({'board.json':board, 'handoff.json':handoff})
        digest = hashlib.sha256(manifest).hexdigest()
        with patch('scripts.verify_pages.read', side_effect=[manifest,board,handoff]):
            self.assertEqual(read_current('?t=123',digest), self.board)
        with patch('scripts.verify_pages.read', side_effect=[manifest,board+b' ']):
            with self.assertRaisesRegex(ValueError, 'public board'):
                read_current('?t=123',digest)
        with patch('scripts.verify_pages.read', side_effect=[manifest,board,b'{}']):
            with self.assertRaisesRegex(ValueError, 'public handoff'):
                read_current('?t=123',digest)
        with patch('scripts.verify_pages.read', return_value=b'{}'):
            with self.assertRaisesRegex(ValueError, 'manifest'):
                read_current('?t=123',digest)

    def test_unified_verifier_requires_four_matching_documents(self):
        from datetime import datetime, timezone
        now=datetime.now(timezone.utc).isoformat().replace('+00:00','Z')
        board=json.dumps(self.board).encode()
        handoff=b'{"edition":null}'
        transport=json.dumps({'schema':'wpc-idss-transport-v1','generatedAt':now,'feeds':{}}).encode()
        header=json.dumps({'schema':'wpc-idss-transport-release-v1','generatedAt':now,'bytes':len(transport),'sha256':hashlib.sha256(transport).hexdigest()}).encode()
        old=release_manifest({'board.json':board,'handoff.json':handoff})
        with patch('scripts.verify_pages.read',return_value=old):
            with self.assertRaisesRegex(ValueError,'incomplete'):
                read_current('?t=1',hashlib.sha256(old).hexdigest(),require_transport=True)
        manifest=release_manifest({'board.json':board,'handoff.json':handoff,'transport.json':transport,'transport-release.json':header})
        digest=hashlib.sha256(manifest).hexdigest()
        with patch('scripts.verify_pages.read',side_effect=[manifest,board,handoff,transport,header]):
            self.assertEqual(read_current('?t=1',digest,require_transport=True),self.board)
        with patch('scripts.verify_pages.read',side_effect=[manifest,board,handoff,transport,header+b' ']):
            with self.assertRaisesRegex(ValueError,'public transport-release'):
                read_current('?t=1',digest,require_transport=True)

    def test_default_home_and_cached_snapshot_fail_the_public_check(self):
        with self.assertRaisesRegex(ValueError, 'homepage'):
            validate_release(b'<html>Repository README</html>', self.board, self.home, self.revision)
        with self.assertRaisesRegex(ValueError, 'Expected revision'):
            validate_release(self.home, self.board, self.home, '2026-11-24T22:34:16.000Z')
        del self.board['health']['reports']
        with self.assertRaisesRegex(ValueError, 'source inventory'):
            validate_release(self.home, self.board, self.home, self.revision)

    @patch('builtins.print')
    @patch('scripts.verify_pages.time.sleep')
    @patch('scripts.verify_pages.read')
    def test_wait_for_cache_expiry_only_when_hashes_lag(self, read, sleep, output):
        from pathlib import Path
        root = Path(__file__).resolve().parents[1]
        from urllib.parse import urlsplit
        def page_file(url):
            path=urlsplit(url).path.lstrip('/')
            return (root / (path or 'index.html')).read_bytes()
        read.side_effect=page_file
        previous = PendingPublication('previous publication')
        with patch('scripts.verify_pages.read_current', side_effect=[previous]*20 + [self.board]):
            verify('https://example.org/', self.revision, 'hash')
            self.assertEqual(sum(c.args[0] for c in sleep.call_args_list), 300)
        for exc, checks in [(previous, 23), (ValueError('broken data'), 8)]:
            with patch('scripts.verify_pages.read_current', side_effect=exc) as checked:
                with self.assertRaises(type(exc)):
                    verify('https://example.org/', self.revision, 'hash')
                self.assertEqual(checked.call_count, checks)
