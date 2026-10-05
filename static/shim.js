// Connects the Panel Review page to this server. It offers the same small "claude" interface
// (db, user, downloads) the page was written against, so app.js needs no server-specific code.
(function () {
  'use strict';
  const JSON_HEADERS = { 'Content-Type': 'application/json' };
  let me = null, mePromise = null, state = { v: -1, data: {} }, loaded = false, started = false;
  let inflight = null, queued = null;
  const subs = [];

  function fault(code, message) { const e = new Error(message || code); e.code = code; e.hostMessage = message || ''; return e; }

  async function call(path, body) {
    const res = await fetch(path, body === undefined
      ? { credentials: 'same-origin', cache: 'no-store' }
      : { method: 'POST', credentials: 'same-origin', headers: JSON_HEADERS, body: JSON.stringify(body) });
    if (res.status === 401) { location.href = '/login'; throw fault('revoked', 'Your session ended. Sign in again.'); }
    let j = null; try { j = await res.json(); } catch (_) { /* not JSON */ }
    if (!res.ok) throw fault((j && j.code) || 'invalid_argument', (j && j.error) || 'The server refused that request.');
    return j;
  }

  const snapDoc = (id, data) => ({ id, exists: true, data: () => data, metadata: { fromCache: false, hasPendingWrites: false } });
  function snapshot(col) {
    const m = state.data[col] || {};
    const docs = Object.keys(m).sort().map(id => snapDoc(id, m[id]));
    return { docs, size: docs.length, empty: !docs.length, docChanges: () => [], metadata: { fromCache: false, hasPendingWrites: false } };
  }
  function fire() { subs.slice().forEach(s => { try { s.next(snapshot(s.col)); } catch (e) { console.error(e); } }); }

  function runPoll(force) {
    inflight = (async () => {
      try {
        const j = await call('/api/state?v=' + (force ? -1 : state.v));
        if (!j.same) { state = { v: j.v, data: j.data }; loaded = true; fire(); }
        else if (!loaded) { loaded = true; fire(); }
      } catch (e) { /* network blip: the next tick tries again */ }
    })().finally(() => { inflight = null; });
    return inflight;
  }
  // Resolves only after a fetch that STARTED after this call, so a write is always followed
  // by state that includes it (a poll already in flight may predate the write).
  function poll(force) {
    if (!inflight) return runPoll(force);
    if (!queued) queued = inflight.then(() => { queued = null; return runPoll(true); });
    return queued;
  }
  function start() {
    if (started) return; started = true;
    poll(true);
    setInterval(() => { if (!document.hidden && !inflight) poll(false); }, 4000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) poll(true); });
  }

  async function write(op, col, id, data) {
    await call('/api/write', { ops: [{ op, col, id, data }] });
    await poll(true);
  }
  const db = {
    collection(col) {
      return {
        path: col,
        doc(id) {
          return {
            id, path: col + '/' + id,
            get: async () => { const d = (state.data[col] || {})[id]; return d === undefined ? { id, exists: false, data: () => undefined } : snapDoc(id, d); },
            set: data => write('set', col, id, data),
            update: data => write('update', col, id, data),
            delete: () => write('delete', col, id)
          };
        },
        onSnapshot(next) {
          const s = { col, next }; subs.push(s);
          if (loaded) Promise.resolve().then(() => next(snapshot(col)));
          return () => { const i = subs.indexOf(s); if (i >= 0) subs.splice(i, 1); };
        }
      };
    }
  };
  const user = {
    me: async () => me, id: async () => me.id,
    isOwner: async () => me.isOwner, canEdit: async () => me.canEdit, can: async () => true
  };
  const downloads = {
    save: async ({ filename, data }) => {
      const blob = data instanceof Blob ? data : new Blob([data], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob), a = document.createElement('a');
      a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      return { status: 'saved' };
    }
  };

  window.PanelHost = {
    signOut: async () => { try { await fetch('/api/logout', { method: 'POST', credentials: 'same-origin', headers: JSON_HEADERS, body: '{}' }); } catch (_) { /* leave anyway */ } location.href = '/login'; },
    changePassword: (oldPw, newPw) => call('/api/password', { old: oldPw, new: newPw })
  };
  window.claude = {
    use: async name => {
      if (name === 'user' || name === 'db') {
        if (!mePromise) {
          mePromise = call('/api/me').then(u => {
            const admin = u.role === 'admin';
            me = { id: u.id, name: u.name, email: u.email, avatarUrl: '', color: '', isOwner: admin, canEdit: admin };
          });
        }
        await mePromise;
      }
      if (name === 'db') { start(); return db; }
      if (name === 'user') return user;
      if (name === 'downloads') return downloads;
      return null;
    }
  };
})();
