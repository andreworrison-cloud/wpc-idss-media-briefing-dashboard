"""Verify the deployed viewer and the exact two public documents it loads."""
import hashlib
import json
import sys
import time
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import Request, urlopen

from scripts.publish import SOURCES
from scripts.publish_current import REPO, REF

CURRENT = f'https://raw.githubusercontent.com/{REPO}/{REF.removeprefix("refs/heads/")}/'


class PendingPublication(ValueError):
    """A public edge still serves the previous revision or mixed document versions."""


def validate_release(html, board, expected_html, revision):
    if html != expected_html:
        raise ValueError('The public homepage differs from the briefing viewer')
    if board.get('schema') != 1 or board.get('revision') != revision:
        raise ValueError(f"Expected revision {revision}; served {board.get('revision')}")
    if set(board.get('sources', {})) != SOURCES or set(board.get('health', {})) != SOURCES:
        raise ValueError('The public release has an unexpected source inventory')
    if set(board.get('impacts', {})) != {'aviation','power','ground','exposure'}:
        raise ValueError('The public release is missing its impact data')
    weather = board.get('weather') or {}
    if set(weather) != {'radar', 'mpd', 'winter', 'observations'} or not all(
        isinstance(item, dict) and item.get('status') in {'ok', 'current', 'none', 'partial', 'stale', 'unavailable'}
        for item in weather.values()
    ):
        raise ValueError('The public release is missing its geographic layer inventory')


def read(url):
    req = Request(url, headers={'User-Agent':'WPC-IDSS-Pages-Verification/1.0', 'Cache-Control':'no-cache'})
    with urlopen(req, timeout=12) as response:
        return response.read()


def read_current(query, release_sha):
    manifest = read(CURRENT + 'release.json' + query)
    if hashlib.sha256(manifest).hexdigest() != release_sha:
        raise PendingPublication('The public data manifest has not reached this publication yet')
    hashes = json.loads(manifest)
    documents = {}
    for name in ('board', 'handoff'):
        data = read(CURRENT + name + '.json?v=' + hashes[name])
        if hashlib.sha256(data).hexdigest() != hashes[name]:
            raise PendingPublication(f'The public {name} differs from the reviewed data')
        documents[name] = json.loads(data)
    if not isinstance(documents['handoff'], dict) or set(documents['handoff']) != {'edition'}:
        raise ValueError('Invalid public shift handoff')
    return documents['board']


def verify(page_url, revision, release_sha):
    root = page_url.rstrip('/') + '/'
    checkout = Path(__file__).resolve().parents[1]
    expected_html = (checkout / 'index.html').read_bytes()
    reader = (checkout / 'assets/release.js').read_bytes()
    # The raw content endpoint can cache each branch URL for 300 seconds.
    # Give an older public copy one cache lifetime plus a short propagation
    # margin. Other errors retain the previous, shorter retry limit.
    deadline = time.monotonic() + 345
    for attempt in range(23):
        query = '?' + urlencode({'revision': revision, 'probe': time.time_ns()})
        try:
            html = read(root + query)
            if read(root + 'assets/release.js' + query) != reader:
                raise ValueError('The public data reader differs from the briefing viewer')
            board = read_current(query, release_sha)
            validate_release(html, board, expected_html, revision)
            states = ', '.join(f"{name} {board['health'][name]['status']}" for name in sorted(SOURCES))
            print(f"Verified public IDSS revision {revision}, published {board.get('published_at')}. "
                  f"Board and handoff checksums match. {states}", flush=True)
            return
        except (HTTPError, URLError, OSError, ValueError, KeyError, TypeError) as exc:
            delay = 15 if isinstance(exc, PendingPublication) else 10
            if (attempt >= (22 if isinstance(exc, PendingPublication) else 7)
                    or time.monotonic() + delay > deadline):
                raise
            print(f'Waiting for the Pages release. {exc}', flush=True)
            time.sleep(delay)


if __name__ == '__main__':
    verify(sys.argv[1], sys.argv[2], sys.argv[3])
