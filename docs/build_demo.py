#!/usr/bin/env python3
"""Build the online demo in docs/demo from the real app in static/.

The demo uses static/app.js and static/logic.js unchanged. Only the connection to the server
(static/shim.js) is replaced by docs/demo/demo-shim.js, which keeps a made-up class in the
visitor's browser and applies the same rules as server.py.

  python3 docs/build_demo.py           # after changing anything in static/
  python3 docs/build_demo.py --check   # exit 1 if the demo is out of date
"""
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
STATIC = os.path.join(os.path.dirname(HERE), 'static')
DEMO = os.path.join(HERE, 'demo')
CSP = ('<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'self\'; '
       'style-src \'self\' \'unsafe-inline\'; img-src \'self\' data:; connect-src \'self\'; base-uri \'none\'; '
       'form-action \'self\'">')


def read(path):
    with open(path, encoding='utf-8') as f:
        return f.read()


def demo_page():
    html = read(os.path.join(STATIC, 'index.html'))
    swaps = [
        ('<title>Panel Review</title>', '<title>Panel Review demo</title>\n' + CSP),
        ('<script src="/shim.js"></script>', '<script src="demo-shim.js"></script>'),
        ('<script src="/logic.js"></script>', '<script src="logic.js"></script>'),
        ('<script src="/app.js"></script>', '<script src="app.js"></script>'),
    ]
    for old, new in swaps:
        if html.count(old) != 1:
            sys.exit('static/index.html changed: could not find %r. Update docs/build_demo.py.' % old)
        html = html.replace(old, new)
    return html


def wanted():
    return {
        'index.html': demo_page(),
        'app.js': read(os.path.join(STATIC, 'app.js')),
        'logic.js': read(os.path.join(STATIC, 'logic.js')),
    }


def main():
    check = '--check' in sys.argv[1:]
    stale = []
    for name, text in wanted().items():
        path = os.path.join(DEMO, name)
        current = read(path) if os.path.exists(path) else None
        if current == text:
            continue
        stale.append(name)
        if not check:
            with open(path, 'w', encoding='utf-8', newline='\n') as f:
                f.write(text)
    if check:
        if stale:
            print('Demo is out of date: ' + ', '.join(stale) + '. Run: python3 docs/build_demo.py')
            sys.exit(1)
        print('Demo is up to date.')
    else:
        print('Updated: ' + ', '.join(stale) if stale else 'Demo was already up to date.')


if __name__ == '__main__':
    main()
