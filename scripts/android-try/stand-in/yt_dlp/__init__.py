"""In place of yt-dlp in the phone's checks: it knows a song on the phone, one that is not, and one that is like both, all
a tone from this project's own files. Asked whether all is well it first does what the real one needs of Python: a secure
connection, a second thread, and the modules that are not Python."""
import ctypes
import hashlib
import json
import ssl
import subprocess
import sys
import time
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
    """True, or what happened instead: a site that does not answer says nothing about certificates, so it is asked again."""
    said = ''
    for _ in range(3):
        try:
            return f'took it, {reached(address)}'
        except urllib.error.HTTPError as e:
            return f'took it, {e.code}'
        except OSError as e:
            reason = getattr(e, 'reason', e)
            if isinstance(reason, ssl.SSLCertVerificationError):
                return True
            said = repr(reason)
        time.sleep(1)
    return f'no answer, {said}'


def song(number, title, seconds=60):
    return {'id': f'aaaaaaaaaa{number}', 'title': title, 'channel': 'Test Tones - Topic', 'duration': seconds, 'live_status': None, 'thumbnails': []}


def checked():
    with ThreadPoolExecutor(2) as threads:
        good = threads.submit(reached, 'https://example.com')
        wrong = threads.submit(refused, 'https://wrong.host.badssl.com')
        parts = {
            'secure': good.result() == 200, 'refuses': wrong.result(),
            'sums': hashlib.sha256(zlib.compress(b'a')).digest_size == 32, 'ctypes': ctypes.sizeof(ctypes.c_void_p) == 8,
            'programs': subprocess.run(['/system/bin/echo', 'a'], capture_output=True).stdout == b'a\n',
        }
    return 'All well' if all(part is True for part in parts.values()) else f'Not well: {parts}'


def main():
    what = sys.argv[-1]
    if what == '--version':
        print(__version__)
        return
    if '&list=' in what:
        print(json.dumps({'entries': [song(1, 'All well'), song(2, 'Another tone')]}))
        return
    if not what.startswith('ytsearch'):
        print(json.dumps({'url': TONE, 'ext': 'm4a', 'live_status': 'not_live'}))
        return
    # every other search is answered at once, whatever those sites do
    title = checked() if 'is all well' in what else 'All well'
    # one of the songs on the phone is there too, by its name
    known = [song(3, 'Tone 1', 75)] if 'Tone 1' in what else []
    print(json.dumps({'entries': [*known, song(1, title)]}))
