import csv, http.cookiejar, json, os, subprocess, sys, tempfile, time, urllib.error, urllib.request

ROOT = os.path.dirname(os.path.abspath(__file__))
def free_port():
    import socket
    s = socket.socket(); s.bind(('127.0.0.1', 0)); p = s.getsockname()[1]; s.close(); return p
PORT = int(os.environ.get('TEST_PORT') or free_port())
BASE = 'http://127.0.0.1:%d' % PORT
tmp = tempfile.mkdtemp()
DB = os.path.join(tmp, 'test.db')
fails = 0

def check(name, cond, extra=''):
    global fails
    if cond: print('ok   ' + name)
    else:
        fails += 1; print('FAIL ' + name + (' :: ' + str(extra) if extra else ''))

def cli(*a):
    r = subprocess.run([sys.executable, ROOT + '/server.py', '--db', DB, *a], capture_output=True, text=True)
    if r.returncode: print(r.stdout, r.stderr); raise SystemExit('cli failed')
    return r.stdout

# --- accounts through the command line
cli('init-admin', '--email', 'Prof@Example.edu', '--name', 'Prof Zed', '--password', 'admin-pass-123')
with open(tmp + '/students.csv', 'w') as f:
    f.write('name,email,team\n')
    for i in range(1, 8): f.write('Student %d,s%d@example.edu,%s\n' % (i, i, 'A' if i in (1, 2) else ''))
out = cli('import-users', tmp + '/students.csv', '--out', tmp + '/creds.csv')
check('import created 7 accounts', 'Created 7' in out, out)
creds = {r['email']: r['password'] for r in csv.DictReader(open(tmp + '/creds.csv'))}
check('credentials file is private (0600)', oct(os.stat(tmp + '/creds.csv').st_mode & 0o777) == '0o600')
check('passwords look like xxxx-xxxx-xxxx', all(len(p) == 14 and p.count('-') == 2 for p in creds.values()))
import sqlite3 as _sq
_kinds = {r[0].split('$')[0] for r in _sq.connect(DB).execute('SELECT pw FROM users')}
check('passwords stored as PBKDF2 hashes, never plain text', _kinds == {'pbkdf2_sha256'}, _kinds)
_noscrypt = subprocess.run([sys.executable, '-c', (
    "import hashlib, importlib.util\n"
    "if hasattr(hashlib, 'scrypt'): del hashlib.scrypt\n"
    "spec = importlib.util.spec_from_file_location('srv', %r); m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)\n"
    "h = m.hash_pw('abc-def'); assert m.check_pw('abc-def', h) and not m.check_pw('abc-deg', h); print('ok')") % (ROOT + '/server.py')],
    capture_output=True, text=True)
check('server works on a Python without scrypt (like the one in macOS)', _noscrypt.stdout.strip() == 'ok', _noscrypt.stderr[-300:])
out2 = cli('import-users', tmp + '/students.csv')
check('re-import creates no duplicates', 'Created 0' in out2 and 'updated 7' in out2, out2)
open(tmp + '/old.csv', 'w').write('stale'); os.chmod(tmp + '/old.csv', 0o644)
open(tmp + '/one.csv', 'w').write('name,email\nLate Student,late@example.edu\n')
cli('import-users', tmp + '/one.csv', '--out', tmp + '/old.csv')
check('an existing credentials file is tightened to 0600', oct(os.stat(tmp + '/old.csv').st_mode & 0o777) == '0o600')
check('database file is private to its owner (0600)', oct(os.stat(DB).st_mode & 0o777) == '0o600')

srv = subprocess.Popen([sys.executable, ROOT + '/server.py', '--db', DB, 'run', '--port', str(PORT)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
try:
    for _ in range(50):
        try: urllib.request.urlopen(BASE + '/healthz', timeout=1); break
        except Exception: time.sleep(0.1)

    class NoRedirect(urllib.request.HTTPRedirectHandler):
        def redirect_request(self, *a, **k): return None

    class Client:
        def __init__(self):
            self.jar = http.cookiejar.CookieJar()
            self.op = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(self.jar), NoRedirect)
            self.uid = None
        def req(self, method, path, body=None, headers=None, raw=None, ctype='application/json'):
            data = raw if raw is not None else (json.dumps(body).encode() if body is not None else None)
            h = {'Content-Type': ctype} if data is not None else {}
            h.update(headers or {})
            r = urllib.request.Request(BASE + path, data=data, method=method, headers=h)
            try: resp = self.op.open(r, timeout=20); code, txt, hd = resp.status, resp.read(), resp.headers
            except urllib.error.HTTPError as e: code, txt, hd = e.code, e.read(), e.headers
            except (urllib.error.URLError, ConnectionError): code, txt, hd = 0, b'', {}   # server hung up on an abusive upload
            try: j = json.loads(txt)
            except Exception: j = None
            return code, j, hd, txt
        def login(self, email, pw, headers=None):
            code, j, hd, _ = self.req('POST', '/api/login', {'email': email, 'password': pw}, headers)
            if code == 200:
                self.uid = self.req('GET', '/api/me')[1]['id']
            return code, j, hd
        def write(self, op, col, id_, data=None, headers=None):
            code, j, _, _ = self.req('POST', '/api/write', {'ops': [{'op': op, 'col': col, 'id': id_, 'data': data}]}, headers)
            return code, j
        def state(self):
            return self.req('GET', '/api/state?v=-1')[1]['data']

    # --- unauthenticated
    c0 = Client()
    check('state needs a session (401)', c0.req('GET', '/api/state')[0] == 401)
    code, _, hd, _ = c0.req('GET', '/')
    check('app page redirects to /login when signed out', code == 302 and hd['Location'] == '/login')
    check('write needs a session (401)', c0.write('set', 'config', 'main', {'phase': 'panel'})[0] == 401)
    check('login page is public', c0.req('GET', '/login')[0] == 200)
    for bad in ('/server.py', '/../server.py', '/static/app.js', '/data/panel.db', '/%2e%2e/server.py'):
        check('no file leak at ' + bad, c0.req('GET', bad)[0] in (404, 400), bad)

    # --- login behaviour
    code, j, _ = c0.login('prof@example.edu', 'wrong')
    check('wrong password rejected (401)', code == 401)
    codes = [Client().login('ghost@example.edu', 'x')[0] for _ in range(10)]
    check('repeated failures are throttled (429)', 429 in codes, codes)
    adm = Client(); code, j, hd = adm.login('PROF@example.edu', 'admin-pass-123')
    check('instructor logs in (email is case-insensitive)', code == 200)
    sc = hd['Set-Cookie']
    check('cookie is HttpOnly and SameSite=Lax', 'HttpOnly' in sc and 'SameSite=Lax' in sc and 'Secure' not in sc)
    _, _, hd2, _ = Client().req('POST', '/api/login', {'email': 's6@example.edu', 'password': creds['s6@example.edu']}, {'X-Forwarded-Proto': 'https'})
    check('cookie becomes Secure behind an HTTPS proxy', 'Secure' in hd2['Set-Cookie'])
    S = {}
    for i in range(1, 8):
        S[i] = Client(); code, _, _ = S[i].login('s%d@example.edu' % i, creds['s%d@example.edu' % i]); assert code == 200
    uid = {i: S[i].uid for i in S}; AID = adm.uid
    me = adm.req('GET', '/api/me')[1]
    check('instructor role reported', me['role'] == 'admin')

    now = int(time.time() * 1000)
    # --- stage: submissions
    check('students cannot change the stage', S[1].write('set', 'config', 'main', {'phase': 'done'})[0] == 403)
    check('instructor opens submissions', adm.write('set', 'config', 'main', {'phase': 'submit', 'k': 3})[0] == 200)
    def prop(i, title='Proposal %d'):
        return {'pid': uid[i], 'authorUid': uid[i], 'title': title % i, 'overview': 'ov', 'merit': 'im', 'impact': 'bi', 'createdAt': now, 'updatedAt': now}
    for i in range(1, 7):
        check('student %d saves own summary' % i, S[i].write('set', 'proposals', uid[i], prop(i))[0] == 200)
    code, j = S[1].write('set', 'proposals', uid[3], prop(3))
    check('student cannot write someone else\u2019s summary', code == 403, j)
    bad = prop(1); bad['authorUid'] = uid[2]
    check('student cannot claim another author', S[1].write('set', 'proposals', uid[1], bad)[0] == 403)
    check('student cannot edit the roster', S[1].write('update', 'roster', uid[1], {'display': 'Hacker'})[0] == 403)
    check('student cannot delete a roster entry', S[1].write('delete', 'roster', uid[3])[0] == 403)
    check('student cannot create a roster entry', S[1].write('set', 'roster', 'u_fake', {'uid': 'u_fake', 'display': 'Prof Zed', 'team': ''})[0] == 403)
    check('summary fields must be text', S[1].write('set', 'proposals', uid[1], dict(prop(1), title=123))[0] == 400)
    check('student cannot assign reviewers', S[1].write('set', 'assignments', uid[1], {'pid': uid[1], 'reviewers': [uid[1]], 'scribe': uid[1]})[0] == 403)

    st = S[3].state()
    check('unassigned student sees no other proposals', list(st['proposals'].keys()) == [uid[3]], list(st['proposals']))
    st = S[2].state()
    check('teammate sees the team\u2019s proposals', uid[1] in st['proposals'] and uid[2] in st['proposals'])
    check('instructor sees every proposal', len(adm.state()['proposals']) == 6)
    check('roster visible to students (names for the UI)', len(S[3].state()['roster']) == 8)

    # --- assign and open reviews
    p1 = uid[1]
    r1, r2, r3 = uid[3], uid[4], uid[5]
    check('instructor assigns reviewers and a scribe', adm.write('set', 'assignments', p1, {'pid': p1, 'reviewers': [r1, r2, r3], 'scribe': r1})[0] == 200)
    check('instructor opens reviews', adm.write('set', 'config', 'main', {'phase': 'review', 'k': 3})[0] == 200)
    code, j = S[1].write('set', 'proposals', uid[1], prop(1, 'Edited %d'))
    check('submissions close when the stage moves on', code == 403 and 'closed' in j['error'].lower(), j)
    check('reviewer sees the assigned proposal', p1 in S[3].state()['proposals'])
    early = {'pid': p1, 'finalized': True, 'by': uid[3], 'at': now, 'snapshot': {}}
    code, j = S[3].write('set', 'pfinal', p1, early)
    check('scribe cannot finalize before the panel stage', code == 403 and 'panel stage' in j['error'], j)
    check('unassigned student still cannot', p1 not in S[6].state()['proposals'])

    def review(i, text='mine'):
        return {'uid': uid[i], 'items': {p1: {'f': {'overview': text, 'merit': text, 'impact': text, 'rating': 'Good'}, 'submittedAt': now, 'updatedAt': now}}}
    code, j = S[6].write('set', 'reviews', uid[6], review(6))
    check('unassigned student cannot review', code == 403, j)
    check('reviewer cannot write another reviewer\u2019s review', S[3].write('set', 'reviews', uid[4], review(4))[0] == 403)
    check('author cannot review own proposal', S[1].write('set', 'reviews', uid[1], review(1))[0] == 403)
    check('reviewer private draft saves', S[3].write('set', 'data/users/' + uid[3], 'rev-' + p1, {'pid': p1, 'f': {'overview': 'draft'}})[0] == 200)
    check('nobody else can write into a private draft area', S[4].write('set', 'data/users/' + uid[3], 'x', {'a': 1})[0] == 403)
    check('private drafts are not visible to others', all(not k.startswith('data/users/' + uid[3]) for k in S[4].state()))
    check('private drafts are not visible to the instructor', all(not k.startswith('data/users/' + uid[3]) for k in adm.state()))
    check('reviewer sees own draft', 'rev-' + p1 in S[3].state()['data/users/' + uid[3]])
    bad = review(3); bad['items'][p1]['f']['merit'] = 5
    check('review fields must be text', S[3].write('set', 'reviews', uid[3], bad)[0] == 400)
    check('reviewer 1 submits', S[3].write('set', 'reviews', uid[3], review(3, 'review by three'))[0] == 200)
    st4 = S[4].state()
    check('reviewer 2 cannot read reviewer 1 before submitting their own', uid[3] not in st4['reviews'], list(st4['reviews']))
    check('reviewer 2 submits', S[4].write('set', 'reviews', uid[4], review(4, 'review by four'))[0] == 200)
    st4 = S[4].state()
    check('after submitting, reviewer 2 reads reviewer 1', uid[3] in st4['reviews'] and p1 in st4['reviews'][uid[3]]['items'])
    check('author cannot read reviews before finalization', S[1].state()['reviews'] == {})
    check('unassigned student cannot read reviews', S[6].state()['reviews'] == {})
    check('instructor reads all reviews', len(adm.state()['reviews']) == 2)
    check('submitted reviews cannot be removed', S[3].write('set', 'reviews', uid[3], {'uid': uid[3], 'items': {}})[0] == 403)
    check('reviewer can update own submitted review', S[3].write('set', 'reviews', uid[3], review(3, 'review by three, revised'))[0] == 200)
    check('third reviewer submits', S[5].write('set', 'reviews', uid[5], review(5, 'review by five'))[0] == 200)
    p2 = uid[2]
    adm.write('set', 'assignments', p2, {'pid': p2, 'reviewers': [uid[3], uid[4], uid[6]], 'scribe': uid[4]})
    item2 = {'f': {'overview': 'two', 'merit': 'two', 'impact': 'two', 'rating': 'Fair'}, 'submittedAt': now, 'updatedAt': now}
    check('a second review merges into the reviewer\u2019s record', S[3].write('update', 'reviews', uid[3], {'uid': uid[3], 'items': {p2: item2}})[0] == 200)
    mine3 = S[3].state()['reviews'][uid[3]]['items']
    check('both reviews kept after the merge', p1 in mine3 and p2 in mine3)
    check('merge cannot add a review for an unassigned proposal', S[3].write('update', 'reviews', uid[3], {'items': {uid[5]: item2}})[0] == 403)

    # --- panel
    check('instructor opens the panel', adm.write('set', 'config', 'main', {'phase': 'panel', 'k': 3})[0] == 200)
    def sec(text, rev, by):
        return {'pid': p1, 'sec': 'merit', 'text': text, 'rev': rev, 'by': by, 'at': now}
    code, j = S[4].write('set', 'psections', p1 + '__merit', sec('x', 1, uid[4]))
    check('non-scribe cannot edit the summary', code == 403, j)
    check('unassigned student cannot edit the summary', S[6].write('set', 'psections', p1 + '__merit', sec('x', 1, uid[6]))[0] == 403)
    check('author cannot edit the summary', S[1].write('set', 'psections', p1 + '__merit', sec('x', 1, uid[1]))[0] == 403)
    check('scribe cannot forge another author', S[3].write('set', 'psections', p1 + '__merit', sec('x', 1, uid[4]))[0] in (400, 403))
    check('section text must be text', S[3].write('set', 'psections', p1 + '__merit', dict(sec('x', 1, uid[3]), text=123))[0] == 400)
    check('scribe writes version 1', S[3].write('set', 'psections', p1 + '__merit', sec('The idea is strong.', 1, uid[3]))[0] == 200)
    check('history version must be a number', S[3].write('set', 'prevs', 'vbad', {'pid': p1, 'sec': 'merit', 'rev': '<img src=x onerror=alert(1)>', 'text': 't', 'by': uid[3], 'at': now, 'how': 'edit'})[0] == 400)
    check('scribe logs the version', S[3].write('set', 'prevs', 'v1abc', {'pid': p1, 'sec': 'merit', 'rev': 1, 'text': 'The idea is strong.', 'by': uid[3], 'at': now, 'how': 'edit'})[0] == 200)
    check('history entries cannot be rewritten', S[3].write('set', 'prevs', 'v1abc', {'pid': p1, 'sec': 'merit', 'rev': 1, 'text': 'tampered', 'by': uid[3], 'at': now, 'how': 'edit'})[0] == 403)
    check('panel members see the summary', 'merit' in json.dumps(S[4].state()['psections']))
    check('unassigned student cannot see the summary', S[6].state()['psections'] == {} and S[6].state()['prevs'] == {})
    sug = {'pid': p1, 'sec': 'merit', 'baseRev': 1, 'baseText': 'The idea is strong.', 'newText': 'The idea is compelling.', 'by': uid[4], 'at': now, 'note': '', 'status': 'pending'}
    check('panel member suggests an edit', S[4].write('set', 'suggestions', 's1xyz', sug)[0] == 200)
    check('unassigned student cannot suggest', S[6].write('set', 'suggestions', 's2xyz', dict(sug, by=uid[6]))[0] == 403)
    check('suggestion text must be text', S[4].write('set', 'suggestions', 's4xyz', dict(sug, newText=7))[0] == 400)
    check('suggestion cannot be created as already accepted', S[4].write('set', 'suggestions', 's3xyz', dict(sug, status='accepted'))[0] in (400, 403))
    res = {'status': 'accepted', 'resolvedBy': uid[4], 'resolvedAt': now}
    check('non-scribe cannot accept a suggestion', S[4].write('update', 'suggestions', 's1xyz', res)[0] == 403)
    check('scribe cannot rewrite a suggestion\u2019s text', S[3].write('update', 'suggestions', 's1xyz', {'status': 'accepted', 'resolvedBy': uid[3], 'resolvedAt': now, 'newText': 'sneaky'})[0] == 403)
    check('scribe accepts', S[3].write('update', 'suggestions', 's1xyz', {'status': 'accepted', 'resolvedBy': uid[3], 'resolvedAt': now})[0] == 200)
    check('a resolved suggestion cannot be resolved again', S[3].write('update', 'suggestions', 's1xyz', {'status': 'rejected', 'resolvedBy': uid[3], 'resolvedAt': now})[0] == 403)
    check('scribe applies the accepted text as version 2', S[3].write('set', 'psections', p1 + '__merit', sec('The idea is compelling.', 2, uid[3]))[0] == 200)
    fin = {'pid': p1, 'finalized': True, 'by': uid[4], 'at': now, 'snapshot': {'overview': '', 'merit': 'FORGED TEXT', 'impact': ''}}
    check('non-scribe cannot finalize', S[4].write('set', 'pfinal', p1, fin)[0] == 403)
    check('author cannot finalize', S[1].write('set', 'pfinal', p1, dict(fin, by=uid[1]))[0] == 403)
    check('scribe finalizes', S[3].write('set', 'pfinal', p1, dict(fin, by=uid[3]))[0] == 200)
    code, j = S[3].write('set', 'psections', p1 + '__merit', sec('after final', 2, uid[3]))
    check('nothing can be edited after finalization', code == 403 and 'finalized' in j['error'].lower(), j)
    check('reviews are closed after finalization', S[5].write('set', 'reviews', uid[5], review(5, 'late'))[0] == 403)
    check('scribe cannot reopen', S[3].write('set', 'pfinal', p1, {'pid': p1, 'finalized': False, 'by': uid[3], 'at': now})[0] == 403)

    # --- what the author gets
    sa = S[1].state()
    check('author receives what the panel wrote, not the snapshot the page sent', sa['pfinal'][p1]['snapshot'].get('merit') == 'The idea is compelling.', sa['pfinal'][p1])
    check('author is not told who finalized (it would identify the scribe)', 'by' not in sa['pfinal'][p1])
    check('author sees no drafts of the summary', sa['psections'] == {} and sa['prevs'] == {} and sa['suggestions'] == {})
    anon = sa['assignments'][p1]['reviewers']
    check('author sees reviewers only as anonymous ids', len(anon) == 3 and all(a.startswith('anon~') for a in anon) and sa['assignments'][p1]['scribe'] is None, anon)
    check('author receives the three reviews, keyed anonymously', len(sa['reviews']) == 3 and all(k.startswith('anon~') for k in sa['reviews']))
    check('reviewer ids are not in the author\u2019s assignment or review data', not any(u in json.dumps([sa['assignments'], sa['reviews']]) for u in (r1, r2, r3)))
    check('teammate of the author gets the same feedback', S[2].state()['pfinal'].get(p1, {}).get('finalized') is True)
    check('unrelated student gets nothing', S[6].state()['pfinal'] == {} and S[6].state()['reviews'] == {})
    check('instructor reopens', adm.write('set', 'pfinal', p1, {'pid': p1, 'finalized': False, 'by': AID, 'at': now})[0] == 200)
    check('scribe can edit again after reopening', S[3].write('set', 'psections', p1 + '__merit', sec('Reopened text.', 2, uid[3]))[0] == 200)
    check('instructor closes the stage', adm.write('set', 'config', 'main', {'phase': 'done'})[0] == 200)
    check('closed stage is read-only for the scribe', S[3].write('set', 'psections', p1 + '__merit', sec('too late', 3, uid[3]))[0] == 403)
    check('closed stage is read-only even for the instructor\u2019s edits', adm.write('set', 'psections', p1 + '__merit', sec('too late', 3, AID))[0] == 403)

    # --- request hygiene
    check('cross-site origin is refused', S[3].write('set', 'data/users/' + uid[3], 'z', {'a': 1}, {'Origin': 'http://evil.example'})[0] == 403)
    check('same-site origin is accepted', S[3].write('set', 'data/users/' + uid[3], 'z', {'a': 1}, {'Origin': BASE})[0] == 200)
    check('non-JSON content type refused (415)', S[3].req('POST', '/api/write', raw=b'x=1', ctype='application/x-www-form-urlencoded')[0] == 415)
    check('oversized request refused (413, or the connection is dropped)', S[3].req('POST', '/api/write', raw=b'{"ops":"' + b'a' * 1_100_000 + b'"}')[0] in (413, 0))
    check('oversized document refused (413)', S[3].write('set', 'data/users/' + uid[3], 'big', {'t': 'a' * 300_000})[0] == 413)
    check('unknown collection refused', S[3].write('set', 'secrets', 'a', {'a': 1})[0] == 400)
    raw = ('{"ops":[{"op":"set","col":"data/users/%s","id":"n","data":{"x":NaN}}]}' % uid[3]).encode()
    check('NaN refused (it would break everyone\u2019s page)', S[3].req('POST', '/api/write', raw=raw)[0] == 400)
    deep = cur = {}
    for _ in range(40):
        cur['a'] = {}; cur = cur['a']
    check('deeply nested data refused', S[3].write('set', 'data/users/' + uid[3], 'deep', deep)[0] == 400)
    check('pathologically nested JSON refused cleanly', S[3].req('POST', '/api/write', raw=b'[' * 100000 + b']' * 100000)[0] == 400)
    check('HSTS sent behind HTTPS', 'Strict-Transport-Security' in (Client().req('GET', '/login', headers={'X-Forwarded-Proto': 'https'})[2] or {}))
    check('bad id refused', S[3].write('set', 'data/users/' + uid[3], '../x', {'a': 1})[0] == 400)
    check('bad operation refused', S[3].write('merge', 'data/users/' + uid[3], 'a', {'a': 1})[0] == 400)
    check('update of a missing doc refused', S[3].write('update', 'data/users/' + uid[3], 'nope', {'a': 1})[0] == 400)
    code, j, _, _ = S[3].req('POST', '/api/write', {'ops': []})
    check('empty batch refused', code == 400)

    # --- state polling
    v = S[3].req('GET', '/api/state?v=-1')[1]['v']
    check('unchanged state answers "same"', S[3].req('GET', '/api/state?v=%d' % v)[1].get('same') is True)
    adm.write('set', 'data/users/' + AID, 'n', {'a': 1})
    check('version moves after any write', S[3].req('GET', '/api/state?v=%d' % v)[1].get('same') is None)

    # --- passwords and sessions
    c = S[6]
    check('password change needs the right current password', c.req('POST', '/api/password', {'old': 'nope', 'new': 'a-new-password-1'})[0] == 400)
    check('new password must be 10+ characters', c.req('POST', '/api/password', {'old': creds['s6@example.edu'], 'new': 'short'})[0] == 400)
    check('password changes', c.req('POST', '/api/password', {'old': creds['s6@example.edu'], 'new': 'a-new-password-1'})[0] == 200)
    check('old password stops working', Client().login('s6@example.edu', creds['s6@example.edu'])[0] == 401)
    check('new password works', Client().login('s6@example.edu', 'a-new-password-1')[0] == 200)
    check('current session survives the change', c.req('GET', '/api/me')[0] == 200)
    cli('reset-password', '--email', 's5@example.edu', '--password', 'reset-by-prof-1')
    check('reset signs the student out everywhere', S[5].req('GET', '/api/me')[0] == 401)
    check('reset password works', Client().login('s5@example.edu', 'reset-by-prof-1')[0] == 200)
    check('logout ends the session', S[4].req('POST', '/api/logout', {})[0] == 200 and S[4].req('GET', '/api/state')[0] == 401)
    c7 = S[7]
    check('instructor removes a student', adm.write('delete', 'roster', uid[7])[0] == 200)
    check('removed student is signed out', c7.req('GET', '/api/me')[0] == 401)
    check('removed student cannot sign back in', Client().login('s7@example.edu', creds['s7@example.edu'])[0] == 401)
    check('removed student is gone from the roster', uid[7] not in adm.state()['roster'])
    check('admin cannot be created twice', subprocess.run([sys.executable, ROOT + '/server.py', '--db', DB, 'init-admin', '--email', 'prof@example.edu', '--name', 'x'], capture_output=True).returncode != 0)
    check('static app files are served', Client().req('GET', '/shim.js')[0] == 200)
    code, _, hd, _ = adm.req('GET', '/')
    check('app page served to signed-in users with a strict CSP', code == 200 and "script-src 'self'" in hd['Content-Security-Policy'] and hd['X-Frame-Options'] == 'DENY')
finally:
    srv.terminate()
print('\n' + ('ALL SERVER TESTS PASSED' if not fails else '%d FAILED' % fails))
sys.exit(1 if fails else 0)
