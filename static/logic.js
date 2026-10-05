const Logic = (() => {
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const tok = s => String(s == null ? '' : s).match(/\s+|[\p{L}\p{N}_]+(?:['\u2019\-][\p{L}\p{N}_]+)*|\S/gu) || [];

  // Longest-common-subsequence matches between two token arrays: [[i, j], ...] ascending.
  function lcsPairs(a, b) {
    let lo = 0;
    while (lo < a.length && lo < b.length && a[lo] === b[lo]) lo++;
    let ha = a.length, hb = b.length;
    while (ha > lo && hb > lo && a[ha - 1] === b[hb - 1]) { ha--; hb--; }
    const out = [];
    for (let i = 0; i < lo; i++) out.push([i, i]);
    const n = ha - lo, m = hb - lo;
    if (n > 0 && m > 0 && n * m <= 6000000) {
      const w = m + 1;
      const dp = new Uint16Array((n + 1) * w);
      for (let i = n - 1; i >= 0; i--) {
        for (let j = m - 1; j >= 0; j--) {
          dp[i * w + j] = a[lo + i] === b[lo + j]
            ? dp[(i + 1) * w + j + 1] + 1
            : Math.max(dp[(i + 1) * w + j], dp[i * w + j + 1]);
        }
      }
      let i = 0, j = 0;
      while (i < n && j < m) {
        if (a[lo + i] === b[lo + j]) { out.push([lo + i, lo + j]); i++; j++; }
        else if (dp[(i + 1) * w + j] >= dp[i * w + j + 1]) i++;
        else j++;
      }
    }
    for (let k = 0; k < a.length - ha; k++) out.push([ha + k, hb + k]);
    return out;
  }

  // Word-level diff: [{t:'eq'|'del'|'ins', s:string}]
  function diffOps(a, b) {
    const A = tok(a), B = tok(b);
    const pairs = lcsPairs(A, B);
    pairs.push([A.length, B.length]);
    const raw = [];
    const push = (t, s) => { const l = raw[raw.length - 1]; if (l && l.t === t) l.s += s; else raw.push({ t, s }); };
    let i = 0, j = 0;
    for (const [pi, pj] of pairs) {
      while (i < pi) push('del', A[i++]);
      while (j < pj) push('ins', B[j++]);
      if (pi < A.length) { push('eq', A[pi]); i = pi + 1; j = pj + 1; }
    }
    // Fold whitespace-only equal runs that sit between two changes into the change,
    // so a rewritten phrase reads as one deletion and one insertion.
    const out = [];
    let hd = '', hi = '';
    const flush = () => { if (hd) out.push({ t: 'del', s: hd }); if (hi) out.push({ t: 'ins', s: hi }); hd = ''; hi = ''; };
    for (let k = 0; k < raw.length; k++) {
      const o = raw[k], next = raw[k + 1];
      if (o.t === 'eq') {
        if ((hd || hi) && /^\s+$/.test(o.s) && next && next.t !== 'eq') { hd += o.s; hi += o.s; }
        else { flush(); out.push(o); }
      } else if (o.t === 'del') hd += o.s;
      else hi += o.s;
    }
    flush();
    return out;
  }

  function diffHtml(a, b) {
    if (a === b) return '<span class="muted">No changes</span>';
    return diffOps(a, b).map(o =>
      o.t === 'eq' ? esc(o.s) : o.t === 'del' ? '<del>' + esc(o.s) + '</del>' : '<ins>' + esc(o.s) + '</ins>'
    ).join('');
  }

  // Three-way merge on word tokens. base = text the suggestion started from,
  // ours = current text, theirs = suggested text.
  function merge3(base, ours, theirs) {
    if (ours === base) return { text: theirs, conflict: false };
    if (theirs === base || ours === theirs) return { text: ours, conflict: false };
    const B = tok(base), A = tok(ours), C = tok(theirs);
    const mA = new Map(lcsPairs(B, A)), mC = new Map(lcsPairs(B, C));
    const anchors = [];
    for (let i = 0; i < B.length; i++) if (mA.has(i) && mC.has(i)) anchors.push(i);
    anchors.push(B.length);
    let pb = 0, pa = 0, pc = 0, conflict = false;
    const out = [];
    for (const s of anchors) {
      const sa = s === B.length ? A.length : mA.get(s);
      const sc = s === B.length ? C.length : mC.get(s);
      const bs = B.slice(pb, s).join(''), as = A.slice(pa, sa).join(''), cs = C.slice(pc, sc).join('');
      if (as === bs) out.push(cs);
      else if (cs === bs || as === cs) out.push(as);
      else { conflict = true; out.push(as); }
      if (s < B.length) { out.push(B[s]); pb = s + 1; pa = sa + 1; pc = sc + 1; }
    }
    return { text: out.join(''), conflict };
  }

  // ---- minimal .docx writer (store-only zip) ----
  function crc32(buf) {
    let crc = 0xFFFFFFFF;
    for (let i = 0; i < buf.length; i++) {
      crc ^= buf[i];
      for (let k = 0; k < 8; k++) crc = (crc & 1) ? (crc >>> 1) ^ 0xEDB88320 : (crc >>> 1);
    }
    return (crc ^ 0xFFFFFFFF) >>> 0;
  }
  function zipStore(files) {
    const enc = new TextEncoder();
    const u16 = v => [v & 255, (v >> 8) & 255];
    const u32 = v => [v & 255, (v >> 8) & 255, (v >> 16) & 255, (v >>> 24) & 255];
    const parts = [], central = [];
    let offset = 0;
    for (const f of files) {
      const name = enc.encode(f.name), crc = crc32(f.data), size = f.data.length;
      const lh = new Uint8Array([...u32(0x04034b50), ...u16(20), ...u16(0), ...u16(0), ...u16(0), ...u16(0x21),
        ...u32(crc), ...u32(size), ...u32(size), ...u16(name.length), ...u16(0)]);
      parts.push(lh, name, f.data);
      central.push(new Uint8Array([...u32(0x02014b50), ...u16(20), ...u16(20), ...u16(0), ...u16(0), ...u16(0), ...u16(0x21),
        ...u32(crc), ...u32(size), ...u32(size), ...u16(name.length), ...u16(0), ...u16(0), ...u16(0), ...u16(0), ...u32(0), ...u32(offset)]), name);
      offset += lh.length + name.length + size;
    }
    const cdSize = central.reduce((n, c) => n + c.length, 0);
    const end = new Uint8Array([...u32(0x06054b50), ...u16(0), ...u16(0), ...u16(files.length), ...u16(files.length),
      ...u32(cdSize), ...u32(offset), ...u16(0)]);
    const all = parts.concat(central, [end]);
    const out = new Uint8Array(all.reduce((n, c) => n + c.length, 0));
    let p = 0;
    for (const c of all) { out.set(c, p); p += c.length; }
    return out;
  }
  const xmlEsc = s => String(s == null ? '' : s).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  function makeDocx(title, blocks) {
    const enc = new TextEncoder();
    const run = (t, o) => '<w:r><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/>' + (o.b ? '<w:b/>' : '') +
      '<w:sz w:val="' + (o.sz || 22) + '"/></w:rPr><w:t xml:space="preserve">' + xmlEsc(t) + '</w:t></w:r>';
    const para = (t, o) => '<w:p><w:pPr><w:spacing w:after="' + (o.after == null ? 120 : o.after) + '"/></w:pPr>' + run(t, o) + '</w:p>';
    let body = para(title, { b: true, sz: 34, after: 200 });
    for (const b of blocks) {
      if (b.h) body += para(b.h, { b: true, sz: 26, after: 80 });
      String(b.text || '').split(/\r?\n/).forEach(line => { body += para(line || ' ', {}); });
    }
    const doc = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
      body + '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body></w:document>';
    const types = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>';
    const rels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>';
    return zipStore([
      { name: '[Content_Types].xml', data: enc.encode(types) },
      { name: '_rels/.rels', data: enc.encode(rels) },
      { name: 'word/document.xml', data: enc.encode(doc) }
    ]);
  }

  // ---- reviewer assignment ----
  function shuffle(arr, rnd) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); const t = a[i]; a[i] = a[j]; a[j] = t; }
    return a;
  }
  // students: [{uid, team}], proposals: [{pid, authorUid, team}], k: reviewers per proposal
  // opts.keep: existing assignments [{reviewers, scribe}] counted toward each student's load
  function autoAssign(students, proposals, k, opts) {
    opts = opts || {};
    const rnd = opts.rnd || Math.random;
    const load = {}, sload = {};
    students.forEach(s => { load[s.uid] = 0; sload[s.uid] = 0; });
    (opts.keep || []).forEach(a => {
      (a.reviewers || []).forEach(u => { if (u in load) load[u]++; });
      if (a.scribe && a.scribe in sload) sload[a.scribe]++;
    });
    const assign = {}, short = [];
    for (const p of shuffle(proposals, rnd)) {
      const elig = students.filter(s => s.uid !== p.authorUid && !(s.team && p.team && s.team === p.team));
      const picks = shuffle(elig, rnd).sort((x, y) => load[x.uid] - load[y.uid]).slice(0, k);
      if (picks.length < k) short.push(p.pid);
      picks.forEach(s => { load[s.uid]++; });
      const sc = shuffle(picks, rnd).sort((x, y) => sload[x.uid] - sload[y.uid])[0];
      if (sc) sload[sc.uid]++;
      assign[p.pid] = { reviewers: picks.map(s => s.uid), scribe: sc ? sc.uid : null };
    }
    return { assign, short };
  }

  return { esc, tok, diffOps, diffHtml, merge3, makeDocx, autoAssign };
})();
