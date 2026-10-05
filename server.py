#!/usr/bin/env python3
"""Panel Review, VM edition.

One file, standard library only (Python 3.9+). It serves the web app, keeps all data in a
single SQLite file, and enforces on the server who can read and write what.

  python3 server.py init-admin --email you@school.edu --name "Your Name"
  python3 server.py import-users students.csv --out credentials.csv
  python3 server.py run

Run behind an HTTPS reverse proxy (see README.md). Passwords travel over this connection.
"""
import argparse
import base64
import csv
import hashlib
import hmac
import http.cookies
import json
import os
import re
import secrets
import socket
import sqlite3
import sys
import threading
import time
import traceback
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

HERE = os.path.dirname(os.path.abspath(__file__))
STATIC = os.path.join(HERE, 'static')
DB_PATH = os.environ.get('PANEL_DB') or os.path.join(HERE, 'data', 'panel.db')
MAX_BODY = 1_000_000
MAX_DOC = 256 * 1024
MAX_DRAFTS = 300
SESSION_MS = 14 * 24 * 3600 * 1000
COOKIE = 'panel_session'
ID_RE = re.compile(r'^[A-Za-z0-9_\-.~:@+]{1,200}$')
DRAFT_RE = re.compile(r'^data/users/([A-Za-z0-9_\-.~:@+]{1,200})$')
COLLECTIONS = {'config', 'roster', 'proposals', 'assignments', 'reviews', 'psections', 'prevs', 'suggestions', 'pfinal'}
ALLOWED_HOSTS = {h.strip().lower() for h in os.environ.get('PANEL_ALLOWED_HOSTS', '').split(',') if h.strip()}
CSP = ("default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; "
       "connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'")

SCHEMA = """
CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
  role TEXT NOT NULL, pw TEXT NOT NULL, created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS sessions(hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, created INTEGER NOT NULL, expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS docs(col TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL, updated INTEGER NOT NULL, PRIMARY KEY(col, id));
CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY, v INTEGER NOT NULL);
INSERT OR IGNORE INTO meta(k, v) VALUES ('version', 1);
"""


def ms():
    return int(time.time() * 1000)


# ---------------------------------------------------------------- database
def connect():
    os.makedirs(os.path.dirname(DB_PATH), mode=0o700, exist_ok=True)
    con = sqlite3.connect(DB_PATH, timeout=15, isolation_level=None)
    con.row_factory = sqlite3.Row
    con.execute('PRAGMA journal_mode=WAL')
    con.execute('PRAGMA busy_timeout=15000')
    return con


def init_db():
    con = connect()
    con.executescript(SCHEMA)
    con.close()


def get_doc(con, col, id_):
    r = con.execute('SELECT data FROM docs WHERE col=? AND id=?', (col, id_)).fetchone()
    return json.loads(r['data']) if r else None


def put_doc(con, col, id_, data):
    con.execute('INSERT INTO docs(col,id,data,updated) VALUES(?,?,?,?) '
                'ON CONFLICT(col,id) DO UPDATE SET data=excluded.data, updated=excluded.updated',
                (col, id_, json.dumps(data, separators=(',', ':'), allow_nan=False), ms()))


def bump(con):
    con.execute("UPDATE meta SET v=v+1 WHERE k='version'")


def load_all(con):
    out = {}
    for r in con.execute('SELECT col,id,data FROM docs'):
        out.setdefault(r['col'], {})[r['id']] = json.loads(r['data'])
    return out


def deep_merge(a, b):
    out = dict(a)
    for k, v in b.items():
        out[k] = deep_merge(out[k], v) if isinstance(v, dict) and isinstance(out.get(k), dict) else v
    return out


def _no_constants(name):
    # NaN or Infinity in a request would be stored and then break the page for everyone who loads it.
    raise ValueError('non-finite numbers are not allowed')


def too_deep(o, limit=32):
    stack = [(o, 1)]
    while stack:
        v, d = stack.pop()
        if d > limit:
            return True
        if isinstance(v, dict):
            stack.extend((x, d + 1) for x in v.values())
        elif isinstance(v, list):
            stack.extend((x, d + 1) for x in v)
    return False


def need(data, strs=(), ints=()):
    for k in strs:
        if not isinstance(data.get(k), str):
            raise Denied('Bad request.', 400)
    for k in ints:
        if type(data.get(k)) is not int:
            raise Denied('Bad request.', 400)


# ---------------------------------------------------------------- passwords and sessions
# PBKDF2-SHA256 is in every Python build. (scrypt is missing from some, including the Python that ships
# with macOS, which would stop the server from starting.) 600,000 rounds follows current OWASP guidance.
PBKDF2_ROUNDS = 600_000


def _pw_bytes(pw):
    return pw.encode('utf-8', 'surrogatepass')


def hash_pw(pw):
    salt = secrets.token_bytes(16)
    dk = hashlib.pbkdf2_hmac('sha256', _pw_bytes(pw), salt, PBKDF2_ROUNDS)
    return 'pbkdf2_sha256$%d$%s$%s' % (PBKDF2_ROUNDS, base64.b64encode(salt).decode(), base64.b64encode(dk).decode())


def check_pw(pw, stored):
    try:
        kind = stored.split('$', 1)[0]
        if kind == 'pbkdf2_sha256':
            _, rounds, salt, dk = stored.split('$')
            calc = hashlib.pbkdf2_hmac('sha256', _pw_bytes(pw), base64.b64decode(salt), int(rounds))
        elif kind == 'scrypt' and hasattr(hashlib, 'scrypt'):   # accounts made by the first version
            _, n, r, p, salt, dk = stored.split('$')
            calc = hashlib.scrypt(_pw_bytes(pw), salt=base64.b64decode(salt), n=int(n), r=int(r), p=int(p), dklen=32)
        else:
            return False
        return hmac.compare_digest(calc, base64.b64decode(dk))
    except Exception:
        return False


ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789'


def gen_password():
    return '-'.join(''.join(secrets.choice(ALPHABET) for _ in range(4)) for _ in range(3))


def norm_email(e):
    return (e or '').strip().lower()


def tok_hash(tok):
    return hashlib.sha256(tok.encode()).hexdigest()


def new_session(con, uid):
    tok = secrets.token_urlsafe(32)
    now = ms()
    con.execute('INSERT INTO sessions(hash,user_id,created,expires) VALUES(?,?,?,?)', (tok_hash(tok), uid, now, now + SESSION_MS))
    return tok


def session_user(con, tok):
    if not tok:
        return None
    r = con.execute('SELECT u.id,u.email,u.name,u.role FROM sessions s JOIN users u ON u.id=s.user_id '
                    'WHERE s.hash=? AND s.expires>?', (tok_hash(tok), ms())).fetchone()
    return dict(r) if r else None


FAILS = {}
FAIL_LOCK = threading.Lock()


def throttled(key):
    now = time.time()
    with FAIL_LOCK:
        recent = [t for t in FAILS.get(key, []) if now - t < 600]
        FAILS[key] = recent
        return len(recent) >= 8


def record_fail(key):
    now = time.time()
    with FAIL_LOCK:
        if len(FAILS) > 5000:   # keep memory bounded if someone sprays random emails
            for k in [k for k, v in FAILS.items() if not v or now - v[-1] > 600]:
                FAILS.pop(k, None)
        FAILS.setdefault(key, []).append(now)


def clear_fails(key):
    with FAIL_LOCK:
        FAILS.pop(key, None)


def ensure_roster(con, user):
    """Students always have a roster entry (it holds the name others see and the team label)."""
    if user['role'] == 'student' and get_doc(con, 'roster', user['id']) is None:
        put_doc(con, 'roster', user['id'], {'uid': user['id'], 'display': user['name'], 'team': '', 'joinedAt': ms()})
        bump(con)


# ---------------------------------------------------------------- what each person may read
def visible_state(user, D):
    uid = user['id']
    admin = user['role'] == 'admin'
    roster, props = D.get('roster', {}), D.get('proposals', {})
    asg, fin, reviews = D.get('assignments', {}), D.get('pfinal', {}), D.get('reviews', {})
    mine = 'data/users/' + uid

    if admin:
        out = {c: m for c, m in D.items() if not c.startswith('data/users/')}
        out[mine] = D.get(mine, {})
        return out

    def team(u):
        return (roster.get(u) or {}).get('team') or ''

    def is_author(pid):
        p = props.get(pid)
        if not p:
            return False
        if p.get('authorUid') == uid:
            return True
        t = team(p.get('authorUid'))
        return bool(t) and t == team(uid)

    def reviewers(pid):
        return (asg.get(pid) or {}).get('reviewers') or []

    def assigned(pid):
        return uid in reviewers(pid)

    def finalized(pid):
        return bool((fin.get(pid) or {}).get('finalized'))

    out = {'config': D.get('config', {}), 'roster': roster, mine: D.get(mine, {})}
    out['proposals'] = {pid: p for pid, p in props.items() if is_author(pid) or assigned(pid)}

    a_out, r_out = {}, {}
    for pid, a in asg.items():
        if assigned(pid):
            a_out[pid] = a
        elif is_author(pid) and finalized(pid):
            # Authors see the reviews after finalization, but never who wrote them.
            anon = ['anon~%s~%d' % (pid, i + 1) for i in range(len(reviewers(pid)))]
            a_out[pid] = {'pid': pid, 'reviewers': anon, 'scribe': None}
            for aid, ruid in zip(anon, reviewers(pid)):
                item = ((reviews.get(ruid) or {}).get('items') or {}).get(pid)
                if item:
                    r_out[aid] = {'uid': aid, 'items': {pid: item}}
    out['assignments'] = a_out

    my_items = (reviews.get(uid) or {}).get('items') or {}
    for ruid, doc in reviews.items():
        if ruid == uid:
            r_out[ruid] = doc
            continue
        # Other reviewers' reviews appear only for proposals where you are on the panel and have submitted yours.
        vis = {pid: it for pid, it in (doc.get('items') or {}).items()
               if assigned(pid) and pid in my_items and ruid in reviewers(pid)}
        if vis:
            r_out[ruid] = {'uid': ruid, 'items': vis}
    out['reviews'] = r_out

    for col in ('psections', 'prevs', 'suggestions'):
        out[col] = {i: d for i, d in D.get(col, {}).items() if assigned(d.get('pid'))}
    pf = {}
    for pid, d in fin.items():
        if assigned(pid):
            pf[pid] = d
        elif is_author(pid) and d.get('finalized'):
            pf[pid] = {k: v for k, v in d.items() if k != 'by'}   # who finalized would identify the scribe
    out['pfinal'] = pf
    return out


# ---------------------------------------------------------------- what each person may write
class Denied(Exception):
    def __init__(self, msg, status=403):
        super().__init__(msg)
        self.msg, self.status = msg, status


def valid_col(col):
    return col in COLLECTIONS or bool(DRAFT_RE.match(col))


def authorize(con, user, op, col, id_, data, existing):
    uid = user['id']
    admin = user['role'] == 'admin'

    def doc(c, i):
        return get_doc(con, c, i) or {}

    phase = doc('config', 'main').get('phase') or 'submit'

    def assigned(pid):
        return uid in (doc('assignments', pid).get('reviewers') or [])

    def scribe(pid):
        return doc('assignments', pid).get('scribe') == uid

    def finalized(pid):
        return bool(doc('pfinal', pid).get('finalized'))

    def only_admin(msg='Only the instructor can do that.'):
        if not admin:
            raise Denied(msg)

    if op != 'delete' and not isinstance(data, dict):
        raise Denied('Bad request.', 400)

    m = DRAFT_RE.match(col)
    if m:
        if m.group(1) != uid:
            raise Denied('Drafts are private to their author.')
        if existing is None and op != 'delete':
            n = get_count(con, col)
            if n >= MAX_DRAFTS:
                raise Denied('Too many drafts saved. Delete some first.', 413)
        return

    if col in ('config', 'assignments'):
        only_admin()
        if col == 'assignments' and op != 'delete':
            rv = data.get('reviewers')
            if not isinstance(rv, list) or not all(isinstance(x, str) for x in rv):
                raise Denied('Bad request.', 400)
        return

    if col == 'roster':
        only_admin('Only the instructor can change the class roster.')
        return

    if col == 'proposals':
        if admin:
            return
        if id_ != uid:
            raise Denied('You can only edit your own summary.')
        if op == 'delete':
            raise Denied('Ask your instructor to remove a summary.')
        if phase != 'submit':
            raise Denied('Submissions are closed.')
        if data.get('authorUid') != uid or data.get('pid') != uid:
            raise Denied('That summary doesn\u2019t belong to you.')
        need(data, strs=('title',))
        for k, v in data.items():
            if k not in ('createdAt', 'updatedAt') and not isinstance(v, str):
                raise Denied('Bad request.', 400)
        return

    if col == 'reviews':
        if op == 'delete':
            only_admin('Submitted reviews can\u2019t be deleted.')
            return
        if id_ != uid or data.get('uid') != uid:
            raise Denied('You can only write your own reviews.')
        items = data.get('items') or {}
        old = (existing or {}).get('items') or {}
        if not isinstance(items, dict):
            raise Denied('Bad request.', 400)
        for pid in old:
            if pid not in items:
                raise Denied('A submitted review can\u2019t be removed.')
        for pid, item in items.items():
            if old.get(pid) == item:
                continue
            if not assigned(pid):
                raise Denied('You aren\u2019t a reviewer for that proposal.')
            if phase not in ('review', 'panel'):
                raise Denied('Reviews are closed.')
            if finalized(pid):
                raise Denied('The panel summary is final, so reviews are closed.')
            if not isinstance(item, dict) or not isinstance(item.get('f'), dict) \
                    or not all(isinstance(v, str) for v in item['f'].values()):
                raise Denied('Bad request.', 400)
        return

    if col in ('psections', 'prevs'):
        if op == 'delete':
            only_admin()
            return
        if col == 'psections':
            pid, _, sec = id_.rpartition('__')
            if not pid or data.get('pid') != pid or data.get('sec') != sec:
                raise Denied('Malformed section.', 400)
        else:
            pid = data.get('pid')
            if existing is not None:
                raise Denied('Version history can\u2019t be changed.')
        if phase == 'done':
            raise Denied('This stage is closed.')
        if finalized(pid):
            raise Denied('The summary is finalized. Ask your instructor to reopen it.')
        if not (admin or (scribe(pid) and phase == 'panel')):
            raise Denied('Only the scribe can edit the summary, once the panel stage is open.')
        if data.get('by') != uid:
            raise Denied('Bad request.', 400)
        need(data, strs=('pid', 'sec', 'text'), ints=('rev',))
        return

    if col == 'suggestions':
        if op == 'delete':
            only_admin()
            return
        if existing is None:
            pid = data.get('pid')
            if op != 'set' or not assigned(pid):
                raise Denied('Only reviewers on this panel can suggest edits.')
            if phase != 'panel':
                raise Denied('Suggestions are open during the panel stage.')
            if finalized(pid):
                raise Denied('The summary is finalized.')
            if data.get('by') != uid or data.get('status') != 'pending':
                raise Denied('Bad request.', 400)
            need(data, strs=('pid', 'sec', 'baseText', 'newText', 'note'), ints=('baseRev',))
            return
        if op != 'update':
            raise Denied('Suggestions can\u2019t be replaced.')
        pid = existing.get('pid')
        changed = {k for k in set(data) | set(existing) if data.get(k) != existing.get(k)}
        if changed - {'status', 'resolvedBy', 'resolvedAt'} or existing.get('status') != 'pending':
            raise Denied('That suggestion is already resolved.')
        if phase == 'done' or finalized(pid):
            raise Denied('The summary is closed to changes.')
        st = data.get('status')
        if st in ('accepted', 'rejected'):
            if not (admin or scribe(pid)):
                raise Denied('Only the scribe can accept or reject suggestions.')
        elif st == 'withdrawn':
            if not (admin or existing.get('by') == uid):
                raise Denied('Only the author can withdraw a suggestion.')
        else:
            raise Denied('Bad request.', 400)
        if data.get('resolvedBy') != uid:
            raise Denied('Bad request.', 400)
        return

    if col == 'pfinal':
        if op == 'delete':
            only_admin()
            return
        if phase == 'done':
            raise Denied('This stage is closed.')
        if data.get('pid') != id_ or data.get('by') != uid:
            raise Denied('Bad request.', 400)
        if data.get('finalized'):
            if not (admin or (scribe(id_) and phase == 'panel')):
                raise Denied('Only the scribe can finalize the summary, during the panel stage.')
        else:
            only_admin('Only the instructor can reopen a finalized summary.')
        return

    raise Denied('Unknown collection.', 400)


def get_count(con, col):
    return con.execute('SELECT COUNT(*) FROM docs WHERE col=?', (col,)).fetchone()[0]


def current_sections(con, pid):
    pre = pid + '__'
    out = {}
    for r in con.execute("SELECT id, data FROM docs WHERE col='psections' AND substr(id, 1, ?) = ?", (len(pre), pre)):
        d = json.loads(r['data'])
        out[r['id'][len(pre):]] = d.get('text') if isinstance(d.get('text'), str) else ''
    return out


def apply_ops(user, ops):
    con = connect()
    try:
        con.execute('BEGIN IMMEDIATE')
        for o in ops:
            if not isinstance(o, dict):
                raise Denied('Bad request.', 400)
            op, col, id_, data = o.get('op'), o.get('col'), o.get('id'), o.get('data')
            if op not in ('set', 'update', 'delete') or not isinstance(col, str) or not isinstance(id_, str) \
                    or not ID_RE.match(id_) or not valid_col(col):
                raise Denied('Bad request.', 400)
            existing = get_doc(con, col, id_)
            if op == 'update':
                if existing is None or not isinstance(data, dict):
                    raise Denied('That item doesn\u2019t exist yet.', 400)
                data = deep_merge(existing, data)
            if op != 'delete':
                if len(json.dumps(data)) > MAX_DOC:
                    raise Denied('That is too large to save.', 413)
                if too_deep(data):
                    raise Denied('Bad request.', 400)
            authorize(con, user, op, col, id_, data, existing)
            if col == 'pfinal' and op != 'delete' and data.get('finalized'):
                # Record what the panel actually wrote. A snapshot sent by the page is never trusted.
                data = dict(data, snapshot=current_sections(con, id_))
            if op == 'delete':
                con.execute('DELETE FROM docs WHERE col=? AND id=?', (col, id_))
                if col == 'roster':
                    # Removing a student from the class removes the account too, so they can't sign back in.
                    con.execute('DELETE FROM sessions WHERE user_id=?', (id_,))
                    con.execute("DELETE FROM users WHERE id=? AND role='student'", (id_,))
            else:
                put_doc(con, col, id_, data)
        bump(con)
        con.execute('COMMIT')
    except BaseException:
        try:
            con.execute('ROLLBACK')
        except sqlite3.Error:
            pass
        raise
    finally:
        con.close()


# ---------------------------------------------------------------- http
class Handler(BaseHTTPRequestHandler):
    server_version = 'PanelReview/1.0'
    sys_version = ''
    timeout = 30   # a client that stalls mid-request is dropped instead of holding a thread
    _sent = False

    def send_response(self, code, message=None):
        self._sent = True
        super().send_response(code, message)

    def log_message(self, fmt, *args):
        sys.stderr.write('%s %s\n' % (self.client_address[0], fmt % args))

    # -- helpers
    def https(self):
        return os.environ.get('PANEL_COOKIE_SECURE') == '1' or self.headers.get('X-Forwarded-Proto', '').lower() == 'https'

    def common_headers(self, html=False):
        if self.https():
            self.send_header('Strict-Transport-Security', 'max-age=31536000')
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('Referrer-Policy', 'no-referrer')
        self.send_header('X-Frame-Options', 'DENY')
        self.send_header('Cache-Control', 'no-store')
        if html:
            self.send_header('Content-Security-Policy', CSP)

    def send_json(self, status, obj, cookie=None):
        body = json.dumps(obj, separators=(',', ':'), allow_nan=False).encode()
        self.send_response(status)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(body)))
        self.common_headers()
        if cookie:
            self.send_header('Set-Cookie', cookie)
        self.end_headers()
        self.wfile.write(body)

    def redirect(self, to):
        self.send_response(302)
        self.send_header('Location', to)
        self.send_header('Content-Length', '0')
        self.common_headers()
        self.end_headers()

    def static(self, name, ctype, html=False):
        try:
            with open(os.path.join(STATIC, name), 'rb') as f:
                body = f.read()
        except OSError:
            return self.send_json(404, {'error': 'Not found.'})
        self.send_response(200)
        self.send_header('Content-Type', ctype)
        self.send_header('Content-Length', str(len(body)))
        self.common_headers(html)
        self.end_headers()
        self.wfile.write(body)

    def token(self):
        raw = self.headers.get('Cookie')
        if not raw:
            return None
        try:
            c = http.cookies.SimpleCookie()
            c.load(raw)
            return c[COOKIE].value if COOKIE in c else None
        except Exception:
            return None

    def user(self):
        con = connect()
        try:
            return session_user(con, self.token())
        finally:
            con.close()

    def cookie(self, value, max_age):
        return '%s=%s; Path=/; HttpOnly; SameSite=Lax; Max-Age=%d%s' % (COOKIE, value, max_age, '; Secure' if self.https() else '')

    def origin_ok(self):
        o = self.headers.get('Origin')
        if not o:
            return True
        host = urlparse(o).netloc.lower()
        ok = {self.headers.get('Host', '').lower(), self.headers.get('X-Forwarded-Host', '').lower()} | ALLOWED_HOSTS
        return host in ok

    def read_json(self):
        if not self.origin_ok():
            self.send_json(403, {'error': 'Request origin not allowed. Behind a proxy, pass the Host header through.'})
            return None
        if not (self.headers.get('Content-Type') or '').lower().startswith('application/json'):
            self.send_json(415, {'error': 'Expected JSON.'})
            return None
        try:
            n = int(self.headers.get('Content-Length') or 0)
        except ValueError:
            n = -1
        if n < 0 or n > MAX_BODY:
            self.send_json(413, {'error': 'Request too large.'})
            return None
        try:
            body = json.loads(self.rfile.read(n) or b'{}', parse_constant=_no_constants)
        except (ValueError, RecursionError):
            self.send_json(400, {'error': 'Bad JSON.'})
            return None
        if not isinstance(body, dict):
            self.send_json(400, {'error': 'Bad request.'})
            return None
        return body

    # -- routes
    def do_GET(self):
        self.guard(self.route_get)

    def do_POST(self):
        self.guard(self.route_post)

    def guard(self, fn):
        self._sent = False
        try:
            fn()
        except (BrokenPipeError, ConnectionResetError, socket.timeout):
            pass   # the client went away
        except Exception:
            traceback.print_exc()
            if not self._sent:
                try:
                    self.send_json(500, {'error': 'Server error. Try again.'})
                except Exception:
                    pass

    def route_get(self):
        path = urlparse(self.path).path
        if path == '/healthz':
            return self.send_json(200, {'ok': True})
        if path == '/login':
            if self.user():
                return self.redirect('/')
            return self.static('login.html', 'text/html; charset=utf-8', True)
        if path in ('/login.js', '/app.js', '/logic.js', '/shim.js'):
            return self.static(path[1:], 'text/javascript; charset=utf-8')
        if path == '/':
            if not self.user():
                return self.redirect('/login')
            return self.static('index.html', 'text/html; charset=utf-8', True)
        if path == '/api/me':
            u = self.user()
            if not u:
                return self.send_json(401, {'error': 'Sign in first.'})
            return self.send_json(200, u)
        if path == '/api/state':
            u = self.user()
            if not u:
                return self.send_json(401, {'error': 'Sign in first.'})
            try:
                want = int(parse_qs(urlparse(self.path).query).get('v', ['-1'])[0])
            except ValueError:
                want = -1
            con = connect()
            try:
                con.execute('BEGIN')
                cur = con.execute("SELECT v FROM meta WHERE k='version'").fetchone()['v']
                if want == cur:
                    con.execute('COMMIT')
                    return self.send_json(200, {'same': True, 'v': cur})
                D = load_all(con)
                con.execute('COMMIT')
            finally:
                con.close()
            return self.send_json(200, {'v': cur, 'data': visible_state(u, D)})
        self.send_json(404, {'error': 'Not found.'})

    def route_post(self):
        path = urlparse(self.path).path
        body = self.read_json()
        if body is None:
            return
        if path == '/api/login':
            return self.login(body)
        u = self.user()
        if not u:
            return self.send_json(401, {'error': 'Sign in first.'})
        if path == '/api/logout':
            con = connect()
            try:
                con.execute('DELETE FROM sessions WHERE hash=?', (tok_hash(self.token() or ''),))
            finally:
                con.close()
            return self.send_json(200, {'ok': True}, self.cookie('', 0))
        if path == '/api/password':
            return self.password(u, body)
        if path == '/api/write':
            ops = body.get('ops')
            if not isinstance(ops, list) or not ops or len(ops) > 50:
                return self.send_json(400, {'error': 'Bad request.', 'code': 'invalid_argument'})
            try:
                apply_ops(u, ops)
            except Denied as e:
                return self.send_json(e.status, {'error': e.msg, 'code': 'invalid_argument'})
            return self.send_json(200, {'ok': True})
        self.send_json(404, {'error': 'Not found.'})

    def login(self, body):
        email, pw = norm_email(body.get('email')), body.get('password')
        if not email or not isinstance(pw, str) or not pw:
            return self.send_json(400, {'error': 'Enter your email and password.'})
        if throttled(email):
            return self.send_json(429, {'error': 'Too many attempts. Wait ten minutes and try again.'})
        con = connect()
        try:
            row = con.execute('SELECT * FROM users WHERE email=?', (email,)).fetchone()
            ok = check_pw(pw, row['pw'] if row else DUMMY_HASH) and bool(row)
            if not ok:
                record_fail(email)
                time.sleep(0.5)
                return self.send_json(401, {'error': 'Wrong email or password.'})
            clear_fails(email)
            user = dict(row)
            con.execute('DELETE FROM sessions WHERE expires<?', (ms(),))
            con.execute('BEGIN IMMEDIATE')
            ensure_roster(con, user)
            tok = new_session(con, user['id'])
            con.execute('COMMIT')
        finally:
            con.close()
        return self.send_json(200, {'ok': True}, self.cookie(tok, SESSION_MS // 1000))

    def password(self, u, body):
        old, new = body.get('old'), body.get('new')
        if not isinstance(old, str) or not isinstance(new, str):
            return self.send_json(400, {'error': 'Bad request.'})
        if len(new) < 10:
            return self.send_json(400, {'error': 'Use at least 10 characters.'})
        con = connect()
        try:
            row = con.execute('SELECT pw FROM users WHERE id=?', (u['id'],)).fetchone()
            if not row or not check_pw(old, row['pw']):
                time.sleep(0.5)
                return self.send_json(400, {'error': 'Your current password is wrong.'})
            con.execute('UPDATE users SET pw=? WHERE id=?', (hash_pw(new), u['id']))
            con.execute('DELETE FROM sessions WHERE user_id=? AND hash!=?', (u['id'], tok_hash(self.token() or '')))
        finally:
            con.close()
        return self.send_json(200, {'ok': True})


DUMMY_HASH = hash_pw('not-a-real-password')


# ---------------------------------------------------------------- command line
def add_user(con, email, name, role, password, team=''):
    uid = 'u_' + secrets.token_hex(6)
    con.execute('BEGIN IMMEDIATE')
    try:
        con.execute('INSERT INTO users(id,email,name,role,pw,created) VALUES(?,?,?,?,?,?)',
                    (uid, email, name, role, hash_pw(password), ms()))
        if role == 'student':
            put_doc(con, 'roster', uid, {'uid': uid, 'display': name, 'team': team, 'joinedAt': ms()})
        bump(con)
        con.execute('COMMIT')
    except BaseException:
        con.execute('ROLLBACK')
        raise
    return uid


def cmd_init_admin(a):
    init_db()
    con = connect()
    email = norm_email(a.email)
    pw = a.password or gen_password()
    if con.execute('SELECT 1 FROM users WHERE email=?', (email,)).fetchone():
        sys.exit('That email already has an account. Use reset-password to change its password.')
    add_user(con, email, a.name.strip(), 'admin', pw)
    print('Instructor account created.\n  email:    %s\n  password: %s' % (email, pw))


def cmd_import_users(a):
    init_db()
    con = connect()
    made, updated, rows = 0, 0, []
    with open(a.csv, newline='', encoding='utf-8-sig') as f:
        for r in csv.DictReader(f):
            r = {(k or '').strip().lower(): (v or '').strip() for k, v in r.items()}
            email, name, team = norm_email(r.get('email')), r.get('name') or r.get('display') or '', r.get('team', '')
            if not email or not name:
                print('Skipping a row without both name and email: %r' % (r,))
                continue
            row = con.execute('SELECT id, role FROM users WHERE email=?', (email,)).fetchone()
            if row:
                con.execute('BEGIN IMMEDIATE')
                con.execute('UPDATE users SET name=? WHERE id=?', (name, row['id']))
                if row['role'] == 'student':
                    old = get_doc(con, 'roster', row['id']) or {'uid': row['id'], 'joinedAt': ms()}
                    old.update({'display': name, 'team': team})
                    put_doc(con, 'roster', row['id'], old)
                    bump(con)
                con.execute('COMMIT')
                updated += 1
            else:
                pw = gen_password()
                add_user(con, email, name, 'student', pw, team)
                rows.append((name, email, pw, team))
                made += 1
    print('Created %d student account(s), updated %d existing.' % (made, updated))
    if rows:
        if a.out:
            fd = os.open(a.out, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
            os.chmod(a.out, 0o600)   # also tightens a file that already existed
            with os.fdopen(fd, 'w', newline='', encoding='utf-8') as f:
                w = csv.writer(f)
                w.writerow(['name', 'email', 'password', 'team'])
                w.writerows(rows)
            print('Passwords written to %s (readable only by you). Send each student their own, then delete the file.' % a.out)
        else:
            for name, email, pw, _ in rows:
                print('  %-28s %-34s %s' % (name, email, pw))


def cmd_reset_password(a):
    init_db()
    con = connect()
    email = norm_email(a.email)
    row = con.execute('SELECT id FROM users WHERE email=?', (email,)).fetchone()
    if not row:
        sys.exit('No account with that email.')
    pw = a.password or gen_password()
    con.execute('UPDATE users SET pw=? WHERE id=?', (hash_pw(pw), row['id']))
    con.execute('DELETE FROM sessions WHERE user_id=?', (row['id'],))
    print('New password for %s: %s' % (email, pw))


def cmd_list_users(a):
    init_db()
    con = connect()
    for r in con.execute('SELECT u.email,u.name,u.role,(SELECT COUNT(*) FROM sessions s WHERE s.user_id=u.id AND s.expires>?) AS live '
                         'FROM users u ORDER BY u.role, u.name', (ms(),)):
        print('%-8s %-28s %-34s %s' % (r['role'], r['name'], r['email'], 'signed in' if r['live'] else ''))


def cmd_run(a):
    init_db()
    if not os.path.isfile(os.path.join(STATIC, 'index.html')):
        sys.exit('static/index.html is missing. Keep the static folder next to server.py.')
    con = connect()
    if not con.execute("SELECT 1 FROM users WHERE role='admin'").fetchone():
        print('No instructor account yet. Run:  python3 server.py init-admin --email you@school.edu --name "Your Name"')
    con.close()
    srv = ThreadingHTTPServer((a.host, a.port), Handler)
    srv.daemon_threads = True
    print('Panel Review listening on http://%s:%d  (database: %s)' % (a.host, a.port, DB_PATH))
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print('\nStopped.')


def main():
    global DB_PATH
    os.umask(0o077)   # the database and password files are readable by this account only
    p = argparse.ArgumentParser(description='Panel Review, VM edition')
    p.add_argument('--db', help='SQLite file (default: data/panel.db or $PANEL_DB)')
    sub = p.add_subparsers(dest='cmd', required=True)
    s = sub.add_parser('init-admin', help='create the instructor account')
    s.add_argument('--email', required=True)
    s.add_argument('--name', required=True)
    s.add_argument('--password')
    s.set_defaults(fn=cmd_init_admin)
    s = sub.add_parser('import-users', help='create student accounts from a CSV with name,email[,team]')
    s.add_argument('csv')
    s.add_argument('--out', help='write the new passwords to this file')
    s.set_defaults(fn=cmd_import_users)
    s = sub.add_parser('reset-password', help='give someone a new password')
    s.add_argument('--email', required=True)
    s.add_argument('--password')
    s.set_defaults(fn=cmd_reset_password)
    s = sub.add_parser('list-users', help='show accounts')
    s.set_defaults(fn=cmd_list_users)
    s = sub.add_parser('run', help='start the server')
    s.add_argument('--host', default=os.environ.get('PANEL_HOST', '127.0.0.1'))
    s.add_argument('--port', type=int, default=int(os.environ.get('PANEL_PORT', '8080')))
    s.set_defaults(fn=cmd_run)
    a = p.parse_args()
    if a.db:
        DB_PATH = os.path.abspath(a.db)
    a.fn(a)


if __name__ == '__main__':
    main()
