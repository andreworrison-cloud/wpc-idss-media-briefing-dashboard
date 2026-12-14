"""Prune generated IDSS files after a verified Pages release, never on weather refreshes."""
from collections import defaultdict
from datetime import datetime, timedelta, timezone
import json
import os
import re
import subprocess
import time

from publish_current import REPO


def inventory(kind):
    url = f'repos/{REPO}/actions/{kind}?per_page=100'
    data = subprocess.check_output(['gh', 'api', '--paginate', '--slurp', url], timeout=60)
    field = 'actions_caches' if kind == 'caches' else 'artifacts'
    return {row['id']:row for page in json.loads(data) for row in page[field]}


def candidates(kind, rows, now):
    groups = defaultdict(list)
    for row in rows:
        if kind == 'artifacts':
            run = row.get('workflow_run') or {}
            if (row.get('expired') or run.get('head_branch') != 'main' or
                    not run.get('repository_id') or run.get('repository_id') != run.get('head_repository_id')):
                continue
            if re.fullmatch(rf"idss-pages-{run['id']}-[0-9]+", row['name']):
                groups['pages'].append(row)
        elif row['ref'] == 'refs/heads/main':
            match = re.fullmatch(r'(idss-wssi-native-v1|idss-all-bands-census-v1)-[a-f0-9]{64}', row['key'])
            if match:
                groups[match[1]].append(row)
    for group in groups.values():
        # Preserve the latest two versions of each kind, plus anything still in use.
        group.sort(key=lambda r:r['created_at'], reverse=True)
        for row in group[2:]:
            last_used = row.get('last_accessed_at') or row['created_at']
            if datetime.fromisoformat(last_used) < now - timedelta(minutes=30):
                yield row


def clean(kind, deadline):
    before = inventory(kind)
    targets = list(candidates(kind, before.values(), datetime.now(timezone.utc)))
    print(f'{kind}: {len(before)} entries, {len(targets)} superseded IDSS files.', flush=True)
    if not targets:
        return
    attempted = []
    for row in sorted(targets, key=lambda item: item['created_at']):
        if time.monotonic() >= deadline:
            break
        path = f"repos/{REPO}/actions/{kind}/{int(row['id'])}"
        result = subprocess.run(['gh', 'api', '--method', 'DELETE', path], capture_output=True, timeout=30)
        if result.returncode and b'HTTP 404' not in result.stderr:
            raise RuntimeError(f"Could not remove {kind} ID {row['id']}: {result.stderr.decode()[:200]}")
        attempted.append(row)
        time.sleep(1)
    after = inventory(kind) if attempted else before
    if any(row['id'] in after for row in attempted):
        raise RuntimeError(f'The {kind} cleanup could not be verified')
    removed = sum(row['size_in_bytes'] for row in attempted)
    remaining = sum(row['size_in_bytes'] for row in after.values())
    print(f'{kind}: verified removal of {len(attempted)} entries ({removed} bytes). '
          f'{len(after)} entries remain ({remaining} bytes).', flush=True)
    pending = sum(row['id'] in after for row in targets)
    if pending:
        print(f'{kind}: deferred {pending} entries to the next release or normal expiry.', flush=True)


if __name__ == '__main__':
    if (os.environ['GITHUB_REPOSITORY'] != REPO or os.environ['GITHUB_REF'] != 'refs/heads/main'
            or os.environ['GITHUB_EVENT_NAME'] != 'push'):
        raise ValueError('Only the IDSS main-branch release may prune its generated files')
    # Push jobs share the publication queue with live updates. Bound deletion work
    # well below one refresh interval and leave time for the verification reads.
    start = time.monotonic()
    clean('caches', start + 75)
    clean('artifacts', start + 90)
