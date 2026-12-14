// Panel Review demo. Runs the real page (app.js and logic.js, unchanged) with a made-up class and
// no server. It offers the same small "claude" interface as static/shim.js and applies the same
// read and write rules as server.py (visible_state and authorize), so each person sees and can do
// what they could in class. Everything stays in this browser (localStorage). Nothing is sent anywhere.
(function () {
  'use strict';
  const KEY = 'panelReviewDemo:v1', WHO = 'panelReviewDemo:who';
  const COLLECTIONS = new Set(['config', 'roster', 'proposals', 'assignments', 'reviews', 'psections', 'prevs', 'suggestions', 'pfinal']);
  const ID_RE = /^[A-Za-z0-9_\-.~:@+]{1,200}$/;
  const DRAFT_RE = /^data\/users\/([A-Za-z0-9_\-.~:@+]{1,200})$/;
  const MAX_DOC = 256 * 1024, MAX_DRAFTS = 300;
  const PHASES = ['submit', 'review', 'panel', 'done'];

  /* ---------------------------------------------------------------- the made-up class */
  // hint(D) is the "Try" line under the demo bar. It follows the demo's current state.
  const fayFinal = D => !!((D.pfinal || {}).u_fay || {}).finalized;
  const PEOPLE = [
    { id: 'u_prof', key: 'prof', name: 'Dr. Alex Morgan', email: 'instructor@example.edu', role: 'admin',
      hint: () => 'You see every proposal, review and panel summary. Try the Stage buttons, or open a proposal to see its panel.' },
    { id: 'u_ana', key: 'ana', name: 'Ana Silva', email: 'ana.silva@example.edu', role: 'student',
      hint: D => 'Try: Read feedback on Ana’s own proposal. Then open Fay Wu’s proposal, where Ana is the scribe' +
        (fayFinal(D) ? ' and has finalized the panel summary.'
          : Object.values(D.suggestions || {}).some(x => x.pid === 'u_fay' && x.status === 'pending') ? ' and Ben has suggested an edit.' : '.') },
    { id: 'u_ben', key: 'ben', name: 'Ben Okoye', email: 'ben.okoye@example.edu', role: 'student',
      hint: () => 'Try: open Ana Silva’s proposal, where Ben was the scribe and finalized the summary, or Fay Wu’s, where Ben suggested an edit.' },
    { id: 'u_chen', key: 'chen', name: 'Chen Li', email: 'chen.li@example.edu', role: 'student',
      hint: () => 'Try: open Ana Silva’s proposal and its History tab. The scribe accepted one of Chen’s suggestions and rejected another.' },
    { id: 'u_dara', key: 'dara', name: 'Dara Nash', email: 'dara.nash@example.edu', role: 'student',
      hint: D => ((((D.reviews || {}).u_dara || {}).items || {}).u_ben)
        ? 'Try: open Ben Okoye’s proposal. Now that Dara has submitted a review, the other review on that panel is visible.'
        : 'Try: open Ben Okoye’s proposal. Dara hasn’t submitted a review there yet, so the other review stays hidden.' },
    { id: 'u_eli', key: 'eli', name: 'Eli Ross', email: 'eli.ross@example.edu', role: 'student',
      hint: () => 'Try: open Chen Li’s or Dara Nash’s proposal and read the panel reviews.' },
    { id: 'u_fay', key: 'fay', name: 'Fay Wu', email: 'fay.wu@example.edu', role: 'student',
      hint: D => fayFinal(D)
        ? 'Try: Read feedback. Fay sees the panel summary and the reviews, without reviewer names.'
        : 'Fay’s own proposal is still with its panel, so its reviews and summary stay hidden until the scribe finalizes them.' }
  ];
  const person = id => PEOPLE.find(p => p.id === id || p.key === id) || null;

  const PROPOSALS = {
    u_ana: {
      title: 'Gecko-inspired adhesives that let go on command',
      overview: 'Geckos stick to walls with millions of tiny hairs and let go in milliseconds by changing the angle of their toes. Synthetic gecko adhesives grip well but release poorly, which limits their use in robot grippers and medical tape. This project will make soft micro-pillar adhesives whose tips change shape when warmed by a few degrees, so a surface can switch between holding and releasing without peeling. We will test grip strength, release force and wear over 1,000 cycles.',
      merit: 'The work will show how tip shape and stiffness together set the balance between adhesion and release, a question current models treat separately. Measurements across a range of pillar sizes will test a simple scaling rule we propose for switchable contact.',
      impact: 'Reusable, gentle adhesives could replace medical tapes that tear fragile skin in older adults and newborns. Undergraduates from a local community college will build and test samples in a summer program.'
    },
    u_ben: {
      title: 'Shark-skin textures to slow biofilm growth in water pipes',
      overview: 'Biofilms inside water pipes shelter harmful bacteria and are hard to remove with disinfectants alone. Shark skin is covered with tiny ribbed scales that make it hard for organisms to settle. We will print shark-skin-like textures inside pipe liners and measure how much biofilm grows on them under realistic flow, compared with smooth liners.',
      merit: 'We will connect texture size to the flow near the wall and to where bacteria first attach, which explains when a texture helps and when it does not. The study tests whether one texture can work across the range of flow speeds found in building plumbing.',
      impact: 'Cleaner pipes would lower infection risk in hospitals and older buildings. Results will be shared with the city water department, and we will develop a hands-on module for a high school chemistry class.'
    },
    u_chen: {
      title: 'Spider-silk-like fibers spun from bacterial proteins',
      overview: 'Spider silk is stronger than steel by weight and fully biodegradable, but spiders cannot be farmed. Bacteria can make silk-like proteins, yet fibers spun from them are much weaker than natural silk. This project will test whether copying the gradual drying and stretching inside a spider’s spinning duct can raise fiber strength, using a small spinning device with controlled humidity and draw speed.',
      merit: 'The project will show which steps of spinning set the protein’s internal structure and how that structure controls strength. It will provide the first systematic map of spinning conditions for a single bacterial silk protein.',
      impact: 'Strong, biodegradable fibers could replace some plastic fibers in sutures and fishing lines. Data and the design of the spinning device will be shared openly so other labs can repeat the work.'
    },
    u_dara: {
      title: 'Lotus-leaf coatings that stay clean in seawater',
      overview: 'Lotus leaves stay clean because water beads up and rolls off, carrying dirt away. Coatings that copy this work in fresh water but fail in seawater, where salt and microbes foul them within weeks. We will design rough, water-repelling coatings that also release a slow, harmless lubricant layer, and test them on sensors moored in a harbor for six months.',
      merit: 'The study will separate how much fouling resistance comes from surface roughness and how much from the lubricant layer, and how both age in real seawater. Long field tests are rare in this area and will show which lab tests predict real performance.',
      impact: 'Ocean sensors that stay clean longer would cut maintenance trips and give better data on coastal water quality. Harbor sites will be chosen with a local marine science center, which will host public demonstrations.'
    },
    u_eli: {
      title: 'Octopus-inspired soft grippers for picking ripe fruit',
      overview: 'Ripe fruit such as strawberries bruise easily, so most are still picked by hand. Octopus arms grip delicate objects with suckers that adapt to the surface. We will build a soft gripper with small suction cups that sense contact pressure and test it on strawberries and tomatoes on a farm robot, measuring bruising and picking speed.',
      merit: 'The work will show how sucker size, softness and sensing combine to grip without damage, and it will test a control rule that adjusts suction to each fruit’s firmness.',
      impact: 'Gentle robotic picking could ease labor shortages on small farms and reduce food waste. A local farm will host field trials, and students from an agricultural high school will help with testing.'
    },
    u_fay: {
      title: 'Mussel-inspired glue for repairing wet bone',
      overview: 'Bone fractures with many small fragments are hard to fix with screws and plates, and today’s medical glues do not hold well in wet tissue. Mussels stick to wet rocks using proteins rich in a molecule called DOPA. This project will develop a DOPA-based glue that sets in wet conditions and is slowly replaced by new bone, and test its strength and safety in bone samples.',
      merit: 'The project will show how the amount of DOPA and the glue’s stiffness together control wet adhesion and how the glue breaks down over time. These links are not yet clear for glues meant to stay in the body.',
      impact: 'A glue that holds bone fragments in place could shorten surgeries and improve healing after complex fractures. The team will create an open lab activity on wet adhesion for a summer camp for high school students.'
    }
  };

  // Who reviews whose proposal. The first reviewer is the scribe.
  const PANELS = {
    u_ana: ['u_ben', 'u_chen'], u_ben: ['u_chen', 'u_dara'], u_chen: ['u_dara', 'u_eli'],
    u_dara: ['u_eli', 'u_fay'], u_eli: ['u_fay', 'u_ana'], u_fay: ['u_ana', 'u_ben']
  };

  // Submitted reviews: REVIEWS[reviewer][proposal]. Dara has not reviewed Ben's yet; Ana is still drafting Eli's.
  const REVIEWS = {
    u_ben: {
      u_ana: { rating: 'Very Good',
        overview: 'The proposal aims to make gecko-like adhesives that switch between gripping and releasing with a small change in temperature. A clear, well-scoped idea with a practical goal.',
        merit: 'Strength: the question of how tip shape and stiffness interact is specific and testable. Weakness: it is not clear how the temperature change reaches the tips quickly enough for real use, and 1,000 cycles may be too few to show wear.',
        impact: 'Strength: the medical tape example is concrete and important. Weakness: the community college program needs more detail, such as how many students will take part and how they will be recruited.' },
      u_fay: { rating: 'Good',
        overview: 'A DOPA-based glue for fixing small bone fragments in wet conditions. Good motivation; the testing plan is thin.',
        merit: 'Strength: wet adhesion inside the body is a hard and worthwhile problem. Weakness: the tests use bone samples only, and there is no plan to measure strength over the weeks it takes bone to heal.',
        impact: 'Strength: complex fractures are common and costly. Weakness: outreach is limited to one summer camp.' }
    },
    u_chen: {
      u_ana: { rating: 'Good',
        overview: 'Switchable gecko-inspired adhesives using temperature-sensitive micro-pillars. The goal is clear, but the plan says little about how the pillars will be made.',
        merit: 'Strength: a scaling rule would be useful to others. Weakness: making the pillars is not described, so feasibility is hard to judge, and there is no comparison with existing switchable adhesives.',
        impact: 'Strength: gentle medical adhesives matter for vulnerable patients. Weakness: the path from lab samples to medical use is not discussed.' },
      u_ben: { rating: 'Very Good',
        overview: 'Printed shark-skin textures inside pipe liners to reduce biofilm growth under flow. Practical and well motivated.',
        merit: 'Strength: linking texture size to the flow near the wall is a sound way to explain mixed results in earlier studies. Weakness: the bacteria to be tested are not named, and the length of each flow test is not given.',
        impact: 'Strength: the partnership with the water department is a real path to use. Weakness: the high school module is mentioned but not described.' }
    },
    u_dara: {
      u_chen: { rating: 'Good',
        overview: 'Spinning bacterial silk proteins with controlled drying and stretching to make stronger fibers. Interesting, though the target strength is not stated.',
        merit: 'Strength: a systematic map of spinning conditions would be valuable. Weakness: without a target, it is hard to know what counts as success, and the methods for measuring the protein’s structure are not named.',
        impact: 'Strength: sharing the device design openly is a plus. Weakness: biodegradable sutures need medical testing that is outside this project; the summary should say so.' }
    },
    u_eli: {
      u_chen: { rating: 'Excellent',
        overview: 'A well-defined study of how spinning conditions shape the strength of bacterial silk fibers. Ambitious and clearly reasoned.',
        merit: 'Strength: copying the spider’s duct step by step is a creative, testable approach, and using a single protein keeps the comparison fair. Weakness: minor; add a sentence on what happens if humidity control is less precise than planned.',
        impact: 'Strength: replacing plastic fibers is a meaningful goal, and open hardware helps other labs. Weakness: none significant.' },
      u_dara: { rating: 'Very Good',
        overview: 'Water-repelling coatings with a slow-release lubricant, tested for six months on harbor sensors. The long field test is the main strength.',
        merit: 'Strength: separating roughness from lubricant effects answers a real open question. Weakness: the summary does not say how many coatings or sites will be tested, which matters for drawing conclusions.',
        impact: 'Strength: better coastal data and fewer maintenance trips are clear benefits. Weakness: the lubricant is called harmless, but there is no plan to check its effect on marine life.' }
    },
    u_fay: {
      u_dara: { rating: 'Good',
        overview: 'Lotus-inspired coatings designed to resist fouling in seawater, with field tests. Promising, but the lab work is vague.',
        merit: 'Strength: real-world testing is rare and valuable. Weakness: the lab tests to be compared with the field results are not described, so that part of the plan is hard to evaluate.',
        impact: 'Strength: public demonstrations with a marine science center reach a wide audience. Weakness: the environmental safety of the lubricant needs a plan.' },
      u_eli: { rating: 'Very Good',
        overview: 'A soft, sensing suction gripper for picking delicate fruit, tested on a farm robot. Clear and practical.',
        merit: 'Strength: adjusting suction to each fruit’s firmness is a smart, testable idea. Weakness: wet or dusty fruit may defeat suction; the summary should say how that will be handled.',
        impact: 'Strength: labor shortages and food waste are real problems for small farms. Weakness: the cost of the gripper compared with hand picking is not mentioned.' }
    },
    u_ana: {
      u_fay: { rating: 'Very Good',
        overview: 'A mussel-inspired glue that sets in wet bone and is slowly replaced by new bone. An important problem with a clear plan.',
        merit: 'Strength: linking DOPA content and stiffness to adhesion and breakdown fills a real gap. Weakness: the summary does not say which safety tests will be done, which matters for anything meant to stay in the body.',
        impact: 'Strength: shorter surgeries and better healing are compelling benefits. Weakness: the summer camp activity is a good idea but needs a sentence on who will run it.' }
    }
  };

  function seed(now) {
    // Made-up times fall on past days during working hours: at(2, 14, 30) is two days ago at 2:30 pm.
    const at = (days, hh, mm) => { const d = new Date(now); d.setDate(d.getDate() - days); d.setHours(hh, mm || 0, 0, 0); return d.getTime(); };
    const D = { config: {}, roster: {}, proposals: {}, assignments: {}, reviews: {}, psections: {}, prevs: {}, suggestions: {}, pfinal: {} };
    D.config.main = { phase: 'panel', k: 2, updatedAt: at(4, 9, 0) };
    PEOPLE.filter(p => p.role === 'student').forEach((p, i) => {
      D.roster[p.id] = { uid: p.id, display: p.name, team: '', joinedAt: at(24, 9, 5 + 3 * i) };
    });
    Object.keys(PROPOSALS).forEach((uid, i) => {
      D.proposals[uid] = Object.assign({ pid: uid, authorUid: uid }, PROPOSALS[uid], { createdAt: at(17, 10 + i, 12), updatedAt: at(14, 11 + i, 40) });
    });
    Object.keys(PANELS).forEach(pid => { D.assignments[pid] = { pid, reviewers: PANELS[pid].slice(), scribe: PANELS[pid][0] }; });
    let n = 0;
    Object.keys(REVIEWS).forEach(ruid => {
      const items = {};
      Object.keys(REVIEWS[ruid]).forEach(pid => {
        const r = REVIEWS[ruid][pid], t = at(9 - Math.floor(n / 2), 10 + 2 * (n % 4), 15 + n++);
        items[pid] = { f: { overview: r.overview, merit: r.merit, impact: r.impact, rating: r.rating }, submittedAt: t, updatedAt: t };
      });
      D.reviews[ruid] = { uid: ruid, items };
    });
    // Ana has started, but not submitted, the review of Eli's proposal. Drafts are private.
    D['data/users/u_ana'] = { 'rev-u_eli': { pid: 'u_eli', updatedAt: at(2, 20, 40), f: {
      overview: 'A soft suction gripper inspired by octopus arms, for picking ripe fruit without bruising it.',
      merit: 'Strength: sensing contact pressure in each cup is a good idea. Weakness: ', impact: '', rating: '' } } };

    // Ana's proposal: the panel (Ben as scribe, with Chen) has finalized its summary.
    const A = 'u_ana', sec = (pid, s, text, rev, by, at) => { D.psections[pid + '__' + s] = { pid, sec: s, text, rev, by, at }; };
    const ver = (id, o) => { D.prevs[id] = o; };
    const a1 = 'The proposal aims to make gecko-inspired adhesives that switch between gripping and releasing when warmed slightly. Reviewers found the goal clear and practical.';
    const a2 = 'The proposal aims to make gecko-inspired adhesives that switch between gripping and releasing when warmed by a few degrees. The panel found the goal clear and well scoped, with practical uses in robotics and medicine. Ratings: Very Good, Good.';
    const m1 = 'Strengths: the question of how tip shape and stiffness interact is specific and testable, and a scaling rule would be useful to others. Weaknesses: the summary does not explain how the pillars will be made or how quickly the tips can be warmed, which makes feasibility hard to judge. A comparison with existing switchable adhesives is missing.';
    const i1 = 'Strengths: gentle adhesives for fragile skin are an important medical need. Weaknesses: the outreach program needs more detail.';
    const i2 = 'Strengths: gentle, reusable adhesives for fragile skin are an important medical need. Weaknesses: the community college program needs more detail, such as how many students will take part and how they will be recruited, and the path from lab samples to medical use is not discussed.';
    ver('ana-o1', { pid: A, sec: 'overview', rev: 1, text: a1, by: 'u_ben', at: at(3, 14, 10), how: 'edit' });
    ver('ana-m1', { pid: A, sec: 'merit', rev: 1, text: m1, by: 'u_ben', at: at(3, 14, 25), how: 'edit' });
    ver('ana-i1', { pid: A, sec: 'impact', rev: 1, text: i1, by: 'u_ben', at: at(3, 14, 38), how: 'edit' });
    D.suggestions['ana-s1'] = { pid: A, sec: 'impact', baseRev: 1, baseText: i1, newText: i2, by: 'u_chen', at: at(3, 19, 5),
      note: 'Brings in the points both reviews made about Broader Impacts.', status: 'accepted', resolvedBy: 'u_ben', resolvedAt: at(2, 11, 20) };
    ver('ana-i2', { pid: A, sec: 'impact', rev: 2, text: i2, by: 'u_ben', at: at(2, 11, 20), how: 'accepted', from: 'u_chen', sid: 'ana-s1' });
    D.suggestions['ana-s2'] = { pid: A, sec: 'merit', baseRev: 1, baseText: m1,
      newText: m1.replace('A comparison with existing switchable adhesives is missing.', 'A comparison with existing switchable adhesives is missing, and the 1,000-cycle test is far too short.'),
      by: 'u_chen', at: at(3, 19, 40), note: 'Stronger point about the wear test.', status: 'rejected', resolvedBy: 'u_ben', resolvedAt: at(2, 11, 35) };
    ver('ana-o2', { pid: A, sec: 'overview', rev: 2, text: a2, by: 'u_ben', at: at(2, 11, 50), how: 'edit' });
    sec(A, 'overview', a2, 2, 'u_ben', at(2, 11, 50)); sec(A, 'merit', m1, 1, 'u_ben', at(3, 14, 25)); sec(A, 'impact', i2, 2, 'u_ben', at(2, 11, 20));
    D.pfinal[A] = { pid: A, finalized: true, by: 'u_ben', at: at(2, 16, 30), snapshot: { overview: a2, merit: m1, impact: i2 } };

    // Fay's proposal: the panel is at work. Ana is the scribe; Ben has suggested an edit.
    const F = 'u_fay';
    const f1 = 'The proposal will develop a mussel-inspired glue that sets in wet bone and is slowly replaced by new bone. The panel agreed the problem is important and the plan is clear.';
    const g1 = 'Strengths: linking DOPA content and stiffness to adhesion and breakdown fills a real gap. Weaknesses: the safety tests are not described.';
    ver('fay-o1', { pid: F, sec: 'overview', rev: 1, text: f1, by: 'u_ana', at: at(1, 13, 20), how: 'edit' });
    ver('fay-m1', { pid: F, sec: 'merit', rev: 1, text: g1, by: 'u_ana', at: at(1, 13, 32), how: 'edit' });
    sec(F, 'overview', f1, 1, 'u_ana', at(1, 13, 20)); sec(F, 'merit', g1, 1, 'u_ana', at(1, 13, 32));
    D.suggestions['fay-s1'] = { pid: F, sec: 'merit', baseRev: 1, baseText: g1,
      newText: 'Strengths: linking DOPA content and stiffness to adhesion and breakdown fills a real gap, and wet adhesion inside the body is a hard, worthwhile problem. Weaknesses: the safety tests are not described, and there is no plan to measure strength over the weeks it takes bone to heal.',
      by: 'u_ben', at: at(1, 18, 5), note: 'Adds the point from my review about long-term strength.', status: 'pending' };
    return D;
  }

  /* ---------------------------------------------------------------- storage (this browser only) */
  const store = (kind => { try { const s = window[kind], t = '__pr_test'; s.setItem(t, t); s.removeItem(t); return s; } catch (_) { return null; } });
  const LS = store('localStorage'), SS = store('sessionStorage');
  const clone = o => JSON.parse(JSON.stringify(o));
  let st = null;
  function load() {
    try { const raw = LS && LS.getItem(KEY); const j = raw && JSON.parse(raw); if (j && j.D && j.D.config) return j; } catch (_) { /* start over */ }
    return null;
  }
  function save() { try { if (LS) LS.setItem(KEY, JSON.stringify(st)); } catch (_) { /* storage full or blocked: keep going in memory */ } }

  const params = new URLSearchParams(location.search);
  st = load();
  if (!st) { st = { v: 1, D: seed(Date.now()), removed: [] }; save(); }
  const stageParam = params.get('stage');
  if (stageParam && PHASES.includes(stageParam) && (st.D.config.main || {}).phase !== stageParam) {
    st.D.config.main = Object.assign({}, st.D.config.main || {}, { phase: stageParam, updatedAt: Date.now() }); st.v++; save();
  }
  const available = p => p && !(p.role === 'student' && st.removed.includes(p.id));
  let current = person(params.get('as') || '') || person((SS && SS.getItem(WHO)) || '') || person('u_ana');
  if (!available(current)) current = person('u_prof');
  if (SS) SS.setItem(WHO, current.id);
  const user = { id: current.id, email: current.email, name: current.name, role: current.role };

  // Like signing in on the real server: a student always has a roster entry.
  if (user.role === 'student' && !st.D.roster[user.id]) {
    st.D.roster[user.id] = { uid: user.id, display: user.name, team: '', joinedAt: Date.now() }; st.v++; save();
  }

  /* ---------------------------------------------------------------- what each person may read (server.py visible_state) */
  function visibleState(u, D) {
    const uid = u.id, admin = u.role === 'admin';
    const roster = D.roster || {}, props = D.proposals || {}, asg = D.assignments || {}, fin = D.pfinal || {}, reviews = D.reviews || {};
    const mine = 'data/users/' + uid;
    if (admin) {
      const out = {};
      Object.keys(D).forEach(c => { if (!c.startsWith('data/users/')) out[c] = D[c]; });
      out[mine] = D[mine] || {};
      return out;
    }
    const team = x => (roster[x] || {}).team || '';
    const isAuthor = pid => { const p = props[pid]; if (!p) return false; if (p.authorUid === uid) return true; const t = team(p.authorUid); return !!t && t === team(uid); };
    const reviewers = pid => (asg[pid] || {}).reviewers || [];
    const assigned = pid => reviewers(pid).includes(uid);
    const finalized = pid => !!(fin[pid] || {}).finalized;

    const out = { config: D.config || {}, roster, [mine]: D[mine] || {} };
    out.proposals = {};
    Object.keys(props).forEach(pid => { if (isAuthor(pid) || assigned(pid)) out.proposals[pid] = props[pid]; });
    const aOut = {}, rOut = {};
    Object.keys(asg).forEach(pid => {
      if (assigned(pid)) aOut[pid] = asg[pid];
      else if (isAuthor(pid) && finalized(pid)) {
        // Authors see the reviews after finalization, but never who wrote them.
        const anon = reviewers(pid).map((_, i) => 'anon~' + pid + '~' + (i + 1));
        aOut[pid] = { pid, reviewers: anon, scribe: null };
        anon.forEach((aid, i) => {
          const item = ((reviews[reviewers(pid)[i]] || {}).items || {})[pid];
          if (item) rOut[aid] = { uid: aid, items: { [pid]: item } };
        });
      }
    });
    out.assignments = aOut;
    const myItems = (reviews[uid] || {}).items || {};
    Object.keys(reviews).forEach(ruid => {
      const doc = reviews[ruid];
      if (ruid === uid) { rOut[ruid] = doc; return; }
      // Other reviewers' reviews appear only on panels you sit on, once you have submitted yours.
      const vis = {};
      Object.entries(doc.items || {}).forEach(([pid, it]) => { if (assigned(pid) && pid in myItems && reviewers(pid).includes(ruid)) vis[pid] = it; });
      if (Object.keys(vis).length) rOut[ruid] = { uid: ruid, items: vis };
    });
    out.reviews = rOut;
    ['psections', 'prevs', 'suggestions'].forEach(col => {
      out[col] = {};
      Object.entries(D[col] || {}).forEach(([i, d]) => { if (assigned(d.pid)) out[col][i] = d; });
    });
    const pf = {};
    Object.entries(fin).forEach(([pid, d]) => {
      if (assigned(pid)) pf[pid] = d;
      else if (isAuthor(pid) && d.finalized) { const c = Object.assign({}, d); delete c.by; pf[pid] = c; }   // who finalized would identify the scribe
    });
    out.pfinal = pf;
    return out;
  }

  /* ---------------------------------------------------------------- what each person may write (server.py authorize) */
  function Denied(msg, status) { const e = new Error(msg); e.denied = true; e.status = status || 403; return e; }
  const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
  function same(a, b) {
    if (a === b) return true;
    if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => same(x, b[i]));
    if (!isObj(a) || !isObj(b)) return false;
    const ka = Object.keys(a), kb = Object.keys(b);
    return ka.length === kb.length && ka.every(k => Object.prototype.hasOwnProperty.call(b, k) && same(a[k], b[k]));
  }
  function deepMerge(a, b) {
    const out = Object.assign({}, a);
    Object.keys(b).forEach(k => { out[k] = isObj(b[k]) && isObj(out[k]) ? deepMerge(out[k], b[k]) : b[k]; });
    return out;
  }
  function tooDeep(o, limit) {
    const stack = [[o, 1]]; limit = limit || 32;
    while (stack.length) {
      const [v, d] = stack.pop();
      if (d > limit) return true;
      if (isObj(v)) Object.values(v).forEach(x => stack.push([x, d + 1]));
      else if (Array.isArray(v)) v.forEach(x => stack.push([x, d + 1]));
    }
    return false;
  }
  function need(data, strs, ints) {
    (strs || []).forEach(k => { if (typeof data[k] !== 'string') throw Denied('Bad request.', 400); });
    (ints || []).forEach(k => { if (!Number.isInteger(data[k])) throw Denied('Bad request.', 400); });
  }
  const validCol = col => COLLECTIONS.has(col) || DRAFT_RE.test(col);

  function authorize(D, u, op, col, id, data, existing) {
    const uid = u.id, admin = u.role === 'admin';
    const doc = (c, i) => (D[c] || {})[i] || {};
    const phase = doc('config', 'main').phase || 'submit';
    const assigned = pid => (doc('assignments', pid).reviewers || []).includes(uid);
    const scribe = pid => doc('assignments', pid).scribe === uid;
    const finalized = pid => !!doc('pfinal', pid).finalized;
    const onlyAdmin = msg => { if (!admin) throw Denied(msg || 'Only the instructor can do that.'); };

    if (op !== 'delete' && !isObj(data)) throw Denied('Bad request.', 400);

    const m = DRAFT_RE.exec(col);
    if (m) {
      if (m[1] !== uid) throw Denied('Drafts are private to their author.');
      if (existing === null && op !== 'delete' && Object.keys(D[col] || {}).length >= MAX_DRAFTS) throw Denied('Too many drafts saved. Delete some first.', 413);
      return;
    }
    if (col === 'config' || col === 'assignments') {
      onlyAdmin();
      if (col === 'assignments' && op !== 'delete') {
        const rv = data.reviewers;
        if (!Array.isArray(rv) || !rv.every(x => typeof x === 'string')) throw Denied('Bad request.', 400);
      }
      return;
    }
    if (col === 'roster') { onlyAdmin('Only the instructor can change the class roster.'); return; }
    if (col === 'proposals') {
      if (admin) return;
      if (id !== uid) throw Denied('You can only edit your own summary.');
      if (op === 'delete') throw Denied('Ask your instructor to remove a summary.');
      if (phase !== 'submit') throw Denied('Submissions are closed.');
      if (data.authorUid !== uid || data.pid !== uid) throw Denied('That summary doesn’t belong to you.');
      need(data, ['title']);
      Object.entries(data).forEach(([k, v]) => { if (k !== 'createdAt' && k !== 'updatedAt' && typeof v !== 'string') throw Denied('Bad request.', 400); });
      return;
    }
    if (col === 'reviews') {
      if (op === 'delete') { onlyAdmin('Submitted reviews can’t be deleted.'); return; }
      if (id !== uid || data.uid !== uid) throw Denied('You can only write your own reviews.');
      const items = data.items || {}, old = (existing || {}).items || {};
      if (!isObj(items)) throw Denied('Bad request.', 400);
      Object.keys(old).forEach(pid => { if (!(pid in items)) throw Denied('A submitted review can’t be removed.'); });
      Object.entries(items).forEach(([pid, item]) => {
        if (same(old[pid], item)) return;
        if (!assigned(pid)) throw Denied('You aren’t a reviewer for that proposal.');
        if (phase !== 'review' && phase !== 'panel') throw Denied('Reviews are closed.');
        if (finalized(pid)) throw Denied('The panel summary is final, so reviews are closed.');
        if (!isObj(item) || !isObj(item.f) || !Object.values(item.f).every(v => typeof v === 'string')) throw Denied('Bad request.', 400);
      });
      return;
    }
    if (col === 'psections' || col === 'prevs') {
      if (op === 'delete') { onlyAdmin(); return; }
      let pid;
      if (col === 'psections') {
        const cut = id.lastIndexOf('__');
        pid = cut >= 0 ? id.slice(0, cut) : '';
        const sec = cut >= 0 ? id.slice(cut + 2) : id;
        if (!pid || data.pid !== pid || data.sec !== sec) throw Denied('Malformed section.', 400);
      } else {
        pid = data.pid;
        if (existing !== null) throw Denied('Version history can’t be changed.');
      }
      if (phase === 'done') throw Denied('This stage is closed.');
      if (finalized(pid)) throw Denied('The summary is finalized. Ask your instructor to reopen it.');
      if (!(admin || (scribe(pid) && phase === 'panel'))) throw Denied('Only the scribe can edit the summary, once the panel stage is open.');
      if (data.by !== uid) throw Denied('Bad request.', 400);
      need(data, ['pid', 'sec', 'text'], ['rev']);
      return;
    }
    if (col === 'suggestions') {
      if (op === 'delete') { onlyAdmin(); return; }
      if (existing === null) {
        const pid = data.pid;
        if (op !== 'set' || !assigned(pid)) throw Denied('Only reviewers on this panel can suggest edits.');
        if (phase !== 'panel') throw Denied('Suggestions are open during the panel stage.');
        if (finalized(pid)) throw Denied('The summary is finalized.');
        if (data.by !== uid || data.status !== 'pending') throw Denied('Bad request.', 400);
        need(data, ['pid', 'sec', 'baseText', 'newText', 'note'], ['baseRev']);
        return;
      }
      if (op !== 'update') throw Denied('Suggestions can’t be replaced.');
      const pid = existing.pid;
      const changed = new Set([...Object.keys(data), ...Object.keys(existing)].filter(k => !same(data[k], existing[k])));
      const allowed = new Set(['status', 'resolvedBy', 'resolvedAt']);
      if ([...changed].some(k => !allowed.has(k)) || existing.status !== 'pending') throw Denied('That suggestion is already resolved.');
      if (phase === 'done' || finalized(pid)) throw Denied('The summary is closed to changes.');
      const s = data.status;
      if (s === 'accepted' || s === 'rejected') { if (!(admin || scribe(pid))) throw Denied('Only the scribe can accept or reject suggestions.'); }
      else if (s === 'withdrawn') { if (!(admin || existing.by === uid)) throw Denied('Only the author can withdraw a suggestion.'); }
      else throw Denied('Bad request.', 400);
      if (data.resolvedBy !== uid) throw Denied('Bad request.', 400);
      return;
    }
    if (col === 'pfinal') {
      if (op === 'delete') { onlyAdmin(); return; }
      if (phase === 'done') throw Denied('This stage is closed.');
      if (data.pid !== id || data.by !== uid) throw Denied('Bad request.', 400);
      if (data.finalized) { if (!(admin || (scribe(id) && phase === 'panel'))) throw Denied('Only the scribe can finalize the summary, during the panel stage.'); }
      else onlyAdmin('Only the instructor can reopen a finalized summary.');
      return;
    }
    throw Denied('Unknown collection.', 400);
  }

  function currentSections(D, pid) {
    const pre = pid + '__', out = {};
    Object.entries(D.psections || {}).forEach(([i, d]) => { if (i.startsWith(pre)) out[i.slice(pre.length)] = typeof d.text === 'string' ? d.text : ''; });
    return out;
  }

  // All operations in one call succeed together or not at all, like the server's transaction.
  function applyOps(u, ops) {
    const D = clone(st.D), removed = st.removed.slice();
    ops.forEach(o => {
      if (!isObj(o)) throw Denied('Bad request.', 400);
      const op = o.op, col = o.col, id = o.id;
      let data = o.data;
      if (!['set', 'update', 'delete'].includes(op) || typeof col !== 'string' || typeof id !== 'string' || !ID_RE.test(id) || !validCol(col)) throw Denied('Bad request.', 400);
      const has = Object.prototype.hasOwnProperty.call(D[col] || {}, id);
      const existing = has ? D[col][id] : null;
      if (op === 'update') {
        if (existing === null || !isObj(data)) throw Denied('That item doesn’t exist yet.', 400);
        data = deepMerge(existing, data);
      }
      if (op !== 'delete') {
        if (JSON.stringify(data).length > MAX_DOC) throw Denied('That is too large to save.', 413);
        if (tooDeep(data)) throw Denied('Bad request.', 400);
      }
      authorize(D, u, op, col, id, data, existing);
      if (col === 'pfinal' && op !== 'delete' && data.finalized) data = Object.assign({}, data, { snapshot: currentSections(D, id) });
      if (op === 'delete') {
        if (D[col]) delete D[col][id];
        // Removing a student from the class removes the account too.
        if (col === 'roster' && (person(id) || {}).role === 'student' && !removed.includes(id)) removed.push(id);
      } else {
        D[col] = D[col] || {};
        D[col][id] = clone(data);
      }
    });
    st = { v: st.v + 1, D, removed };
    save();
  }

  /* ---------------------------------------------------------------- the interface app.js expects */
  function fault(code, message) { const e = new Error(message || code); e.code = code; e.hostMessage = message || ''; return e; }
  const subs = [];
  const snapDoc = (id, data) => ({ id, exists: true, data: () => data, metadata: { fromCache: false, hasPendingWrites: false } });
  function snapshotOf(vis, col) {
    const m = vis[col] || {};
    const docs = Object.keys(m).sort().map(id => snapDoc(id, m[id]));
    return { docs, size: docs.length, empty: !docs.length, docChanges: () => [], metadata: { fromCache: false, hasPendingWrites: false } };
  }
  function fire() {
    const vis = clone(visibleState(user, st.D));
    subs.slice().forEach(s => { try { s.next(snapshotOf(vis, s.col)); } catch (e) { console.error(e); } });
    const h = document.getElementById('demo-hint'); if (h) h.textContent = current.hint(st.D);
  }
  async function write(op, col, id, data) {
    try { applyOps(user, [{ op, col, id, data: data === undefined ? undefined : clone(data) }]); }
    catch (e) { throw fault('invalid_argument', e.denied ? e.message : 'The server refused that request.'); }
    fire();
  }
  const db = {
    collection(col) {
      return {
        path: col,
        doc(id) {
          return {
            id, path: col + '/' + id,
            get: async () => { const d = (visibleState(user, st.D)[col] || {})[id]; return d === undefined ? { id, exists: false, data: () => undefined } : snapDoc(id, clone(d)); },
            set: data => write('set', col, id, data),
            update: data => write('update', col, id, data),
            delete: () => write('delete', col, id)
          };
        },
        onSnapshot(next) {
          const s = { col, next }; subs.push(s);
          Promise.resolve().then(() => next(snapshotOf(clone(visibleState(user, st.D)), col)));
          return () => { const i = subs.indexOf(s); if (i >= 0) subs.splice(i, 1); };
        }
      };
    }
  };
  const admin = user.role === 'admin';
  const me = { id: user.id, name: user.name, email: user.email, avatarUrl: '', color: '', isOwner: admin, canEdit: admin };
  const userCap = { me: async () => me, id: async () => me.id, isOwner: async () => admin, canEdit: async () => admin, can: async () => true };
  const downloads = {
    save: async ({ filename, data }) => {
      const blob = data instanceof Blob ? data : new Blob([data], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob), a = document.createElement('a');
      a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      return { status: 'saved' };
    }
  };
  function say(text) {
    const t = document.getElementById('toast'); if (!t) return;
    t.textContent = text; t.classList.add('show'); clearTimeout(say.t); say.t = setTimeout(() => t.classList.remove('show'), 5000);
  }
  window.PanelHost = {
    signOut: async () => { const s = document.getElementById('demo-who'); if (s) { s.focus(); window.scrollTo(0, 0); } say('This is a demo. Use “Viewing as” at the top to switch to someone else.'); },
    changePassword: async () => { throw fault('invalid_argument', 'Passwords aren’t used in this demo.'); }
  };
  window.claude = {
    use: async name => name === 'db' ? db : name === 'user' ? userCap : name === 'downloads' ? downloads : null
  };

  // Another tab of the demo changed something: show it here too.
  window.addEventListener('storage', e => {
    if (e.key !== KEY) return;
    if (!e.newValue) { location.reload(); return; }
    try { st = JSON.parse(e.newValue); fire(); } catch (_) { /* ignore */ }
  });

  /* ---------------------------------------------------------------- the demo bar */
  const css = document.createElement('style');
  css.textContent = '.demobar{background:var(--surface);border-bottom:1px solid var(--line);font-size:14px}' +
    '.demowrap{max-width:880px;margin:0 auto;padding:8px 16px;display:flex;flex-wrap:wrap;gap:6px 14px;align-items:center}' +
    '.demotag{background:var(--warn-bg);color:var(--warn);border-radius:999px;padding:1px 10px;font-weight:700;font-size:13px}' +
    '.demobar label.inline{font-weight:600;font-size:14px}.demobar select{min-height:34px;padding:4px 8px}' +
    '.demobar .btn{min-height:34px;padding:4px 12px;font-size:14px}.demobar a{color:var(--accent)}' +
    '.demohint{max-width:880px;margin:0 auto;padding:0 16px 8px;color:var(--muted)}';
  document.head.appendChild(css);
  const bar = document.createElement('div');
  bar.className = 'demobar'; bar.setAttribute('role', 'region'); bar.setAttribute('aria-label', 'Demo controls');
  const wrap = document.createElement('div'); wrap.className = 'demowrap';
  const tag = document.createElement('span'); tag.className = 'demotag'; tag.textContent = 'Demo';
  const note = document.createElement('span'); note.textContent = 'A made-up class. Your changes stay in this browser.';
  const lab = document.createElement('label'); lab.className = 'inline'; lab.htmlFor = 'demo-who'; lab.textContent = 'Viewing as ';
  const sel = document.createElement('select'); sel.id = 'demo-who';
  PEOPLE.filter(available).forEach(p => {
    const o = document.createElement('option'); o.value = p.id;
    o.textContent = p.name + (p.role === 'admin' ? ' (instructor)' : ' (student)');
    if (p.id === user.id) o.selected = true;
    sel.appendChild(o);
  });
  lab.appendChild(sel);
  const reset = document.createElement('button'); reset.type = 'button'; reset.className = 'btn'; reset.id = 'demo-reset'; reset.textContent = 'Reset demo';
  const guide = document.createElement('a'); guide.href = '../'; guide.textContent = 'How it works';
  [tag, note, lab, reset, guide].forEach(x => wrap.appendChild(x));
  const hint = document.createElement('p'); hint.className = 'demohint'; hint.id = 'demo-hint'; hint.textContent = current.hint(st.D);
  bar.appendChild(wrap); bar.appendChild(hint);
  const appEl = document.getElementById('app');
  if (params.get('shot') !== '1') appEl.parentNode.insertBefore(bar, appEl);   // shot=1: screenshots for the guide, without the bar

  function cleanUrl() { const u = new URL(location.href); ['as', 'steps', 'stage', 'shot'].forEach(k => u.searchParams.delete(k)); return u.toString(); }
  sel.addEventListener('change', () => { if (SS) SS.setItem(WHO, sel.value); location.replace(cleanUrl() + (SS ? '' : (cleanUrl().includes('?') ? '&' : '?') + 'as=' + encodeURIComponent(sel.value))); });
  let armed = null;
  reset.addEventListener('click', () => {
    if (!armed) { reset.textContent = 'Click again to reset'; armed = setTimeout(() => { armed = null; reset.textContent = 'Reset demo'; }, 4000); return; }
    clearTimeout(armed); armed = null;
    try { if (LS) LS.removeItem(KEY); } catch (_) { /* ignore */ }
    location.replace(cleanUrl());
  });

  /* ---------------------------------------------------------------- links that open a given screen, e.g. ?as=ana&steps=open:u_fay,tab:summary */
  const SAFE = new Set(['go', 'open', 'tab', 'account', 'suggest', 'edit-sec']);   // these only move around; none of them saves anything
  const steps = (params.get('steps') || '').split(',').map(s => s.trim()).filter(Boolean).slice(0, 6);
  if (steps.length) {
    let i = 0;
    const next = () => {
      if (i >= steps.length) { document.documentElement.setAttribute('data-steps', 'done'); return; }
      const cut = steps[i].indexOf(':'), act = cut < 0 ? steps[i] : steps[i].slice(0, cut), id = cut < 0 ? '' : steps[i].slice(cut + 1);
      if (!SAFE.has(act)) { i = steps.length; next(); return; }
      let tries = 0;
      const t = setInterval(() => {
        const el = Array.from(document.querySelectorAll('#app [data-act]')).find(x => x.dataset.act === act && (!id || x.dataset.id === id));
        if (el) { clearInterval(t); el.click(); i++; setTimeout(next, 150); }
        else if (++tries > 80) { clearInterval(t); document.documentElement.setAttribute('data-steps', 'stuck'); }
      }, 50);
    };
    setTimeout(next, 100);
  }
})();
