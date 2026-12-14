from datetime import datetime, timedelta, timezone
from unittest import TestCase
from unittest.mock import patch

import clean_publication as cleanup


NOW = datetime.now(timezone.utc)


def cache(index, **changes):
    return dict({
        'id': index, 'ref': 'refs/heads/main',
        'created_at': (NOW - timedelta(hours=index)).isoformat(),
        'key': f'idss-wssi-native-v1-{index:064x}', 'size_in_bytes': 10,
    }, **changes)


def package(index, **changes):
    return dict({
        'id': index, 'name': f'idss-pages-{index}-1',
        'created_at': (NOW - timedelta(hours=index)).isoformat(),
        'workflow_run': {'id': index, 'repository_id': 1, 'head_repository_id': 1, 'head_branch': 'main'},
    }, **changes)


class CleanupTests(TestCase):
    def test_keeps_recently_used_and_unrelated_caches_and_two_of_each(self):
        rows = [cache(2), cache(3), cache(1), cache(4, last_accessed_at=NOW.isoformat()),
                cache(5, ref='refs/heads/test'), cache(6, key='pip'),
                cache(7, key='idss-all-bands-census-v1-' + 'a'*64)]
        self.assertEqual(list(cleanup.candidates('caches', rows, NOW)), [cache(3)])

    def test_limits_packages_to_idss_main_branch_publications(self):
        rows = [package(1), package(3), package(2), package(4, expired=True),
                package(5, name='github-pages'), package(6, name='idss-pages-555-1'),
                package(7), package(8), package(9, name='briefing-browser-check-1')]
        rows[6]['workflow_run']['head_branch'] = 'preview'
        rows[7]['workflow_run']['head_repository_id'] = 2
        self.assertEqual(list(cleanup.candidates('artifacts', rows, NOW)), [package(3)])

    @patch.object(cleanup.time, 'sleep')
    @patch.object(cleanup.time, 'monotonic', side_effect=[5, 10])
    @patch.object(cleanup.subprocess, 'run')
    def test_budget_verifies_only_completed_deletions_and_defers_the_rest(self, delete, clock, pause):
        initial = {i:cache(i) for i in range(1, 5)}
        delete.return_value.returncode = 0
        with patch.object(cleanup, 'inventory', side_effect=[initial, {i:cache(i) for i in range(1, 4)}]):
            cleanup.clean('caches', 10)
        delete.assert_called_once()
        self.assertEqual(delete.call_args.args[0][-1], f'repos/{cleanup.REPO}/actions/caches/4')

    @patch.object(cleanup.time, 'sleep')
    @patch.object(cleanup.subprocess, 'run')
    def test_attempted_deletion_must_be_verified(self, delete, pause):
        delete.return_value.returncode = 0
        with patch.object(cleanup, 'inventory', return_value={i:cache(i) for i in range(1, 4)}):
            with self.assertRaisesRegex(RuntimeError, 'could not be verified'):
                cleanup.clean('caches', float('inf'))
