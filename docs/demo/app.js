(function () {
'use strict';
const L = Logic, esc = L.esc;
const $app = document.getElementById('app');
const $toast = document.getElementById('toast');

const PHASES = [
  { k: 'submit', t: 'Submissions open', d: 'Students write and edit their proposal summaries.' },
  { k: 'review', t: 'Reviews open', d: 'Assigned reviewers read proposals and write their reviews.' },
  { k: 'panel', t: 'Panel open', d: 'Reviewers who have submitted can read each other\u2019s reviews. The scribe and the panel work on the summary.' },
  { k: 'done', t: 'Closed', d: 'Everything is read-only.' }
];
// The three blocks used everywhere: the proposal summary, every review, and the panel summary.
// To rename a block, change its title (t). Keep each key (k) once people have saved work.
const BLOCKS = [
  { k: 'overview', t: 'Overview', rows: 6, hint: 'What the proposal sets out to do, and your overall assessment.' },
  { k: 'merit', t: 'Intellectual Merit', rows: 8, hint: 'Strengths and weaknesses.' },
  { k: 'impact', t: 'Broader Impacts', rows: 8, hint: 'Strengths and weaknesses.' }
];
const RATINGS = ['Excellent', 'Very Good', 'Good', 'Fair', 'Poor'];

const S = {
  ready: false, err: '', err2: '', db: null, user: null, dl: null,
  me: { id: null, name: '' }, admin: false, canWrite: null,
  cfg: {}, roster: {}, props: {}, asg: {}, revs: {}, secs: {}, prevs: {}, sugg: {}, fin: {}, mine: {},
  view: { name: 'home', pid: null, tab: null }, drafts: {}, editing: null, armed: null, pending: false
};

/* ---------- small helpers ---------- */
const nid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const fmt = ts => ts ? new Date(ts).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '';
const phase = () => (S.cfg.main && S.cfg.main.phase) || 'submit';
const kPer = () => (S.cfg.main && S.cfg.main.k) || 3;
const nm = uid => (S.roster[uid] && S.roster[uid].display) || 'Unknown student';
const teamOf = uid => (S.roster[uid] && S.roster[uid].team) || '';
const myName = () => (S.roster[S.me.id] && S.roster[S.me.id].display) || S.me.name || 'You';
const byTitle = (a, b) => String(a.title || '').localeCompare(String(b.title || ''));

const P = pid => S.props[pid];
const EMPTY_A = { reviewers: [], scribe: null };
const A = pid => { const a = S.asg[pid]; return a ? { reviewers: Array.isArray(a.reviewers) ? a.reviewers : [], scribe: a.scribe || null } : EMPTY_A; };
const subOf = (uid, pid) => (S.revs[uid] && S.revs[uid].items) ? S.revs[uid].items[pid] : null;
const fin = pid => (S.fin[pid] && S.fin[pid].finalized) ? S.fin[pid] : null;
const secText = (pid, k) => { const d = S.secs[pid + '__' + k]; return d ? String(d.text || '') : ''; };
const secRev = (pid, k) => { const d = S.secs[pid + '__' + k]; return d ? (Number(d.rev) || 0) : 0; };

const isAuthor = pid => {
  const p = P(pid); if (!p) return false;
  if (p.authorUid === S.me.id) return true;
  const t = teamOf(p.authorUid);
  return !!t && t === teamOf(S.me.id);
};
// A team proposal counts for every member of that team.
const teamHasSummary = uid => !!S.props[uid] || (!!teamOf(uid) && Object.values(S.props).some(p => teamOf(p.authorUid) === teamOf(uid)));
const assigned = pid => A(pid).reviewers.includes(S.me.id);
const isScribe = pid => A(pid).scribe === S.me.id;
const onPanel = pid => assigned(pid) || S.admin;
const canSeeProp = pid => S.admin || assigned(pid) || isAuthor(pid);
const canSeeReviews = pid => S.admin || (assigned(pid) && !!subOf(S.me.id, pid)) || (isAuthor(pid) && !!fin(pid));
const canSeeSummary = pid => S.admin || assigned(pid) || (isAuthor(pid) && !!fin(pid));
const open_ = () => phase() !== 'done';
const canReview = pid => assigned(pid) && (phase() === 'review' || phase() === 'panel') && !fin(pid);
const panelOn = () => phase() === 'panel' || S.admin;
const canEditSec = pid => open_() && !fin(pid) && (S.admin || isScribe(pid)) && panelOn();
const canSuggest = pid => open_() && !fin(pid) && assigned(pid) && !isScribe(pid) && !S.admin && phase() === 'panel';

/* ---------- html builders ---------- */
const chip = (t, kind) => `<span class="chip ${kind || ''}">${esc(t)}</span>`;
const notice = (kind, html) => `<div class="notice ${kind || ''}">${html}</div>`;
const back = to => `<p class="backrow"><button type="button" class="link" data-act="go" data-id="${esc(to)}">Back</button></p>`;
function btn(act, label, o) {
  o = o || {};
  const armed = o.confirm && S.armed === act + '|' + (o.id == null ? '' : o.id);
  const text = armed ? (o.confirmLabel || 'Click again to confirm') : label;
  return `<button type="button" class="btn ${o.kind || ''}${armed ? ' danger' : ''}" data-act="${esc(act)}"` +
    (o.id != null ? ` data-id="${esc(o.id)}"` : '') + (o.x != null ? ` data-x="${esc(o.x)}"` : '') +
    (o.confirm ? ' data-confirm="1"' : '') + (o.disabled ? ' disabled' : '') + `>${esc(text)}</button>`;
}
// A leading newline is swallowed by the HTML parser, so one is always added to keep text intact.
const ta = (key, value, rows, attrs) => `<textarea data-draft="${esc(key)}" rows="${rows}" ${attrs || ''}>\n${esc(value)}</textarea>`;

/* ---------- writes ---------- */
const Q = new Map();
function put(col, id, data, merge) {
  const key = col + '/' + id;
  const run = () => merge ? S.db.collection(col).doc(id).update(data) : S.db.collection(col).doc(id).set(data);
  const p = (Q.get(key) || Promise.resolve()).catch(() => {}).then(run);
  Q.set(key, p);
  return p.then(() => true, e => { fail(e); return false; });
}
function drop(col, id) { return S.db.collection(col).doc(id).delete().then(() => true, e => { fail(e); return false; }); }
function fail(e) {
  if (e && e.hostMessage) { toast(e.hostMessage); return; }
  const c = e && e.code;
  let m = 'That didn\u2019t save.';
  if (c === 'invalid_argument') m = 'That change was refused. If you are a student, ask your instructor to share the page with you as a Contributor.';
  else if (c === 'resource_exhausted') m = 'Too many requests at once. Wait a moment and try again.';
  else if (c === 'quota_exceeded') m = 'This page\u2019s storage is full. Tell your instructor.';
  else if (c === 'revoked') m = 'Your access to this page changed. Reload the page.';
  else if (e && e.message) m = 'That didn\u2019t save: ' + e.message;
  toast(m);
}
let tt = null;
function toast(m) { $toast.textContent = m; $toast.classList.add('show'); clearTimeout(tt); tt = setTimeout(() => $toast.classList.remove('show'), 5000); }

/* ---------- views ---------- */
function top() {
  const ph = PHASES.find(p => p.k === phase()) || PHASES[0];
  const acct = window.PanelHost ? `<button type="button" class="link" data-act="account">Account</button>` : '';
  return `<header class="top"><div class="brand"><h1>Panel Review</h1><div class="sub">NSF-style proposal review</div></div>` +
    `<div class="who">${chip(ph.t, 'stage')}<span>${esc(myName())}</span>${chip(S.admin ? 'Instructor' : 'Student')}${acct}</div></header>`;
}

function joinCard() {
  const v = S.drafts['join:name'] != null ? S.drafts['join:name'] : S.me.name;
  return `<section class="card"><h2>Join the class</h2><p>Enter the name your classmates and instructor will see.</p>` +
    `<label for="jn">Display name</label><input id="jn" data-draft="join:name" value="${esc(v)}" autocomplete="name">` +
    `<div class="bar">${btn('join', 'Join', { kind: 'primary', disabled: S.canWrite === false })}</div></section>`;
}

function viewHome() {
  let h = '';
  if (S.canWrite === false) h += notice('warn', 'You can read this page but not change it. Ask your instructor to share it with you as a Contributor.');
  if (S.err2) h += notice('warn', 'Part of the page could not load (' + esc(S.err2) + '). Reload the page.');
  if (!S.roster[S.me.id]) return h + joinCard();

  const own = S.props[S.me.id];
  const teamProp = Object.values(S.props).find(p => p.authorUid !== S.me.id && isAuthor(p.pid));
  const prop = own || teamProp;
  h += `<section><h2>Your proposal summary</h2>`;
  if (prop) {
    const mineP = prop.authorUid === S.me.id;
    h += `<div class="row"><div class="grow"><div class="title">${esc(prop.title)}</div>` +
      `<div class="meta">${mineP ? 'Submitted by you' : 'Submitted by ' + esc(nm(prop.authorUid)) + ' for your team'}${prop.updatedAt ? ', ' + esc(fmt(prop.updatedAt)) : ''}</div></div>` +
      `<div class="tags">${fin(prop.pid) ? chip('Panel summary ready', 'ok') : ''}</div>` +
      (mineP && phase() === 'submit' ? btn('go', 'Edit summary', { id: 'submit' }) : '') +
      btn('open', fin(prop.pid) ? 'Read feedback' : 'View', { id: prop.pid, kind: fin(prop.pid) ? 'primary' : '' }) + `</div>`;
  } else if (phase() === 'submit') {
    h += `<p class="muted">You haven\u2019t submitted a summary yet.</p>` + btn('go', 'Write your summary', { id: 'submit', kind: 'primary' });
  } else {
    h += `<p class="muted">You didn\u2019t submit a summary, and submissions are closed.</p>`;
  }
  h += `</section><section><h2>Proposals you review</h2>`;
  const mine = Object.keys(S.asg).filter(pid => S.props[pid] && A(pid).reviewers.includes(S.me.id))
    .sort((a, b) => byTitle(S.props[a], S.props[b]));
  if (!mine.length) h += `<p class="muted">Nothing assigned yet. Your instructor assigns reviewers after submissions close.</p>`;
  mine.forEach(pid => {
    const p = S.props[pid];
    const sub = subOf(S.me.id, pid), draft = S.mine['rev-' + pid];
    h += `<div class="row"><div class="grow"><div class="title">${esc(p.title)}</div><div class="meta">By ${esc(nm(p.authorUid))}</div></div>` +
      `<div class="tags">${sub ? chip('Review submitted', 'ok') : draft ? chip('Draft saved', 'info') : chip('Not started', 'warn')}` +
      `${isScribe(pid) ? chip('You are scribe') : ''}${fin(pid) ? chip('Summary final', 'ok') : ''}</div>` +
      btn('open', 'Open', { id: pid, kind: 'primary' }) + `</div>`;
  });
  return h + `</section>`;
}

function viewSubmit() {
  const p = S.props[S.me.id] || {};
  const openNow = phase() === 'submit' || S.admin;
  const v = k => S.drafts['p:' + k] != null ? S.drafts['p:' + k] : (p[k] || '');
  const dis = openNow ? '' : 'disabled';
  let total = 0; BLOCKS.forEach(b => { total += v(b.k).length; });
  let h = back('home') + `<section><h2>Your proposal summary</h2>`;
  if (!openNow) h += notice('', 'Submissions are closed. You can still read what you submitted.');
  h += `<label for="pt">Title</label><input id="pt" data-draft="p:title" value="${esc(v('title'))}" ${dis}>`;
  BLOCKS.forEach(b => { h += `<label for="p-${b.k}">${b.t}</label>` + ta('p:' + b.k, v(b.k), b.rows, `id="p-${b.k}" ${dis}`); });
  h += `<p class="meta" id="count">${total.toLocaleString()} characters</p>`;
  if (openNow) h += `<div class="actions">${btn('save-prop', 'Save summary', { kind: 'primary' })}</div>`;
  return h + `</section>`;
}

function defaultTab(pid) {
  if (assigned(pid)) return (phase() === 'panel' || phase() === 'done') ? 'summary' : 'myreview';
  if (S.admin) return 'summary';
  return fin(pid) ? 'summary' : 'proposal';
}
function wsTabs(pid) {
  const t = [['proposal', 'Proposal']];
  if (assigned(pid)) t.push(['myreview', 'My review']);
  if (canSeeReviews(pid) || assigned(pid)) t.push(['reviews', 'Panel reviews']);
  if (canSeeSummary(pid)) t.push(['summary', 'Panel summary']);
  if (onPanel(pid)) t.push(['history', 'History']);
  return t;
}

function viewWs() {
  const pid = S.view.pid, p = P(pid), backTo = S.admin ? 'admin' : 'home';
  if (!p) return back(backTo) + notice('warn', 'This proposal isn\u2019t available.');
  if (!canSeeProp(pid)) return back(backTo) + notice('warn', 'You don\u2019t have access to this proposal.');
  const tabs = wsTabs(pid);
  let tab = S.view.tab;
  if (!tabs.some(t => t[0] === tab)) tab = tabs[0][0];
  const body = tab === 'proposal' ? tabProposal(pid) : tab === 'myreview' ? tabMyReview(pid) : tab === 'reviews' ? tabReviews(pid) : tab === 'summary' ? tabSummary(pid) : tabHistory(pid);
  return back(backTo) + `<h2>${esc(p.title)}</h2><div class="tabs" role="tablist">` +
    tabs.map(t => `<button type="button" class="tab ${t[0] === tab ? 'on' : ''}" role="tab" aria-selected="${t[0] === tab}" data-act="tab" data-id="${t[0]}">${t[1]}</button>`).join('') +
    `</div>${body}`;
}

function tabProposal(pid) {
  const p = P(pid), t = teamOf(p.authorUid);
  let h = `<p class="meta">By ${esc(nm(p.authorUid))}${t ? ', team ' + esc(t) : ''}${p.updatedAt ? '. Last saved ' + esc(fmt(p.updatedAt)) : ''}</p>`;
  BLOCKS.forEach(b => { h += `<h3>${b.t}</h3><div class="prose">${p[b.k] ? esc(p[b.k]) : '<span class="muted">Nothing written.</span>'}</div>`; });
  return h;
}

function revVal(pid, k) {
  const d = S.drafts['rf:' + pid + ':' + k]; if (d != null) return d;
  const sub = subOf(S.me.id, pid); if (sub) return (sub.f && sub.f[k]) || '';
  const dr = S.mine['rev-' + pid]; return (dr && dr.f && dr.f[k]) || '';
}
const collectF = pid => ({ overview: revVal(pid, 'overview'), merit: revVal(pid, 'merit'), impact: revVal(pid, 'impact'), rating: revVal(pid, 'rating') });

function tabMyReview(pid) {
  const sub = subOf(S.me.id, pid), openNow = canReview(pid), dis = openNow ? '' : 'disabled';
  let h = '';
  if (!openNow) h += notice('', fin(pid) ? 'The panel summary for this proposal is final, so reviews are closed.' : phase() === 'submit' ? 'Reviews open after your instructor ends the submission stage.' : 'Reviews are closed.');
  else if (!sub) h += `<p class="muted">Your draft saves as you type, and only you can see it. After you submit, reviewers on this panel who have submitted their own can read it.</p>`;
  const attr = k => `id="rf-${k}" data-rf="1" data-pid="${esc(pid)}" ${dis}`;
  BLOCKS.forEach(b => { h += `<label for="rf-${b.k}">${b.t}</label><div class="hint">${esc(b.hint)}</div>` + ta('rf:' + pid + ':' + b.k, revVal(pid, b.k), b.rows, attr(b.k)); });
  h += `<label for="rf-rating">Rating</label><select data-draft="rf:${esc(pid)}:rating" ${attr('rating')}><option value="">Choose a rating</option>` +
    RATINGS.map(r => `<option ${revVal(pid, 'rating') === r ? 'selected' : ''}>${r}</option>`).join('') + `</select>`;
  if (openNow) h += `<div class="bar">${btn('submit-review', sub ? 'Update review' : 'Submit review', { id: pid, kind: 'primary' })}<span class="muted" id="saved">${sub ? 'Submitted ' + esc(fmt(sub.submittedAt)) : ''}</span></div>`;
  return h;
}

function reviewBody(f) {
  let h = '';
  BLOCKS.forEach(b => { if (f[b.k]) h += `<div class="revf"><h4>${b.t}</h4><div class="prose">${esc(f[b.k])}</div></div>`; });
  // Reviews saved before the three-block layout used separate strengths and weaknesses fields.
  [['ms', 'Intellectual Merit: strengths'], ['mw', 'Intellectual Merit: weaknesses'], ['bs', 'Broader Impacts: strengths'], ['bw', 'Broader Impacts: weaknesses'], ['sc', 'Summary comments']]
    .forEach(l => { if (f[l[0]]) h += `<div class="revf"><h4>${l[1]}</h4><div class="prose">${esc(f[l[0]])}</div></div>`; });
  return h;
}
function tabReviews(pid) {
  const a = A(pid);
  if (!canSeeReviews(pid)) return notice('', assigned(pid) ? 'Submit your own review first. Then you can read the other reviewers\u2019 reviews.' : 'Reviews aren\u2019t available to you yet.');
  if (!a.reviewers.length) return `<p class="muted">No reviewers are assigned to this proposal.</p>`;
  const anon = !S.admin && !assigned(pid);
  let h = '';
  a.reviewers.forEach((u, i) => {
    const it = subOf(u, pid);
    const label = anon ? 'Reviewer ' + (i + 1) : nm(u);
    if (!it) { if (!anon) h += `<article class="rev"><div class="revhead"><h3>${esc(label)}</h3>${chip('Not submitted yet', 'warn')}</div></article>`; return; }
    const f = (it.f && typeof it.f === 'object') ? it.f : {};
    h += `<article class="rev"><div class="revhead"><h3>${esc(label)}</h3>${chip(f.rating || 'No rating', 'info')}<span class="meta">${esc(fmt(it.submittedAt))}</span></div>${reviewBody(f)}</article>`;
  });
  return h || `<p class="muted">No reviews yet.</p>`;
}

const exportBlocks = pid => { const f = fin(pid); return BLOCKS.map(s => ({ h: s.t, text: f && f.snapshot ? (f.snapshot[s.k] || '') : secText(pid, s.k) })); };
const exportText = pid => P(pid).title + '\nPanel summary\n\n' + exportBlocks(pid).map(b => b.h + '\n' + (b.text || '(empty)')).join('\n\n') + '\n';
const fname = pid => ((P(pid).title || 'proposal').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-').slice(0, 60) || 'proposal') + '-panel-summary';
const exportBtns = pid => btn('dl-docx', 'Download Word', { id: pid }) + btn('dl-txt', 'Download text', { id: pid }) + btn('copy', 'Copy text', { id: pid });

function suggestionsFor(pid, k) {
  const list = Object.entries(S.sugg).filter(e => e[1].pid === pid && e[1].sec === k && e[1].status === 'pending').sort((a, b) => a[1].at - b[1].at);
  if (!list.length) return '';
  const cur = secText(pid, k), curRev = secRev(pid, k), canR = canEditSec(pid);
  return `<div class="suggs"><h4>Suggested edits (${list.length})</h4>` + list.map(e => {
    const id = e[0], s = e[1], stale = s.baseRev !== curRev && cur !== s.baseText;
    let info = '';
    if (stale) { const m = L.merge3(s.baseText, cur, s.newText); info = m.conflict ? chip('Overlaps newer edits', 'warn') : chip('Merges cleanly into the current text', 'info'); }
    return `<article class="sugg"><div class="smeta"><strong>${esc(nm(s.by))}</strong><span class="muted">${esc(fmt(s.at))}</span>${info}</div>` +
      (s.note ? `<p class="note">${esc(s.note)}</p>` : '') + `<div class="diff prose">${L.diffHtml(s.baseText, s.newText)}</div>` +
      `<div class="actions">${canR ? btn('accept', 'Accept', { id, kind: 'primary' }) + btn('reject', 'Reject', { id }) : ''}` +
      `${s.by === S.me.id && !fin(pid) && open_() ? btn('withdraw', 'Withdraw', { id }) : ''}</div></article>`;
  }).join('') + `</div>`;
}

function secBlock(pid, s) {
  const k = s.k, txt = secText(pid, k), rev = secRev(pid, k);
  const ed = S.editing && S.editing.pid === pid && S.editing.sec === k ? S.editing : null;
  let body;
  if (ed) {
    const key = 'ed:' + pid + ':' + k;
    const v = S.drafts[key] != null ? S.drafts[key] : (ed.mode === 'suggest' ? ed.baseText : txt);
    body = ta(key, v, 10, `aria-label="${esc(s.t)}"`) +
      (ed.mode === 'suggest' ? `<label for="nt-${k}">Note for the scribe (optional)</label><input id="nt-${k}" data-draft="note:${esc(pid)}:${k}" value="${esc(S.drafts['note:' + pid + ':' + k] || '')}">` : '') +
      `<div class="actions">${btn(ed.mode === 'suggest' ? 'send-sugg' : 'save-sec', ed.mode === 'suggest' ? 'Send suggestion' : 'Save version', { kind: 'primary' })}${btn('cancel-edit', 'Cancel')}</div>`;
  } else {
    body = `<div class="prose">${txt ? esc(txt) : '<span class="muted">Nothing written yet.</span>'}</div><div class="actions">` +
      (canEditSec(pid) ? btn('edit-sec', txt ? 'Edit' : 'Write', { id: k }) : '') +
      (canSuggest(pid) ? btn('suggest', 'Suggest an edit', { id: k }) : '') + `</div>`;
  }
  return `<section class="sec"><div class="sechead"><h3>${s.t}</h3>${rev ? chip('Version ' + rev) : ''}</div>${body}${suggestionsFor(pid, k)}</section>`;
}

function tabSummary(pid) {
  const f = fin(pid);
  if (!S.admin && !assigned(pid)) {
    let h = `<div class="bar">${chip('Finalized ' + fmt(f.at), 'ok')}${exportBtns(pid)}</div>`;
    BLOCKS.forEach(s => { const t = (f.snapshot && f.snapshot[s.k]) || ''; h += `<section class="sec"><h3>${s.t}</h3><div class="prose">${t ? esc(t) : '<span class="muted">Nothing written.</span>'}</div></section>`; });
    return h;
  }
  let h = '';
  if (!f && !S.admin && phase() !== 'panel') h += notice('', phase() === 'done' ? 'This stage is closed.' : 'The panel stage hasn\u2019t opened yet. The summary becomes editable when your instructor opens it.');
  h += `<div class="bar">${f ? chip('Finalized ' + fmt(f.at) + ' by ' + nm(f.by), 'ok') : chip('Draft', 'warn')}`;
  if (!f && canEditSec(pid)) h += btn('finalize', 'Finalize summary', { id: pid, kind: 'primary', confirm: true, confirmLabel: 'Click again to finalize' });
  if (f && S.admin && open_()) h += btn('reopen', 'Reopen', { id: pid, confirm: true, confirmLabel: 'Click again to reopen' });
  h += exportBtns(pid) + `</div>`;
  const pend = Object.values(S.sugg).filter(x => x.pid === pid && x.status === 'pending').length;
  if (!f && pend && (S.admin || isScribe(pid))) h += `<p class="meta">${pend} suggested edit${pend === 1 ? '' : 's'} waiting. Finalizing leaves them unapplied.</p>`;
  if (isScribe(pid)) h += `<p class="meta">You are the scribe for this proposal. You edit the summary directly and accept or reject suggestions.</p>`;
  else if (!S.admin && !f) h += `<p class="meta">Choose \u201cSuggest an edit\u201d on a section. Your change shows as tracked changes for the scribe to accept or reject.</p>`;
  BLOCKS.forEach(s => { h += secBlock(pid, s); });
  return h;
}

function tabHistory(pid) {
  return BLOCKS.map(s => {
    const revs = Object.values(S.prevs).filter(r => r.pid === pid && r.sec === s.k).sort((a, b) => a.rev - b.rev || a.at - b.at);
    const out = Object.values(S.sugg).filter(x => x.pid === pid && x.sec === s.k && (x.status === 'rejected' || x.status === 'withdrawn'));
    const ev = [];
    revs.forEach((r, i) => ev.push({ at: r.at, html: `<article class="hist"><div class="smeta"><strong>Version ${esc(r.rev)}</strong><span>${esc(nm(r.by))}${r.how === 'accepted' ? ', accepted a suggestion from ' + esc(nm(r.from)) : ''}</span><span class="muted">${esc(fmt(r.at))}</span></div><div class="diff prose">${L.diffHtml(i ? revs[i - 1].text : '', r.text)}</div></article>` }));
    out.forEach(x => ev.push({ at: x.resolvedAt || x.at, html: `<article class="hist"><div class="smeta"><strong>Suggestion by ${esc(nm(x.by))}</strong><span>${x.status === 'rejected' ? 'rejected by ' + esc(nm(x.resolvedBy)) : 'withdrawn'}</span><span class="muted">${esc(fmt(x.resolvedAt || x.at))}</span></div><div class="diff prose">${L.diffHtml(x.baseText, x.newText)}</div></article>` }));
    ev.sort((a, b) => b.at - a.at);
    return `<section class="sec"><h3>${s.t}</h3>${ev.length ? ev.map(e => e.html).join('') : '<p class="muted">No changes yet.</p>'}</section>`;
  }).join('');
}

function viewAdmin() {
  const students = Object.entries(S.roster).map(e => ({ uid: e[0], display: String(e[1].display || ''), team: String(e[1].team || '') })).sort((a, b) => a.display.localeCompare(b.display));
  const props = Object.values(S.props).sort(byTitle);
  const ph = PHASES.find(p => p.k === phase()) || PHASES[0];
  let h = `<section><h2>Stage</h2><div class="seg">` + PHASES.map(p => `<button type="button" class="segbtn ${p.k === phase() ? 'on' : ''}" data-act="set-phase" data-id="${p.k}">${p.t}</button>`).join('') + `</div><p class="meta">${esc(ph.d)}</p></section>`;
  if (!students.length) h += notice('', window.PanelHost ? 'No students yet. On the server, run: python3 server.py import-users students.csv' : 'Nobody has joined yet. In the Share menu, give your students Contributor access (Viewers can\u2019t write), then ask them to open this page and join.');

  h += `<section><h2>Proposals and reviewers</h2><div class="bar"><label class="inline">Reviewers per proposal <input class="num" type="number" min="1" max="8" value="${kPer()}" data-chg="set-k"></label>` +
    btn('auto-missing', 'Assign proposals without reviewers', { kind: 'primary' }) + btn('auto-all', 'Reassign all', { confirm: true, confirmLabel: 'Replace assignments with no reviews yet?' }) + `</div>`;
  if (!props.length) h += `<p class="muted">No proposals submitted yet.</p>`;
  props.forEach(p => {
    const pid = p.pid, a = A(pid), t = teamOf(p.authorUid);
    const elig = students.filter(s => s.uid !== p.authorUid && !(s.team && s.team === t) && !a.reviewers.includes(s.uid));
    const done = a.reviewers.filter(u => subOf(u, pid)).length;
    h += `<article class="adm"><div class="admhead"><div><div class="title">${esc(p.title)}</div><div class="meta">By ${esc(nm(p.authorUid))}${t ? ', team ' + esc(t) : ''}</div></div>${btn('open', 'Open', { id: pid })}</div>` +
      `<div class="chips">` + (a.reviewers.map(u => `<span class="chip info">${esc(nm(u))}${a.scribe === u ? ' (scribe)' : ''}<button type="button" class="x" data-act="rm-rev" data-id="${esc(pid)}" data-x="${esc(u)}" aria-label="Remove ${esc(nm(u))}">\u00d7</button></span>`).join('') || '<span class="muted">No reviewers yet.</span>') + `</div>` +
      `<div class="bar"><label class="inline">Add reviewer <select data-chg="add-rev" data-id="${esc(pid)}"><option value="">Choose a student</option>${elig.map(s => `<option value="${esc(s.uid)}">${esc(s.display)}</option>`).join('')}</select></label>` +
      (a.reviewers.length ? `<label class="inline">Scribe <select data-chg="set-scribe" data-id="${esc(pid)}">${a.reviewers.map(u => `<option value="${esc(u)}" ${a.scribe === u ? 'selected' : ''}>${esc(nm(u))}</option>`).join('')}</select></label>` : '') +
      `<span class="meta">Reviews in: ${done} of ${a.reviewers.length}</span>${fin(pid) ? chip('Summary final', 'ok') : ''}</div></article>`;
  });
  const missing = students.filter(s => !teamHasSummary(s.uid));
  if (missing.length && props.length) h += `<p class="meta">No summary yet from: ${esc(missing.map(s => s.display).join(', '))}</p>`;
  h += `</section><section><h2>Class roster</h2><p class="meta">Give students on the same team the same team label. Reviewers are never chosen from the author\u2019s own team.</p>`;
  students.forEach(s => {
    h += `<div class="row"><div class="grow"><div class="title">${esc(s.display)}</div></div>` +
      `<label class="inline">Team <input data-chg="set-team" data-id="${esc(s.uid)}" value="${esc(s.team)}" style="width:110px"></label>` +
      `<div class="tags">${S.props[s.uid] ? chip('Summary in', 'ok') : teamHasSummary(s.uid) ? chip('Team summary in', 'ok') : chip('No summary', 'warn')}</div>` +
      btn('remove-student', 'Remove', { id: s.uid, confirm: true, confirmLabel: window.PanelHost ? 'Delete this account?' : 'Remove from class?' }) + `</div>`;
  });
  return h + `</section>`;
}

function viewAccount() {
  return back(S.admin ? 'admin' : 'home') + `<section class="card"><h2>Account</h2><p class="meta">Signed in as ${esc(S.me.email || myName())}.</p>` +
    `<label for="pw0">Current password</label><input id="pw0" type="password" autocomplete="current-password">` +
    `<label for="pw1">New password (at least 10 characters)</label><input id="pw1" type="password" autocomplete="new-password">` +
    `<div class="actions">${btn('change-pw', 'Change password', { kind: 'primary' })}${btn('signout', 'Sign out')}</div></section>`;
}

/* ---------- render + scheduling ---------- */
function paint() {
  S.pending = false;
  if (!S.ready) { $app.innerHTML = `<div class="wrap"><header class="top"><div class="brand"><h1>Panel Review</h1></div></header><p class="muted">${esc(S.err || 'Loading\u2026')}</p></div>`; return; }
  let body = '';
  try {
    const n = S.view.name;
    body = n === 'admin' ? viewAdmin() : n === 'submit' ? viewSubmit() : n === 'ws' ? viewWs() : n === 'account' ? viewAccount() : viewHome();
  } catch (e) { console.error(e); body = notice('warn', 'This page hit an error while drawing: ' + esc(e.message)); }
  $app.innerHTML = `<div class="wrap">${top()}${body}</div>`;
}
let pdown = false;
function blocked() {
  const a = document.activeElement;
  return pdown || !!(a && $app.contains(a) && (a.tagName === 'TEXTAREA' || (a.tagName === 'INPUT' && a.type !== 'checkbox')));
}
let raf = 0;
function sched() {
  if (blocked()) { S.pending = true; return; }
  if (raf) return;
  raf = requestAnimationFrame(() => { raf = 0; if (blocked()) { S.pending = true; return; } paint(); });
}
function flush() { if (S.pending && !blocked()) paint(); }
function go(name, pid) {
  flushDrafts();
  S.view = { name, pid: pid || null, tab: name === 'ws' ? defaultTab(pid) : null };
  S.editing = null; S.armed = null; paint(); window.scrollTo(0, 0);
}
function updateCount() {
  const el = document.getElementById('count'); if (!el) return;
  let n = 0; BLOCKS.forEach(b => { n += (S.drafts['p:' + b.k] != null ? S.drafts['p:' + b.k] : ((S.props[S.me.id] || {})[b.k] || '')).length; });
  el.textContent = n.toLocaleString() + ' characters';
}

/* ---------- review draft autosave ---------- */
const dsT = new Map();
function setSaved(t) { const el = document.getElementById('saved'); if (el) el.textContent = t; }
function draftSoon(pid) { clearTimeout(dsT.get(pid)); setSaved('Saving\u2026'); dsT.set(pid, setTimeout(() => { dsT.delete(pid); saveDraft(pid); }, 1200)); }
function flushDrafts() { dsT.forEach((t, pid) => { clearTimeout(t); saveDraft(pid); }); dsT.clear(); }
async function saveDraft(pid) {
  if (subOf(S.me.id, pid)) return;
  const ok = await put('data/users/' + S.me.id, 'rev-' + pid, { pid, f: collectF(pid), updatedAt: Date.now() });
  setSaved(ok ? 'Draft saved' : 'Could not save the draft');
}
const clearDrafts = prefix => Object.keys(S.drafts).forEach(k => { if (k.startsWith(prefix)) delete S.drafts[k]; });

/* ---------- actions ---------- */
async function copyText(t) {
  try { await navigator.clipboard.writeText(t); return true; } catch (_) { /* fall through */ }
  try { const x = document.createElement('textarea'); x.value = t; x.style.cssText = 'position:fixed;opacity:0;top:0'; document.body.appendChild(x); x.select(); const ok = document.execCommand('copy'); x.remove(); return ok; } catch (_) { return false; }
}
async function saveFile(name, data) {
  if (!S.dl) { toast('Downloads aren\u2019t available here. Use Copy text instead.'); return; }
  try { await S.dl.save({ filename: name, data }); }
  catch (e) {
    if (e && e.code === 'declined') return;
    toast(e && e.code === 'extension_not_enabled' ? 'Word downloads are turned off here. Use Download text or Copy text.' : 'Could not save the file.');
  }
}
async function runAssign(all) {
  const students = Object.entries(S.roster).map(e => ({ uid: e[0], team: e[1].team || '' }));
  const props = Object.values(S.props).map(p => ({ pid: p.pid, authorUid: p.authorUid, team: teamOf(p.authorUid) }));
  const reviewed = pid => A(pid).reviewers.some(u => subOf(u, pid));
  const todo = all ? props.filter(p => !reviewed(p.pid)) : props.filter(p => !A(p.pid).reviewers.length);
  const kept = all ? props.length - todo.length : 0;
  const keptNote = kept ? ` Kept ${kept} proposal${kept === 1 ? '' : 's'} that already ha${kept === 1 ? 's' : 've'} submitted reviews.` : '';
  if (!todo.length) { toast(all ? 'Nothing reassigned: every proposal already has submitted reviews.' : 'Every proposal already has reviewers.'); return; }
  const keep = props.filter(p => !todo.includes(p)).map(p => A(p.pid));
  const r = L.autoAssign(students, todo, kPer(), { keep });
  for (const p of todo) {
    const a = r.assign[p.pid];
    if (!(await put('assignments', p.pid, { pid: p.pid, reviewers: a.reviewers, scribe: a.scribe }))) return;
  }
  toast((r.short.length ? `Assigned. ${r.short.length} proposal${r.short.length === 1 ? '' : 's'} got fewer than ${kPer()} reviewers because there aren\u2019t enough eligible students.` : 'Reviewers assigned.') + keptNote);
}
async function applyText(pid, sec, text, extra) {
  const rev = secRev(pid, sec) + 1, now = Date.now();
  const ok = await put('psections', pid + '__' + sec, { pid, sec, text, rev, by: S.me.id, at: now });
  if (ok) await put('prevs', nid(), Object.assign({ pid, sec, rev, text, by: S.me.id, at: now, how: 'edit' }, extra || {}));
  return ok;
}

const H = {
  go: id => go(id),
  account: () => go('account'),
  signout: () => { if (window.PanelHost) window.PanelHost.signOut(); },
  'change-pw': async () => {
    const a = document.getElementById('pw0'), b = document.getElementById('pw1');
    if (!a || !b || !window.PanelHost) return;
    if (b.value.length < 10) { toast('Use at least 10 characters for the new password.'); return; }
    try { await window.PanelHost.changePassword(a.value, b.value); a.value = ''; b.value = ''; toast('Password changed.'); }
    catch (e) { toast((e && e.hostMessage) || 'Could not change the password.'); }
  },
  open: id => go('ws', id),
  tab: id => { flushDrafts(); S.view.tab = id; S.editing = null; S.armed = null; paint(); },

  join: async () => {
    const name = (S.drafts['join:name'] != null ? S.drafts['join:name'] : S.me.name).trim();
    if (!name) { toast('Enter a name first.'); return; }
    if (await put('roster', S.me.id, { uid: S.me.id, display: name, team: '', joinedAt: Date.now() })) { delete S.drafts['join:name']; toast('You\u2019re in.'); }
  },

  'save-prop': async () => {
    const old = S.props[S.me.id] || {};
    const g = k => String(S.drafts['p:' + k] != null ? S.drafts['p:' + k] : (old[k] || '')).trim();
    if (!g('title')) { toast('Add a title first.'); return; }
    const ok = await put('proposals', S.me.id, { pid: S.me.id, authorUid: S.me.id, title: g('title'), overview: g('overview'), merit: g('merit'), impact: g('impact'), createdAt: old.createdAt || Date.now(), updatedAt: Date.now() });
    if (ok) { clearDrafts('p:'); toast('Saved.'); go('home'); }
  },

  'submit-review': async pid => {
    const f = collectF(pid), miss = [];
    BLOCKS.forEach(b => { if (!String(f[b.k]).trim()) miss.push(b.t); });
    if (!f.rating) miss.push('a rating');
    if (miss.length) { toast('Still needed: ' + miss.join(', ') + '.'); return; }
    const prev = subOf(S.me.id, pid), now = Date.now();
    const body = { uid: S.me.id, items: { [pid]: { f, submittedAt: prev ? prev.submittedAt : now, updatedAt: now } } };
    if (await put('reviews', S.me.id, body, !!S.revs[S.me.id])) {
      clearTimeout(dsT.get(pid)); dsT.delete(pid); clearDrafts('rf:' + pid + ':');
      drop('data/users/' + S.me.id, 'rev-' + pid);
      toast(prev ? 'Review updated.' : 'Review submitted. You can now read the other reviews on this panel.');
    }
  },

  'edit-sec': k => { const pid = S.view.pid; S.editing = { pid, sec: k, mode: 'edit', baseRev: secRev(pid, k) }; paint(); },
  suggest: k => { const pid = S.view.pid; S.editing = { pid, sec: k, mode: 'suggest', baseRev: secRev(pid, k), baseText: secText(pid, k) }; paint(); },
  'cancel-edit': () => { if (S.editing) { clearDrafts('ed:' + S.editing.pid + ':' + S.editing.sec); clearDrafts('note:' + S.editing.pid + ':' + S.editing.sec); } S.editing = null; paint(); },

  'save-sec': async () => {
    const e = S.editing; if (!e) return;
    const key = 'ed:' + e.pid + ':' + e.sec, cur = secText(e.pid, e.sec);
    const text = String(S.drafts[key] != null ? S.drafts[key] : cur).replace(/\s+$/, '');
    if (text === cur) { H['cancel-edit'](); return; }
    if (secRev(e.pid, e.sec) !== e.baseRev && !e.overwrite) { e.overwrite = true; toast('Someone saved this section while you were editing. Save again to replace their version, or cancel and read it first.'); return; }
    if (await applyText(e.pid, e.sec, text)) { clearDrafts(key); S.editing = null; toast('Version saved.'); paint(); }
  },

  'send-sugg': async () => {
    const e = S.editing; if (!e) return;
    const key = 'ed:' + e.pid + ':' + e.sec;
    const newText = String(S.drafts[key] != null ? S.drafts[key] : e.baseText).replace(/\s+$/, '');
    if (newText === e.baseText) { toast('You haven\u2019t changed anything yet.'); return; }
    const note = String(S.drafts['note:' + e.pid + ':' + e.sec] || '').trim();
    if (await put('suggestions', nid(), { pid: e.pid, sec: e.sec, baseRev: e.baseRev, baseText: e.baseText, newText, by: S.me.id, at: Date.now(), note, status: 'pending' })) {
      clearDrafts(key); clearDrafts('note:' + e.pid + ':' + e.sec); S.editing = null; toast('Suggestion sent to the scribe.'); paint();
    }
  },

  accept: async id => {
    const s = S.sugg[id]; if (!s || s.status !== 'pending') return;
    const cur = secText(s.pid, s.sec); let text;
    if (s.baseRev === secRev(s.pid, s.sec) || cur === s.baseText) text = s.newText;
    else {
      const m = L.merge3(s.baseText, cur, s.newText);
      if (m.conflict) { toast('This suggestion overlaps edits made after it was written, so it can\u2019t be applied automatically. Edit the section by hand or reject it.'); return; }
      text = m.text;
    }
    if (await applyText(s.pid, s.sec, text, { how: 'accepted', from: s.by, sid: id })) {
      await put('suggestions', id, { status: 'accepted', resolvedBy: S.me.id, resolvedAt: Date.now() }, true);
      toast('Suggestion accepted.');
    }
  },
  reject: async id => { if (await put('suggestions', id, { status: 'rejected', resolvedBy: S.me.id, resolvedAt: Date.now() }, true)) toast('Suggestion rejected.'); },
  withdraw: async id => { if (await put('suggestions', id, { status: 'withdrawn', resolvedBy: S.me.id, resolvedAt: Date.now() }, true)) toast('Suggestion withdrawn.'); },

  finalize: async pid => {
    const snapshot = {}; BLOCKS.forEach(s => { snapshot[s.k] = secText(pid, s.k); });
    if (await put('pfinal', pid, { pid, finalized: true, by: S.me.id, at: Date.now(), snapshot })) toast('Summary finalized.');
  },
  reopen: async pid => { if (await put('pfinal', pid, { pid, finalized: false, by: S.me.id, at: Date.now() })) toast('Summary reopened.'); },

  'dl-docx': pid => saveFile(fname(pid) + '.docx', new Blob([L.makeDocx(P(pid).title + ': panel summary', exportBlocks(pid))], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' })),
  'dl-txt': pid => saveFile(fname(pid) + '.txt', exportText(pid)),
  copy: async pid => toast((await copyText(exportText(pid))) ? 'Copied.' : 'Couldn\u2019t copy. Use Download text.'),

  'set-phase': id => put('config', 'main', Object.assign({}, S.cfg.main || {}, { phase: id, updatedAt: Date.now() })),
  'auto-missing': () => runAssign(false),
  'auto-all': () => runAssign(true),
  'rm-rev': (id, x) => { const a = A(id), reviewers = a.reviewers.filter(u => u !== x); return put('assignments', id, { pid: id, reviewers, scribe: a.scribe === x ? (reviewers[0] || null) : a.scribe }); },
  'remove-student': id => drop('roster', id)
};
const CH = {
  'add-rev': (id, v) => { if (!v) return; const a = A(id); if (a.reviewers.includes(v)) return; return put('assignments', id, { pid: id, reviewers: a.reviewers.concat([v]), scribe: a.scribe || v }); },
  'set-scribe': (id, v) => { const a = A(id); return put('assignments', id, { pid: id, reviewers: a.reviewers, scribe: v }); },
  'set-team': (id, v) => put('roster', id, { team: String(v).trim() }, true),
  'set-k': (id, v) => { const n = Math.max(1, Math.min(8, parseInt(v, 10) || 3)); return put('config', 'main', Object.assign({}, S.cfg.main || {}, { k: n })); }
};

/* ---------- events ---------- */
let armT = null;
$app.addEventListener('click', e => {
  const el = e.target.closest('[data-act]'); if (!el || el.disabled) return;
  const act = el.dataset.act, id = el.dataset.id, x = el.dataset.x;
  if (el.dataset.confirm) {
    const key = act + '|' + (id || '');
    if (S.armed !== key) { S.armed = key; clearTimeout(armT); armT = setTimeout(() => { S.armed = null; paint(); }, 4000); paint(); return; }
    S.armed = null; clearTimeout(armT);
  }
  if (H[act]) H[act](id, x, el);
});
$app.addEventListener('input', e => {
  const t = e.target, key = t.dataset && t.dataset.draft; if (!key) return;
  S.drafts[key] = t.value;
  if (t.dataset.rf && !subOf(S.me.id, t.dataset.pid)) draftSoon(t.dataset.pid);
  if (key.startsWith('p:')) updateCount();
});
$app.addEventListener('change', e => {
  const t = e.target, c = t.dataset && t.dataset.chg; if (!c || !CH[c]) return;
  CH[c](t.dataset.id, t.value, t);
});
document.addEventListener('pointerdown', () => { pdown = true; }, true);
const up = () => setTimeout(() => { pdown = false; flush(); }, 250);
document.addEventListener('pointerup', up, true);
document.addEventListener('pointercancel', up, true);
document.addEventListener('focusout', () => setTimeout(flush, 300));
document.addEventListener('visibilitychange', () => { if (document.hidden) flushDrafts(); });

/* ---------- start ---------- */
const firstLoad = new Set();
let watchCount = 0;
function firstDone(col) {
  if (S.ready) return false;
  firstLoad.add(col);
  if (firstLoad.size >= watchCount) { S.ready = true; paint(); return true; }
  return false;
}
function watch(col, key) {
  S.db.collection(col).onSnapshot(snap => {
    const m = {}; snap.docs.forEach(d => { m[d.id] = d.data(); }); S[key] = m;
    if (!firstDone(col)) sched();
  }, e => { console.error('watch', col, e); S.err2 = col; if (!firstDone(col)) sched(); });
}
async function init() {
  paint();
  const C = window.claude;
  if (!C || !C.use) { S.err = 'Open this page from its claude.ai link while signed in.'; paint(); return; }
  try {
    const caps = await Promise.all([C.use('db'), C.use('user'), C.use('downloads')]);
    S.db = caps[0]; S.user = caps[1]; S.dl = caps[2];
    if (!S.db) { S.err = 'This page keeps its data in claude.ai. Open it from its claude.ai link while signed in.'; paint(); return; }
    if (S.user) {
      S.me = await S.user.me();
      S.admin = (await S.user.canEdit()) || (await S.user.isOwner());
      S.canWrite = await S.user.can('data.write');
    }
    if (!S.me || !S.me.id) { S.err = 'You need to be signed in to claude.ai to use this page.'; paint(); return; }
    const feeds = [['config', 'cfg'], ['roster', 'roster'], ['proposals', 'props'], ['assignments', 'asg'], ['reviews', 'revs'],
      ['psections', 'secs'], ['prevs', 'prevs'], ['suggestions', 'sugg'], ['pfinal', 'fin'], ['data/users/' + S.me.id, 'mine']];
    watchCount = feeds.length;
    S.view = { name: S.admin ? 'admin' : 'home', pid: null, tab: null };
    feeds.forEach(p => watch(p[0], p[1]));
    setTimeout(() => { if (!S.ready) { S.ready = true; paint(); } }, 8000);
  } catch (e) { S.err = 'Could not start: ' + ((e && e.message) || e); paint(); }
}
init();
})();
