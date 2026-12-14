#!/usr/bin/env python3
"""Take the screenshots on the guide page (docs/images) from the demo, with Google Chrome.

  python3 docs/make_screenshots.py

Each picture opens the demo in a fresh, private Chrome profile, so it always starts from the
made-up class. Set CHROME to the Chrome program if it is not in the usual place on a Mac.
"""
import os
import pathlib
import shutil
import subprocess
import sys
import tempfile

HERE = pathlib.Path(__file__).resolve().parent
DEMO = (HERE / 'demo' / 'index.html').as_uri()
OUT = HERE / 'images'
CHROME = os.environ.get('CHROME', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')

# name, demo link options, window height in CSS pixels
SHOTS = [
    ('student-home', 'as=ana', 540),
    ('submit', 'as=ana&stage=submit&steps=go:submit', 830),
    ('instructor', 'as=prof', 872),
    ('review', 'as=ana&steps=open:u_fay,tab:myreview', 880),
    ('panel', 'as=ana&steps=open:u_fay,tab:summary', 962),
    ('feedback', 'as=ana&steps=open:u_ana,tab:reviews', 980),
]


def main():
    if not os.path.exists(CHROME):
        sys.exit('Chrome not found. Set CHROME to the Chrome program.')
    OUT.mkdir(exist_ok=True)
    only = set(sys.argv[1:])
    for name, query, height in SHOTS:
        if only and name not in only:
            continue
        profile = tempfile.mkdtemp(prefix='panel-shot-')
        try:
            subprocess.run([CHROME, '--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run',
                            '--user-data-dir=' + profile, '--force-device-scale-factor=2',
                            '--window-size=960,%d' % height, '--virtual-time-budget=5000',
                            '--screenshot=' + str(OUT / (name + '.png')), DEMO + '?shot=1&' + query],
                           check=True, timeout=90, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        finally:
            shutil.rmtree(profile, ignore_errors=True)
        print('wrote', (OUT / (name + '.png')).relative_to(HERE.parent))


if __name__ == '__main__':
    main()
