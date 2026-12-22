/* Fair Catch: build a league without connecting to any site. The person adds each team from screenshots, pasted text or by
   typing names. Everything happens in this browser: the pictures are read by the reader published with the page (ocr/),
   nothing is uploaded, and no other site is contacted. Used by the football and the basketball page (loaded when opened). */
(function () {
  'use strict';
  var SUFX = { jr: 1, sr: 1, ii: 1, iii: 1, iv: 1, v: 1 };
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var ntok = function (s) { return String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[\u2019'`]/g, '').replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean); };
  function lev(a, b) {
    if (a === b) return 0; var m = a.length, n = b.length; if (!m || !n) return Math.max(m, n);
    var p = []; for (var j = 0; j <= n; j++) p[j] = j;
    for (var i = 1; i <= m; i++) { var c = [i]; for (j = 1; j <= n; j++) c[j] = Math.min(p[j] + 1, c[j - 1] + 1, p[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); p = c; }
    return p[n];
  }
  var simil = function (a, b) { return 1 - lev(a, b) / Math.max(a.length, b.length, 1); };
  // team codes differ between sites: compare them in one spelling
  var TEAMS = { gs: 'gsw', sa: 'sas', ny: 'nyk', no: 'nop', nor: 'nop', pho: 'phx', uta: 'uta', utah: 'uta', wsh: 'was', bkn: 'bkn', bro: 'bkn', brk: 'bkn', cha: 'cha', cho: 'cha', jac: 'jax', la: 'lar', oak: 'lv', lvr: 'lv', gnb: 'gb', kan: 'kc', nwe: 'ne', nor2: 'no', sfo: 'sf', tam: 'tb' };
  function teamKey(t, sport) {
    t = String(t || '').toLowerCase(); if (sport === 'nfl' && (t === 'no' || t === 'sa' || t === 'ny')) return t;
    if (sport === 'nba' && t === 'la') return t; return TEAMS[t] || t;
  }

  function nickOk(a, b) { // Cam / Cameron, Kenny / Kenneth, Nic / Nicolas: the short form starts the long one. James / Jameson and Jay / Jayden are different names
  if(a===b) return true; var s=a.length<=b.length?a:b, l=s===a?b:a; if(s.length<3||s==='james'||s==='jay') return false; return l.indexOf(s)===0||(/y$/.test(s)&&s.length>=5&&l.indexOf(s.slice(0,-1))===0); }

  // ---------- players -> index ----------
  function buildIndex(players, sport) {
    var X = { byLast: {}, byFirst: {}, list: [], byWord: {}, sport: sport };
    players.forEach(function (a) {
      var t = ntok(a.n).filter(function (x) { return !SUFX[x]; }); if (!t.length) return;
      var e = { a: a, t: t, full: t.join(' '), fullC: t.join(''), first: t[0], last: t.slice(1).join(' ') || t[0], tm: teamKey(a.t, sport), pos: (Array.isArray(a.p) ? a.p : [a.p]).map(function (x) { return String(x || '').toLowerCase(); }) };
      X.list.push(e);
      var k = t[t.length - 1][0]; (X.byLast[k] = X.byLast[k] || []).push(e); (X.byFirst[t[0][0]] = X.byFirst[t[0][0]] || []).push(e);
      // one word alone ("Giannis", "Jokic"): only used on text the person typed or pasted
      var w = {}; w[t[t.length - 1]] = 1; w[t[0]] = 1; if (t.length > 2) w[t.slice(1).join('')] = 1;
      Object.keys(w).forEach(function (x) { if (x.length > 3) (X.byWord[x] = X.byWord[x] || []).push(e); });
    });
    return X;
  }
  // the reader's usual slips: "(ROS" for "CROS", digits inside names
  function rtok(s) {
    s = String(s || '').replace(/(^|\s)\((?=[a-z]{2,}(\s|$))/gi, '$1c').replace(/\|/g, 'l');
    return ntok(s).map(function (t) { return /[a-z]/.test(t) && /\d/.test(t) ? t.replace(/0/g, 'o').replace(/1/g, 'l').replace(/5/g, 's').replace(/8/g, 'b') : t; }).filter(function (x) { return !SUFX[x]; });
  }
  /* lines: [{text, x0, y0, x1, y1}]. Returns the players found, top to bottom: [{id, sc, chk, x, y}]; chk marks a guess the
     person should look at (two players fit the same short name). words: also accept one word alone (typed text). */
  function findPlayers(lines, X, words) {
    // one word counts as a name only when it stands alone or next to a team or position, never inside another full name ("Marquise Brown")
    var loneOk = function (o) { return !o || o.length <= 3 || /\d/.test(o) || teamKey(o, X.sport) !== o; };
    var hits = [];
    var toks = lines.map(function (l) { return rtok(l.text); });
    // what is printed next to a name (same line, or just under or above it): team code and position
    function near(li) {
      var l = lines[li], h = Math.max(8, l.y1 - l.y0), bag = {}; lines.forEach(function (o, i) {
        var dy = ((o.y0 + o.y1) - (l.y0 + l.y1)) / 2; if (i !== li && (dy < -h * 1.2 || dy > h * 2.6 || o.x1 < l.x0 - h || o.x0 > l.x1 + h * 14)) return;
        ntok(o.text).forEach(function (t) { bag[teamKey(t, X.sport)] = 1; bag[t] = 1; });
      }); return bag;
    }
    lines.forEach(function (ln, li) {
      var tk = toks[li]; if (!tk.length) return;
      var isDef = X.sport === 'nfl' && /d\/?st|\bdef(ense)?\b/i.test(ln.text), bag = null;
      var cut = ln.text.search(/\.{2,}|…/), tIdx = cut > 0 ? rtok(ln.text.slice(0, cut)).length - 1 : -1; // a name cut off with "..."
      var cands = [], add = function (e, sc, i, j) { cands.push({ e: e, id: e.a.id, sc: sc, i: i, j: j }); };
      for (var i = 0; i < tk.length; i++) for (var len = 1; len <= 4 && i + len <= tk.length; len++) {
        var w = tk.slice(i, i + len), s = w.join(' '), sC = w.join(''), lastT = w[w.length - 1];
        if (len >= 2 && w[0].length > 1) (X.byLast[lastT[0]] || []).forEach(function (e) { // full name, maybe with small misreads
          if (Math.abs(e.full.length - s.length) > 3) return; var v = simil(s, e.full); if (v >= .84) add(e, v, i, i + len); });
        if (len >= 2 && w[0].length >= 3) (X.byLast[lastT[0]] || []).forEach(function (e) { // a short or full first name: "Kenneth Gainwell" is Kenny, "Herb Jones" is Herbert
          if (e.first === w[0] || !nickOk(e.first, w[0])) return; if (simil(w.slice(1).join(' '), e.last) >= .93) add(e, .83, i, i + len); });
        if (len >= 2 && w[0].length === 1) (X.byFirst[w[0]] || []).forEach(function (e) { // "J. Chase", "S. Gilgeous-Alexander"
          if (e.t.length < 2) return; var v = simil(w.slice(1).join(' '), e.last); if (v >= .86 && (e.last.length > 4 || v === 1)) add(e, .8 + .1 * v, i, i + len); });
        if (sC.length >= 7 && len <= 3) (X.byFirst[sC[0]] || []).forEach(function (e) { // words run together: "JOSHDOWNS"
          if (Math.abs(e.fullC.length - sC.length) > 2) return; var v = simil(sC, e.fullC); if (v >= .86) add(e, v - .01, i, i + len); });
        if (len >= 2 && lastT.length >= 2) (X.byFirst[w[0][0]] || []).forEach(function (e) { // a name cut off: "Shai Gilgeous-Al..."
          if (i + len - 1 !== tIdx || e.t.length < len) return; var head = e.t.slice(0, len - 1).join(' '), rest = e.t.slice(len - 1).join('');
          if (rest.length <= lastT.length) return; var h1 = w.slice(0, -1).join(' '), init = w[0].length === 1 && len === 2;
          if (!init && simil(h1, head) < .8) return; if (init && e.first[0] !== w[0]) return;
          var pv = simil(lastT, rest.slice(0, lastT.length)); if (pv >= (init ? .9 : .7)) add(e, (init ? .74 : .8) + .07 * pv, i, i + len); });
        if (len === 1 && isDef) X.list.forEach(function (e) { // "Texans D/ST", "HOU DEF"
          if (e.a.p !== 'DST') return; if (lastT === e.t[e.t.length - 1] || teamKey(lastT, 'nfl') === e.tm) add(e, .9, i, i + len); });
        if (words && len === 1 && tk.length <= 2 && lastT.length > 3 && loneOk(tk[1 - i])) (X.byWord[lastT] || []).forEach(function (e) { add(e, .7, i, i + len); });
      }
      cands.sort(function (p, q) { return q.sc - p.sc || (q.j - q.i) - (p.j - p.i); });
      var used = tk.map(function () { return false; });
      cands.forEach(function (c) {
        for (var k = c.i; k < c.j; k++) if (used[k]) return;
        // the same words fit more than one player: the team and position printed next to the name decide, then the better player
        var riv = cands.filter(function (o) { return o.i === c.i && o.j === c.j && Math.abs(o.sc - c.sc) < .02; }), seen = {}, chk = false, best = c;
        riv = riv.filter(function (o) { return seen[o.id] ? false : (seen[o.id] = 1); });
        if (riv.length > 1) {
          bag = bag || near(li);
          riv.forEach(function (o) { o.ctx = (o.e.tm && bag[o.e.tm] ? 2 : 0) + (o.e.pos.some(function (p) { return p && bag[p]; }) ? 1 : 0); });
          riv.sort(function (a, b) { return b.ctx - a.ctx || (b.e.a.v || 0) - (a.e.a.v || 0); }); best = riv[0];
          chk = riv[1].ctx === best.ctx && (riv[1].e.a.v || 0) > (best.e.a.v || 0) * .05;
        }
        for (k = c.i; k < c.j; k++) used[k] = true;
        var f = (c.i + c.j) / 2 / tk.length; hits.push({ id: best.id, sc: best.sc, chk: chk, x: ln.x0 + (ln.x1 - ln.x0) * f, y: (ln.y0 + ln.y1) / 2 });
      });
    });
    var by = {}; hits.forEach(function (h) { var o = by[h.id]; if (!o || (o.chk && !h.chk) || (o.chk === h.chk && o.sc < h.sc)) by[h.id] = h; });
    return Object.keys(by).map(function (k) { return by[k]; }).sort(function (p, q) { return p.y - q.y || p.x - q.x; });
  }
  // typed or pasted text: one player per line, or names separated by commas
  function textLines(t) {
    var out = [], y = 0; String(t || '').split(/\r?\n/).forEach(function (row) {
      var parts = row.length > 60 || /[,;•·]\s*[A-Z][a-z]/.test(row) ? row.split(/[,;•·\t]+/) : [row.replace(/\t+/g, ' ')];
      parts.forEach(function (p) { if (p.trim()) { out.push({ text: p.trim(), x0: 0, x1: p.length * 8, y0: y, y1: y + 16 }); y += 20; } });
    }); return out;
  }

  // ---------- the reader (Tesseract, runs in this browser) ----------
  var W = null, onProg = null;
  var abs = function (p) { return new URL(p, location.href).href; };
  function script(src) { return new Promise(function (ok, no) { var s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = function () { no(new Error('the reader did not load')); }; document.head.appendChild(s); }); }
  async function worker() {
    if (W) return W;
    if (!window.Tesseract) await script(abs('ocr/tesseract.min.js'));
    var b64 = await (await fetch(abs('ocr/eng-traineddata-gz.b64.txt'))).text(), bin = atob(b64.trim()), data = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) data[i] = bin.charCodeAt(i);
    W = await window.Tesseract.createWorker([{ code: 'eng', data: data }], 1, { workerPath: abs('ocr/worker.min.js'), corePath: abs('ocr/'), workerBlobURL: false, cacheMethod: 'none',
      logger: function (m) { if (onProg && m && typeof m.progress === 'number') onProg(m.status, m.progress); } });
    return W;
  }
  // easier to read: grayscale, dark screenshots flipped to dark on light, small ones enlarged; second try in pure black and white
  function prep(img, hard) {
    var nw = img.naturalWidth, nh = img.naturalHeight, sc = hard ? (nw < 1400 ? 2.2 : 1.5) : nw < 1000 ? 2 : 1;
    sc = Math.min(sc, Math.sqrt(16e6 / (nw * nh))); // phones refuse very large canvases
    var c = document.createElement('canvas'); c.width = Math.round(nw * sc); c.height = Math.round(nh * sc);
    var x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(img, 0, 0, c.width, c.height);
    var d = x.getImageData(0, 0, c.width, c.height), p = d.data, sum = 0, i;
    for (i = 0; i < p.length; i += 4) { var g = .299 * p[i] + .587 * p[i + 1] + .114 * p[i + 2]; p[i] = p[i + 1] = p[i + 2] = g; sum += g; }
    if (sum / (p.length / 4) < 128) for (i = 0; i < p.length; i += 4) p[i] = p[i + 1] = p[i + 2] = 255 - p[i];
    if (hard) for (i = 0; i < p.length; i += 4) p[i] = p[i + 1] = p[i + 2] = p[i] < 150 ? 0 : 255;
    x.putImageData(d, 0, 0); return { canvas: c, scale: sc };
  }
  // mode 4 reads the page as one column of lines, mode 11 looks for text anywhere: together they cope with rows whose badges sit between two lines
  async function readLines(w, P, mode) {
    if (w.setParameters) await w.setParameters({ tessedit_pageseg_mode: mode });
    var r = await w.recognize(P.canvas), lines = [], gap = P.canvas.width * .06;
    (r.data.lines || []).forEach(function (l) {
      var ws = (l.words || []).filter(function (x) { return x.text && x.text.trim(); }), seg = null;
      ws.forEach(function (x) { // a wide gap starts a new column
        if (seg && x.bbox.x0 - seg.x1 <= gap) { seg.text += ' ' + x.text; seg.x1 = x.bbox.x1; seg.y0 = Math.min(seg.y0, x.bbox.y0); seg.y1 = Math.max(seg.y1, x.bbox.y1); }
        else { if (seg) lines.push(seg); seg = { text: x.text, x0: x.bbox.x0, y0: x.bbox.y0, x1: x.bbox.x1, y1: x.bbox.y1 }; }
      }); if (seg) lines.push(seg);
    });
    lines.forEach(function (l) { l.x0 /= P.scale; l.x1 /= P.scale; l.y0 /= P.scale; l.y1 /= P.scale; }); return lines;
  }
  async function readImage(file, X, prog) {
    var url = URL.createObjectURL(file);
    try {
      var img = new Image(); await new Promise(function (ok, no) { img.onload = ok; img.onerror = function () { no(new Error('That file is not a picture.')); }; img.src = url; });
      var pass = 0; onProg = function (st, p) { if (/recogniz/i.test(st)) prog(pass === 2 ? .65 + p * .33 : .3 + p * .33, pass === 2 ? 'Taking a closer look…' : 'Reading the names…'); else if (!pass) prog(p * .3, 'Loading the reader (first time only)…'); };
      var w = await Promise.race([worker(), new Promise(function (_, no) { setTimeout(function () { no(new Error('The reader took too long to load. Check your connection, or type the names instead.')); }, 90000); })]);
      pass = 1; var l1 = await readLines(w, prep(img), '4'), found = findPlayers(l1, X); window.FCImport.lines = l1; // kept for a look when a picture reads badly
      pass = 2; try { // names one look misses, the other often catches
        var f2 = findPlayers(await readLines(w, prep(img, true), '11'), X), have = {}; found.forEach(function (f) { have[f.id] = f; });
        f2.forEach(function (f) { if (!have[f.id]) found.push(f); else if (have[f.id].chk && !f.chk) have[f.id].chk = false; });
        found.sort(function (p, q) { return p.y - q.y || p.x - q.x; });
      } catch (e) { /* the first look is enough */ }
      return found;
    } finally { URL.revokeObjectURL(url); onProg = null; }
  }

  // ---------- the screen ----------
  var CSS = '#fci{position:fixed;inset:0;z-index:2147483000;background:var(--bg);color:var(--ink);display:flex;flex-direction:column;font:400 15px/1.45 "DM Sans",system-ui,sans-serif}' +
    '#fci *{box-sizing:border-box}#fci .fi-top{display:flex;align-items:center;gap:10px;padding:calc(10px + env(safe-area-inset-top)) 16px 10px;border-bottom:1px solid var(--line)}#fci .fi-top h2{flex:1;margin:0;font:800 18px/1.2 "DM Sans",system-ui,sans-serif;letter-spacing:-.01em;text-transform:none}' +
    '#fci .fi-body{flex:1;overflow-y:auto;overscroll-behavior:contain;-webkit-overflow-scrolling:touch}#fci .fi-in{max-width:760px;margin:0 auto;padding:16px 16px 28px;display:flex;flex-direction:column;gap:14px}' +
    '#fci .fi-lead{margin:0;color:var(--muted)}#fci .fi-card{border:1px solid var(--line);background:var(--card);border-radius:16px;padding:14px}#fci .fi-card.me{border-color:var(--accent-line)}' +
    '#fci label.fi-l{display:block;font-size:12.5px;font-weight:700;color:var(--muted);margin:0 0 6px}#fci input[type=text],#fci textarea{width:100%;min-height:46px;padding:10px 12px;border-radius:12px;border:1px solid var(--line);background:var(--card-2);color:var(--ink);font:inherit;font-size:16px;outline:none}#fci textarea{min-height:96px;resize:vertical}' +
    '#fci input:focus,#fci textarea:focus{border-color:var(--accent)}#fci button{font:700 14px/1.2 "DM Sans",system-ui,sans-serif;cursor:pointer;letter-spacing:0;text-transform:none}#fci button:focus-visible,#fci .fi-file:focus-within{outline:2px solid var(--accent);outline-offset:2px}' +
    '#fci .fi-b{font-weight:700;font-size:14px;min-height:44px;padding:0 14px;border-radius:12px;border:1px solid var(--line);background:var(--card-2);color:var(--ink);display:inline-flex;align-items:center;justify-content:center;gap:8px}#fci .fi-b.p{background:var(--accent);border-color:var(--accent);color:var(--on-accent)}#fci .fi-b[disabled]{opacity:.45;cursor:default}#fci .fi-x{border:0;background:transparent;color:var(--muted);width:44px;height:44px;font-size:24px;border-radius:12px}' +
    '#fci .fi-row{display:flex;gap:8px;flex-wrap:wrap}#fci .fi-row>.fi-b{flex:1 1 130px}#fci .fi-file{position:relative;overflow:hidden}#fci .fi-file input{position:absolute;inset:0;opacity:0;cursor:pointer;font-size:0}' +
    '#fci .fi-seg{display:flex;gap:4px;padding:4px;border:1px solid var(--line);border-radius:12px;background:var(--card-2)}#fci .fi-seg button{flex:1;text-align:center;justify-content:center;min-height:38px;border:0;border-radius:9px;background:transparent;color:var(--muted);padding:0 6px}#fci .fi-seg button[aria-pressed=true]{background:var(--accent);color:var(--on-accent)}#fci .fi-set{display:grid;gap:12px;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));margin-top:12px}' +
    '#fci .fi-h{display:flex;align-items:center;gap:8px;margin-bottom:10px}#fci .fi-h input{flex:1;font-weight:700}#fci .fi-tag{font-size:11.5px;font-weight:800;color:var(--on-accent);background:var(--accent);padding:4px 9px;border-radius:999px;white-space:nowrap}' +
    '#fci .fi-ps{display:flex;flex-wrap:wrap;gap:6px;margin:12px 0 0;padding:0;list-style:none}#fci .fi-ps li{display:inline-flex;align-items:center;gap:6px;min-height:36px;padding:0 2px 0 10px;border:1px solid var(--line);border-radius:10px;background:var(--card-2);font-size:14px;font-weight:600}#fci .fi-ps small{font-size:11px;font-weight:800}#fci .fi-ps li.chk{border-color:var(--even,#FFC24B)}#fci .fi-ps li.chk .fi-ok{color:var(--even,#FFC24B)}' +
    '#fci .fi-ps button{border:0;background:transparent;color:var(--muted);min-width:32px;height:36px;font-size:18px;padding:0}#fci .fi-ps button.fi-ok{font-size:12.5px;padding:0 4px;min-width:0;text-decoration:underline}#fci .fi-note{margin:10px 0 0;font-size:13px;color:var(--muted)}#fci .fi-err{margin:10px 0 0;color:var(--lose,#FF5D73);font-weight:600;font-size:14px}' +
    '#fci .fi-bar{height:8px;border-radius:99px;background:var(--card-2);overflow:hidden;margin-top:10px}#fci .fi-bar i{display:block;height:100%;background:var(--accent);border-radius:99px;transition:width .25s}#fci .fi-add{position:relative;margin-top:10px}#fci .fi-sg{list-style:none;margin:6px 0 0;padding:0;border:1px solid var(--line);border-radius:12px;overflow:hidden}#fci .fi-sg button{display:flex;gap:8px;align-items:center;width:100%;min-height:44px;padding:0 12px;border:0;border-top:1px solid var(--line);background:var(--card-2);color:var(--ink);text-align:left;font-weight:600}#fci .fi-sg li:first-child button{border-top:0}#fci .fi-sg small{color:var(--muted);font-weight:600}' +
    '#fci .fi-ft{border-top:1px solid var(--line);padding:12px 16px calc(12px + env(safe-area-inset-bottom));display:flex;gap:10px;align-items:center;justify-content:center;background:var(--bg)}#fci .fi-ft>div{max-width:728px;width:100%;display:flex;gap:12px;align-items:center}#fci .fi-ft p{flex:1;margin:0;font-size:13px;color:var(--muted)}#fci details summary{cursor:pointer;font-weight:700;color:var(--muted);font-size:13.5px;margin-top:12px}#fci .fi-mini{display:grid;grid-template-columns:repeat(auto-fill,minmax(130px,1fr));gap:8px;margin-top:10px}#fci .fi-step{display:flex;align-items:center;justify-content:space-between;gap:6px;border:1px solid var(--line);border-radius:10px;padding:2px 4px 2px 10px;font-weight:700;font-size:13px}#fci .fi-step span{display:flex;align-items:center}#fci .fi-step button{border:0;background:transparent;color:var(--accent);width:36px;height:40px;font-size:20px}' +
    '@media (prefers-reduced-motion:reduce){#fci .fi-bar i{transition:none}}';

  function open(o) {
    if (document.getElementById('fci')) return;
    if (!document.getElementById('fci-css')) { var st = document.createElement('style'); st.id = 'fci-css'; st.textContent = CSS; document.head.appendChild(st); }
    var X = buildIndex(o.players, o.sport), P = {}; o.players.forEach(function (p) { P[p.id] = p; });
    var D = o.draft || load() || { name: '', teams: [{ name: '', ps: [] }, { name: '', ps: [] }], cfg: {}, slots: null };
    o.cfg.forEach(function (c) { if (!D.cfg[c.key]) D.cfg[c.key] = c.def; });
    if (o.slots && !D.slots) { D.slots = {}; o.slots.forEach(function (s) { D.slots[s[0]] = s[2]; }); }
    D.teams.forEach(function (t) { t.ps = (t.ps || []).filter(function (p) { return P[p.id]; }); });
    var ui = D.teams.map(function () { return {}; }), busy = false, prev = document.activeElement, sv = o.scrollRoot || document.documentElement, ov = sv.style.overflow, closed = false;
    var root = document.createElement('div'); root.id = 'fci'; root.setAttribute('role', 'dialog'); root.setAttribute('aria-modal', 'true'); root.setAttribute('aria-label', 'Build your league');
    document.body.appendChild(root); sv.style.overflow = 'hidden';
    function load() { try { return JSON.parse(localStorage.getItem(o.draftKey) || 'null'); } catch (e) { return null; } }
    function keep() { if (o.draft) return; try { localStorage.setItem(o.draftKey, JSON.stringify(D)); } catch (e) { /* private window */ } }
    var full = function (t) { return t.ps.length >= 5; };
    var where = function (id, not) { for (var i = 0; i < D.teams.length; i++) if (i !== not && D.teams[i].ps.some(function (p) { return p.id === id; })) return i; return -1; };
    var tname = function (i) { return D.teams[i].name.trim() || (i ? 'Team ' + (i + 1) : 'My team'); };

    function shell() {
      root.innerHTML = '<div class="fi-top"><h2>' + (o.draft ? 'Update your league' : 'Build your league') + '</h2><button type="button" class="fi-x" data-fi="close" aria-label="Close">×</button></div><div class="fi-body"><div class="fi-in">' +
        '<p class="fi-lead">Works with a league on any site or app. Open a team\'s roster there, take a screenshot, and add it here. The names are read on your device: nothing is uploaded.</p>' +
        '<div class="fi-card"><label class="fi-l" for="fi-name">League name</label><input type="text" id="fi-name" maxlength="60" autocomplete="off" placeholder="My league" value="' + esc(D.name) + '"><div class="fi-set">' +
        o.cfg.map(function (c) { return '<div><span class="fi-l" style="display:block;font-size:12.5px;font-weight:700;color:var(--muted);margin-bottom:6px">' + esc(c.label) + '</span><div class="fi-seg" role="group" aria-label="' + esc(c.label) + '">' + c.opts.map(function (x) { return '<button type="button" data-fi="cfg" data-k="' + c.key + '" data-v="' + x[0] + '" aria-pressed="' + (String(D.cfg[c.key]) === String(x[0])) + '">' + esc(x[1]) + '</button>'; }).join('') + '</div></div>'; }).join('') + '</div>' +
        (o.slots ? '<details><summary>Starting lineup</summary><div class="fi-mini">' + o.slots.map(function (s) { return '<div class="fi-step">' + esc(s[1]) + '<span><button type="button" data-fi="slot" data-k="' + s[0] + '" data-d="-1" aria-label="Fewer ' + esc(s[1]) + '">−</button><b id="fi-s-' + s[0] + '">' + D.slots[s[0]] + '</b><button type="button" data-fi="slot" data-k="' + s[0] + '" data-d="1" aria-label="More ' + esc(s[1]) + '">+</button></span></div>'; }).join('') + '</div></details>' : '') + '</div>' +
        '<div id="fi-teams" style="display:flex;flex-direction:column;gap:14px"></div><button type="button" class="fi-b" data-fi="team">+ Add another team</button></div></div>' +
        '<div class="fi-ft"><div><p id="fi-sum" aria-live="polite"></p><button type="button" class="fi-b p" data-fi="save" id="fi-save">Save league</button></div></div>';
      D.teams.forEach(function (_, i) { card(i); }); sum();
    }
    function card(i) {
      var t = D.teams[i], u = ui[i], el = document.getElementById('fi-t' + i), box = document.getElementById('fi-teams');
      if (!el) { el = document.createElement('div'); el.id = 'fi-t' + i; el.className = 'fi-card' + (i ? '' : ' me'); box.appendChild(el); }
      var list = t.ps.map(function (p, k) { return [p, k]; }).sort(function (a, b) { return o.rank(P[a[0].id]) - o.rank(P[b[0].id]) || (P[b[0].id].v || 0) - (P[a[0].id].v || 0); });
      var chk = t.ps.filter(function (p) { return p.chk; }).length;
      el.innerHTML = '<div class="fi-h"><input type="text" data-fi-name="' + i + '" maxlength="40" autocomplete="off" aria-label="' + (i ? 'Team ' + (i + 1) + ' name' : 'Your team name') + '" placeholder="' + (i ? 'Team ' + (i + 1) : 'My team') + '" value="' + esc(t.name) + '">' + (i ? '<button type="button" class="fi-x" data-fi="rm" data-i="' + i + '" aria-label="Remove this team">×</button>' : '<span class="fi-tag">You</span>') + '</div>' +
        (u.read ? '<p class="fi-note" style="margin:0" role="status" data-fi-msg="1">' + esc(u.read.msg) + '</p><div class="fi-bar"><i style="width:' + Math.round(u.read.p * 100) + '%"></i></div>' :
          '<div class="fi-row"><label class="fi-b' + (t.ps.length ? '' : ' p') + ' fi-file"><span>' + (t.ps.length ? 'Add screenshot' : 'Add screenshots') + '</span><input type="file" accept="image/*" multiple data-fi-file="' + i + '" aria-label="Add screenshots of ' + esc(tname(i)) + '"></label><button type="button" class="fi-b" data-fi="paste" data-i="' + i + '" aria-expanded="' + !!u.paste + '">Paste text</button>' + (t.ps.length ? '<button type="button" class="fi-b" data-fi="clr" data-i="' + i + '">' + (u.sure ? 'Tap again to clear' : 'Clear team') + '</button>' : '') + '</div>') +
        (u.paste ? '<div style="margin-top:10px"><label class="fi-l" for="fi-px' + i + '">Paste the roster, or type names (one per line or with commas)</label><textarea id="fi-px' + i + '">' + esc(u.text || '') + '</textarea><div class="fi-row" style="margin-top:8px"><button type="button" class="fi-b p" data-fi="use" data-i="' + i + '">Find the players</button></div></div>' : '') +
        '<div class="fi-add"><input type="text" data-fi-q="' + i + '" autocomplete="off" autocapitalize="words" spellcheck="false" aria-label="Add a player to ' + esc(tname(i)) + '" placeholder="Type a player\'s name to add him"><div data-fi-sg="' + i + '"></div></div>' +
        (u.err ? '<p class="fi-err" role="alert">' + esc(u.err) + '</p>' : '') + (u.note ? '<p class="fi-note" role="status">' + esc(u.note) + '</p>' : '') +
        (chk ? '<p class="fi-note">Check the marked name' + (chk > 1 ? 's' : '') + ': more than one player fits. Tap "ok" if it is right, or × to remove.</p>' : '') +
        (t.ps.length ? '<ul class="fi-ps">' + list.map(function (x) { var p = P[x[0].id], pos = Array.isArray(p.p) ? p.p[0] : p.p; return '<li' + (x[0].chk ? ' class="chk"' : '') + '><small style="color:' + o.color(p) + '">' + esc(pos) + '</small>' + esc(p.n) + (x[0].chk ? '<button type="button" class="fi-ok" data-fi="ok" data-i="' + i + '" data-id="' + esc(p.id) + '" aria-label="' + esc(p.n) + ' is right">ok</button>' : '') + '<button type="button" data-fi="del" data-i="' + i + '" data-id="' + esc(p.id) + '" aria-label="Remove ' + esc(p.n) + '">×</button></li>'; }).join('') + '</ul>' : '');
    }
    function sum() {
      var n = D.teams.filter(full).length, me = full(D.teams[0]), s = document.getElementById('fi-sum'), b = document.getElementById('fi-save'); if (!s) return;
      s.textContent = !me ? 'Add at least 5 players to your team.' : n < 2 ? 'Add at least one more team, so there is someone to trade with.' : n + ' teams ready. ' + 'The more teams you add, the better the advice.';
      b.disabled = busy || !me || n < 2;
    }
    function put(i, list, src) { // players found -> the team, without doubles
      var t = D.teams[i], u = ui[i], added = 0, other = {}, had = 0;
      list.forEach(function (f) {
        if (t.ps.some(function (p) { return p.id === f.id; })) { had++; return; }
        var w = where(f.id, i); if (w >= 0) { other[w] = (other[w] || 0) + 1; return; }
        t.ps.push(f.chk ? { id: f.id, chk: 1 } : { id: f.id }); added++;
      });
      var note = []; if (added) note.push('Added ' + added + ' player' + (added > 1 ? 's' : '') + '.'); if (!added && had) note.push('These players are already on this team.');
      Object.keys(other).forEach(function (w) { note.push(other[w] + (other[w] > 1 ? ' are' : ' is') + ' already on ' + tname(+w) + ', so not added here.'); });
      u.note = note.join(' '); u.err = !list.length ? (src === 'shot' ? 'No player names found in that picture. Use a screenshot of the roster page, where the names are easy to read, or type them.' : 'No players found in that text. Check the spelling, or add them one by one below.') : '';
      keep(); return added;
    }
    async function shots(i, files) {
      if (busy) { ui[i].err = 'One moment, still reading the last picture.'; card(i); return; }
      busy = true; ui[i].err = ui[i].note = ''; var all = [], seen = {}, err = '';
      for (var k = 0; k < files.length; k++) {
        var tag = files.length > 1 ? 'Picture ' + (k + 1) + ' of ' + files.length + ': ' : '', last = -1;
        var prog = function (p, m) { var v = Math.round(p * 50); if (v === last || closed) return; last = v; var r = ui[i].read = { p: (k + p) / files.length, msg: tag + m }, el = document.getElementById('fi-t' + i), bar = el && el.querySelector('.fi-bar i'); if (bar) { bar.style.width = Math.round(r.p * 100) + '%'; el.querySelector('[data-fi-msg]').textContent = r.msg; } else if (el) card(i); };
        prog(0.01, 'Opening…'); sum();
        try { (await readImage(files[k], X, prog)).forEach(function (f) { if (!seen[f.id]) { seen[f.id] = 1; all.push(f); } }); } catch (e) { err = (e && e.message) || 'Could not read that picture.'; }
        if (closed) return;
      }
      busy = false; ui[i].read = null; put(i, all, 'shot'); if (err && !all.length) ui[i].err = err; card(i); sum(); if (o.toast && all.length) o.toast('Found ' + all.length + ' player' + (all.length > 1 ? 's' : ''));
    }
    function suggest(i, q) {
      var el = root.querySelector('[data-fi-sg="' + i + '"]'); if (!el) return; var w = ntok(q); if (!w.length || w.join('').length < 2) { el.innerHTML = ''; return; }
      var L = X.list.filter(function (e) { return w.every(function (x, k) { return e.t.some(function (t) { return k === w.length - 1 ? t.indexOf(x) === 0 : t.indexOf(x) === 0; }); }) && !D.teams[i].ps.some(function (p) { return p.id === e.a.id; }); }).sort(function (a, b) { return (b.a.v || 0) - (a.a.v || 0); }).slice(0, 6);
      el.innerHTML = L.length ? '<ul class="fi-sg">' + L.map(function (e) { var wh = where(e.a.id, i); return '<li><button type="button" data-fi="pick" data-i="' + i + '" data-id="' + esc(e.a.id) + '">' + esc(e.a.n) + ' <small>' + esc([Array.isArray(e.a.p) ? e.a.p.join('/') : e.a.p, e.a.t].filter(Boolean).join(' · ')) + (wh >= 0 ? ' · on ' + esc(tname(wh)) : '') + '</small></button></li>'; }).join('') + '</ul>' : '<p class="fi-note">No player with that name.</p>';
    }
    function close(done) { if (closed) return; closed = true; document.removeEventListener('keydown', key, true); root.remove(); sv.style.overflow = ov; if (prev && prev.focus) try { prev.focus({ preventScroll: true }); } catch (e) { /* gone */ } if (!done && o.onClose) o.onClose(); }
    function key(e) {
      if (e.key === 'Escape') { e.stopPropagation(); close(); return; }
      if (e.key === 'Tab') { var f = [].slice.call(root.querySelectorAll('button:not([disabled]),input,textarea,summary')).filter(function (x) { return x.offsetParent; }), a = f[0], z = f[f.length - 1]; if (!f.length) return; if (!root.contains(document.activeElement)) { e.preventDefault(); a.focus(); } else if (e.shiftKey && document.activeElement === a) { e.preventDefault(); z.focus(); } else if (!e.shiftKey && document.activeElement === z) { e.preventDefault(); a.focus(); } }
    }
    ['click', 'pointerdown', 'pointerup', 'touchstart', 'touchend', 'mousedown', 'mouseup', 'keyup', 'submit'].forEach(function (ev) { root.addEventListener(ev, function (e) { e.stopPropagation(); }, { passive: true }); });
    root.addEventListener('click', function (e) {
      var b = e.target.closest('[data-fi]'); if (!b) return; var a = b.dataset.fi, i = +b.dataset.i;
      if (a === 'close') close();
      else if (a === 'cfg') { D.cfg[b.dataset.k] = b.dataset.v; b.parentNode.querySelectorAll('button').forEach(function (x) { x.setAttribute('aria-pressed', String(x === b)); }); keep(); }
      else if (a === 'slot') { var k = b.dataset.k, v = Math.max(0, Math.min(9, D.slots[k] + (+b.dataset.d))); D.slots[k] = v; document.getElementById('fi-s-' + k).textContent = v; keep(); }
      else if (a === 'team') { D.teams.push({ name: '', ps: [] }); ui.push({}); card(D.teams.length - 1); keep(); sum(); document.getElementById('fi-t' + (D.teams.length - 1)).scrollIntoView({ block: 'start', behavior: 'smooth' }); }
      else if (a === 'rm') { if (busy) return; D.teams.splice(i, 1); ui.splice(i, 1); document.getElementById('fi-teams').innerHTML = ''; D.teams.forEach(function (_, j) { card(j); }); keep(); sum(); }
      else if (a === 'paste') { ui[i].paste = !ui[i].paste; card(i); if (ui[i].paste) document.getElementById('fi-px' + i).focus(); }
      else if (a === 'use') { var ta = document.getElementById('fi-px' + i); ui[i].text = ta.value; var n = put(i, findPlayers(textLines(ta.value), X, true), 'text'); if (n) { ui[i].paste = false; ui[i].text = ''; } card(i); sum(); }
      else if (a === 'clr') { if (!ui[i].sure) { ui[i].sure = true; card(i); setTimeout(function () { if (!closed && ui[i] && ui[i].sure) { ui[i].sure = false; if (!ui[i].read) card(i); } }, 3500); } else { ui[i] = {}; D.teams[i].ps = []; keep(); card(i); sum(); } }
      else if (a === 'del' || a === 'ok') { D.teams[i].ps = D.teams[i].ps.filter(function (p) { if (String(p.id) !== b.dataset.id) return true; delete p.chk; return a === 'ok'; }); ui[i].note = ''; keep(); card(i); sum(); }
      else if (a === 'pick') { var id = null; o.players.some(function (p) { if (String(p.id) === b.dataset.id) { id = p.id; return true; } }); var w = where(id, i); if (w >= 0) D.teams[w].ps = D.teams[w].ps.filter(function (p) { return p.id !== id; }); D.teams[i].ps.push({ id: id }); ui[i].err = ''; ui[i].note = w >= 0 ? P[id].n + ' moved here from ' + tname(w) + '.' : ''; keep(); if (w >= 0) card(w); card(i); sum(); var q = root.querySelector('[data-fi-q="' + i + '"]'); if (q) q.focus(); }
      else if (a === 'save') {
        if (b.disabled) return; D.name = D.name.trim(); var out = { name: D.name || 'My league', cfg: D.cfg, slots: D.slots, teams: D.teams.map(function (t, j) { return { name: tname(j), ids: t.ps.map(function (p) { return p.id; }), me: j === 0 }; }).filter(function (t) { return t.me || t.ids.length >= 5; }) };
        if (o.onSave(out, D) !== false) { try { localStorage.removeItem(o.draftKey); } catch (x) { /* private window */ } close(true); }
      }
    });
    root.addEventListener('input', function (e) { e.stopPropagation(); var t = e.target; if (t.id === 'fi-name') { D.name = t.value; keep(); } else if (t.dataset.fiName != null) { D.teams[+t.dataset.fiName].name = t.value; keep(); } else if (t.dataset.fiQ != null) suggest(+t.dataset.fiQ, t.value); });
    root.addEventListener('change', function (e) { e.stopPropagation(); var t = e.target; if (t.dataset.fiFile != null && t.files && t.files.length) { var fs = [].slice.call(t.files, 0, 6); shots(+t.dataset.fiFile, fs); } });
    root.addEventListener('keydown', function (e) { if (e.key === 'Enter' && e.target.dataset && e.target.dataset.fiQ != null) { var f = root.querySelector('[data-fi-sg="' + e.target.dataset.fiQ + '"] button'); if (f) { e.preventDefault(); f.click(); } } if (e.key !== 'Escape' && e.key !== 'Tab') e.stopPropagation(); });
    document.addEventListener('keydown', key, true);
    shell(); var x = root.querySelector('.fi-x'); if (x) x.focus({ preventScroll: true });
  }
  window.FCImport = { open: open, buildIndex: buildIndex, findPlayers: findPlayers, textLines: textLines, readImage: readImage };
})();
