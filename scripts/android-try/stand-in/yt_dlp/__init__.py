"""In place of yt-dlp in the phone's checks: it knows one song, a tone from this project's own files. Before it answers it
does what the real one needs of Python: a secure connection, a second thread, and the modules that are not Python."""
import ctypes
import hashlib
import json
import ssl
import subprocess
import sys
import urllib.error
import urllib.request
import zlib
from concurrent.futures import ThreadPoolExecutor

from .version import __version__

TONE = 'https://raw.githubusercontent.com/prajithmalepati/Aurora/6d5c0f3b84b7365a92b66a722a7eb6848924b1c6/rust/audio/tests/fixtures/tone.m4a'


def reached(address):
    with urllib.request.urlopen(address, timeout=10) as answer:
        return answer.status


def refused(address):
    try:
        reached(address)
    except urllib.error.URLError as e:
        return isinstance(e.reason, ssl.SSLCertVerificationError)
    return False


def main():
    what = sys.argv[-1]
    if what == '--version':
        print(__version__)
        return
    if not what.startswith('ytsearch'):
        print(json.dumps({'url': TONE, 'ext': 'm4a', 'live_status': 'not_live'}))
        return
    with ThreadPoolExecutor(2) as threads:
        good = threads.submit(reached, 'https://example.com')
        wrong = threads.submit(refused, 'https://wrong.host.badssl.com')
        parts = {
            'secure': good.result() == 200, 'refuses': wrong.result(),
            'sums': hashlib.sha256(zlib.compress(b'a')).digest_size == 32, 'ctypes': ctypes.sizeof(ctypes.c_void_p) == 8,
            'programs': subprocess.run(['/system/bin/echo', 'a'], capture_output=True).stdout == b'a\n',
        }
    title = 'All well' if all(parts.values()) else f'Not well: {parts}'
    print(json.dumps({'entries': [{
        'id': 'aaaaaaaaaa1', 'title': title, 'channel': 'Test Tones - Topic', 'duration': 60, 'live_status': None, 'thumbnails': [],
    }]}))
