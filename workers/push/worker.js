/* fair-catch-push: phone notifications for the Fair Catch app.
   A separate small server, so the main account server (fair-catch-yahoo) is never touched by it.

   Routes (called from the app, the session token from the main server in "Authorization: Bearer"):
     GET  /push/key          the public key the phone needs to subscribe
     POST /push/subscribe    { sub }  save this phone for the signed-in user
     POST /push/unsubscribe  { endpoint }
     POST /push/test         send a test notification to the signed-in user's phones
     POST /push/watch        { sport: 'nba', k, list: [{id, n}] }  the basketball page's watchlist (k: 0 points, 1 dynasty, 2 9-cat)
     GET  /push/discord      the user's Discord channels;  POST /push/discord { league_id, hook }  ;  POST /push/discord/remove { league_id }
   Every hour (cron):
     - starts the site's data refresh on GitHub (see freshen)
     - a player on your Scouting list moved 10% or more in value this week
     - a trade went through in one of your Sleeper, MyFantasyLeague or Fleaflicker leagues
     - a player on your basketball watchlist moved 10% or more since the last alert, or was ruled out
     - Discord: each trade in a league whose commissioner added a channel (Sleeper, MyFantasyLeague
       or Fleaflicker), with Fair Catch grades, and a power ranking every Tuesday. It only ever posts to
       discord.com webhook addresses.
   MyFantasyLeague and Fleaflicker leagues are read through the main server (the MAIN service binding),
   which already knows how to read them and keeps a short copy.
   It reads the same database as the main server: the sessions table to know who is signed in, and user_data
   (the settings the app syncs) to know each user's Scouting list and leagues. Its own tables start with push_. */

const SITE = 'https://amit20b.github.io/fair-catch/';
// only the real browser push services: the server never posts to any other address
const PUSH_HOST = /^https:\/\/(fcm\.googleapis\.com|[a-z0-9.-]+\.push\.apple\.com|updates\.push\.services\.mozilla\.com|[a-z0-9.-]+\.notify\.windows\.com)\//;
const APP_ORIGINS = ['https://amit20b.github.io']; // only domains we own
const enc = new TextEncoder();
const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)), (c) => c.charCodeAt(0));
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const sha = async (s) => hex(await crypto.subtle.digest('SHA-256', enc.encode(s)));
const cat = (...a) => { const n = a.reduce((s, x) => s + x.length, 0), o = new Uint8Array(n); let i = 0; for (const x of a) { o.set(x, i); i += x.length; } return o; };

/* the free plan allows 50 outside calls and 32 calls to other servers per run: the hourly run counts its own
   and skips what does not fit (it is picked up the next hour) */
let RUN = null;
const EXT_MAX = 44, MAIN_MAX = 28;
// every outside call says who is asking (the platforms ask apps to send a fixed name)
const UA = 'FairCatch/1.0 (+https://amit20b.github.io/fair-catch/)';
function ext(url, opt) {
  if (RUN) { if (RUN.ext >= EXT_MAX) return Promise.reject(new Error('over this run\'s budget')); RUN.ext++; }
  const o = { ...(opt || {}) }; o.headers = new Headers(o.headers || {}); if (!o.headers.has('User-Agent')) o.headers.set('User-Agent', UA);
  return fetch(url, o);
}
async function mainLeague(env, kind, id, season) {
  const path = { mfl: '/mfl/league', ff: '/ff/league' }[kind], key = kind + '|' + id + '|' + (season || '');
  if (!path || !env.MAIN) return null;
  if (RUN && RUN.memo.has(key)) return RUN.memo.get(key);
  if (RUN && RUN.main >= MAIN_MAX) return null;
  if (RUN) RUN.main++;
  let out = null;
  try {
    const r = await env.MAIN.fetch(new Request(`https://fair-catch-yahoo.internal${path}?id=${encodeURIComponent(id)}&season=${encodeURIComponent(season || '')}`, { headers: { Origin: 'https://amit20b.github.io', Accept: 'application/json' } }));
    out = r.ok ? await r.json() : null;
  } catch (e) {}
  if (RUN) RUN.memo.set(key, out);
  return out;
}
const cors = (req) => { const o = req.headers.get('Origin') || ''; return APP_ORIGINS.includes(o) ? { 'Access-Control-Allow-Origin': o, 'Access-Control-Allow-Headers': 'Authorization, Content-Type', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Vary': 'Origin' } : {}; };
const json = (req, body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...cors(req) } });

async function tables(D) {
  await D.batch([
    D.prepare('CREATE TABLE IF NOT EXISTS push_keys (id INTEGER PRIMARY KEY, pub TEXT NOT NULL, priv TEXT NOT NULL)'),
    D.prepare('CREATE TABLE IF NOT EXISTS push_subs (endpoint TEXT PRIMARY KEY, user_id INTEGER NOT NULL, p256dh TEXT NOT NULL, auth TEXT NOT NULL, created INTEGER NOT NULL)'),
    D.prepare('CREATE TABLE IF NOT EXISTS push_sent (user_id INTEGER NOT NULL, k TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (user_id, k))'),
    D.prepare('CREATE TABLE IF NOT EXISTS push_watch (user_id INTEGER NOT NULL, sport TEXT NOT NULL, k INTEGER NOT NULL, list TEXT NOT NULL, updated INTEGER NOT NULL, PRIMARY KEY (user_id, sport))'),
    D.prepare("CREATE TABLE IF NOT EXISTS push_wstate (user_id INTEGER NOT NULL, sport TEXT NOT NULL, pid TEXT NOT NULL, v REAL NOT NULL, inj TEXT NOT NULL DEFAULT '', PRIMARY KEY (user_id, sport, pid))"),
    D.prepare('CREATE TABLE IF NOT EXISTS push_discord (user_id INTEGER NOT NULL, league_id TEXT NOT NULL, name TEXT NOT NULL, hook TEXT NOT NULL, created INTEGER NOT NULL, PRIMARY KEY (user_id, league_id))'),
  ]);
}
// the signing keys are made once, on this server, and the private one never leaves the database
async function vapid(D) {
  const row = await D.prepare('SELECT pub, priv FROM push_keys WHERE id = 1').first();
  if (row) return { pub: row.pub, priv: await crypto.subtle.importKey('jwk', JSON.parse(row.priv), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']) };
  const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const pub = b64u(await crypto.subtle.exportKey('raw', kp.publicKey)), priv = JSON.stringify(await crypto.subtle.exportKey('jwk', kp.privateKey));
  await D.prepare('INSERT OR IGNORE INTO push_keys (id, pub, priv) VALUES (1, ?1, ?2)').bind(pub, priv).run();
  return vapid(D);
}
async function userOf(req, D) {
  const a = req.headers.get('Authorization') || ''; if (!a.startsWith('Bearer ')) return null;
  const s = await D.prepare('SELECT user_id FROM sessions WHERE hash = ?1 AND expires > ?2').bind(await sha(a.slice(7).trim()), Date.now()).first();
  return s ? s.user_id : null;
}

/* ---------- sending: RFC 8291 encryption (aes128gcm) and RFC 8292 VAPID ---------- */
async function hmac(key, data) { const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']); return new Uint8Array(await crypto.subtle.sign('HMAC', k, data)); }
async function encrypt(sub, payload) {
  const uaPub = unb64u(sub.p256dh), auth = unb64u(sub.auth);
  const eph = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const asPub = new Uint8Array(await crypto.subtle.exportKey('raw', eph.publicKey));
  const uaKey = await crypto.subtle.importKey('raw', uaPub, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const secret = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, eph.privateKey, 256));
  const prkKey = await hmac(auth, secret);
  const ikm = (await hmac(prkKey, cat(enc.encode('WebPush: info\0'), uaPub, asPub, new Uint8Array([1])))).slice(0, 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const prk = await hmac(salt, ikm);
  const cek = (await hmac(prk, cat(enc.encode('Content-Encoding: aes128gcm\0'), new Uint8Array([1])))).slice(0, 16);
  const nonce = (await hmac(prk, cat(enc.encode('Content-Encoding: nonce\0'), new Uint8Array([1])))).slice(0, 12);
  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, cat(enc.encode(payload), new Uint8Array([2]))));
  const rs = new Uint8Array([0, 0, 16, 0]);
  return cat(salt, rs, new Uint8Array([asPub.length]), asPub, ct);
}
async function jwt(aud, priv) {
  const h = b64u(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const c = b64u(enc.encode(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: SITE })));
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, priv, enc.encode(h + '.' + c));
  return h + '.' + c + '.' + b64u(sig);
}
async function send(D, keys, sub, msg) {
  if (!PUSH_HOST.test(sub.endpoint || '')) return 0;
  const body = await encrypt(sub, JSON.stringify(msg));
  const r = await ext(sub.endpoint, { method: 'POST', headers: { 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', TTL: '86400', Urgency: 'normal', Authorization: `vapid t=${await jwt(new URL(sub.endpoint).origin, keys.priv)}, k=${keys.pub}` }, body });
  if (r.status === 404 || r.status === 410) await D.prepare('DELETE FROM push_subs WHERE endpoint = ?1').bind(sub.endpoint).run();
  return r.status;
}
async function sendUser(D, keys, uid, msg) {
  // the title is just the app name; the message is one line of text under it (no separate headline)
  if (msg.title && msg.title !== 'Fair Catch') msg = { ...msg, title: 'Fair Catch', body: msg.title.replace(/[.!]?$/, '.') + (msg.body ? ' ' + msg.body : '') };
  const subs = (await D.prepare('SELECT endpoint, p256dh, auth FROM push_subs WHERE user_id = ?1').bind(uid).all()).results || [];
  let ok = 0; for (const s of subs) { try { const st = await send(D, keys, s, msg); if (st >= 200 && st < 300) ok++; } catch (e) {} }
  return ok;
}

/* ---------- the hourly check ---------- */
async function once(D, uid, k) {
  const r = await D.prepare('INSERT OR IGNORE INTO push_sent (user_id, k, at) VALUES (?1, ?2, ?3)').bind(uid, k, Date.now()).run();
  return !!(r.meta && r.meta.changes);
}
const sj = (path) => ext('https://api.sleeper.app/v1' + path).then((r) => (r.ok ? r.json() : null)).catch(() => null);
/* ---------- Discord: a league's trades with grades, and a weekly power ranking ---------- */
const HOOK = /^https:\/\/(?:(?:ptb|canary)\.)?discord(?:app)?\.com\/api\/webhooks\/\d{5,30}\/[\w-]{20,120}$/;
const clean = (t) => String(t == null ? '' : t).replace(/[\u0000-\u001f<>@`*_~|\\[\]]/g, '').replace(/\s+/g, ' ').trim().slice(0, 60);
async function discord(hook, msg) {
  if (!HOOK.test(hook)) return 0;
  const r = await ext(hook, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'Fair Catch', avatar_url: SITE + 'icon-192.png', allowed_mentions: { parse: [] }, ...msg }) }).catch(() => null);
  return r ? r.status : 0;
}
const ORD = (n) => n + (['th', 'st', 'nd', 'rd'][n] || 'th');
function fmtOf(lg) {
  const rp = lg.roster_positions || [], qbs = rp.filter((x) => x === 'QB').length;
  return { dyn: (lg.settings || {}).type === 2, sf: rp.includes('SUPER_FLEX') || qbs >= 2, starters: rp.filter((x) => !['BN', 'IR', 'TAXI'].includes(x)).length || 9 };
}
// the same idea as the app: no plain sums, the best player in the deal is worth a premium
function sideScore(a, b) {
  const top = Math.max(1, ...a, ...b), f = (vs) => vs.reduce((s, v) => s + top * Math.pow(Math.max(0, v) / top, 1.3), 0);
  const sa = f(a), sb = f(b); return { sa, sb, d: (sa - sb) / Math.max(sa, sb, 1) };
}
const grade = (d) => (d >= 0.25 ? 'A+' : d >= 0.1 ? 'A' : d > -0.1 ? 'B' : d > -0.25 ? 'C' : 'D');
async function leagueInfo(id) {
  const [lg, rosters, users] = await Promise.all([sj('/league/' + id), sj(`/league/${id}/rosters`), sj(`/league/${id}/users`)]);
  if (!lg || !Array.isArray(rosters)) return null;
  const un = {}; (users || []).forEach((u) => { un[u.user_id] = (u.metadata && u.metadata.team_name) || u.display_name; });
  const team = {}; rosters.forEach((r) => { team[r.roster_id] = clean(un[r.owner_id]) || 'Team ' + r.roster_id; });
  return { lg, rosters, team, fmt: fmtOf(lg) };
}
const colOf = (fmt) => (fmt.dyn ? (fmt.sf ? 5 : 4) : (fmt.sf ? 3 : 2));
const pickItem = (season, round, fmt, V) => { const nm = `${season} ${ORD(+round)}`, v = V.k[nm]; return { n: nm, v: fmt.dyn && v ? +v[fmt.sf ? 1 : 0] || 0 : 0 }; };
// sides: [{ team, items: [{ n, v }] }]
function gradeEmbed(lgName, fmt, sides, V) {
  const sc = sideScore(sides[0].items.map((x) => x.v), sides[1].items.map((x) => x.v)), g = [grade(sc.d), grade(-sc.d)];
  const pct = Math.round(Math.abs(sc.d) * 100), win = sc.d > 0 ? 0 : 1;
  const fmtName = (fmt.dyn ? 'dynasty' : 'redraft') + (fmt.sf ? ' superflex' : ' 1QB');
  return { embeds: [{ title: 'Trade in ' + clean(lgName), url: SITE, color: 0xC6FF3D,
    description: sides.map((s, i) => `**${g[i]}** · **${s.team}** gets ${s.items.map((x) => x.n).join(', ')}`).join('\n') + '\n\n' +
      (pct < 10 ? `A fair trade: only ${pct}% apart.` : `${sides[win].team} wins this trade by ${pct}%.`),
    footer: { text: `Graded by Fair Catch · ${fmtName} values, ${V.u}` } }] };
}
// rows: [{ name, vals: [player values] }]
function powerEmbed(lgName, fmt, rows, week) {
  const n = fmt.starters + 3;
  const out = rows.map((r) => ({ name: r.name, v: r.vals.sort((a, b) => b - a).slice(0, n).reduce((s, x) => s + x, 0) })).sort((a, b) => b.v - a.v);
  const top = out[0] ? out[0].v || 1 : 1;
  return { embeds: [{ title: `Power ranking · ${clean(lgName)}`, url: SITE, color: 0x3DDC97,
    description: out.slice(0, 16).map((r, i) => `**${i + 1}.** ${r.name} · ${Math.round(r.v / top * 100)}`).join('\n'),
    footer: { text: `Week ${week} · each team's best ${n} players by Fair Catch value (the top team = 100)` } }] };
}
function tradeMsg(t, L, V) {
  const col = colOf(L.fmt);
  const sides = (t.roster_ids || []).map((rid) => {
    const got = Object.keys(t.adds || {}).filter((pid) => t.adds[pid] === rid).map((pid) => { const p = V.p[pid]; return p ? { n: clean(p[0]), v: +p[col] || 0 } : { n: 'a player', v: 0 }; });
    const pk = (t.draft_picks || []).filter((d) => d.owner_id === rid).map((d) => pickItem(d.season, d.round, L.fmt, V));
    return { team: L.team[rid], items: got.concat(pk) };
  }).filter((s) => s.items.length);
  return sides.length === 2 ? gradeEmbed(L.lg.name, L.fmt, sides, V) : null;
}
function powerMsg(L, V, week) {
  const col = colOf(L.fmt);
  return powerEmbed(L.lg.name, L.fmt, L.rosters.map((r) => ({ name: L.team[r.roster_id], vals: (r.players || []).map((pid) => (V.p[pid] ? +V.p[pid][col] || 0 : 0)) })), week);
}
/* MyFantasyLeague and Fleaflicker leagues come from the main server in a short shape: players by name */
const nkey = (n) => String(n || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[.'’`-]/g, '').replace(/\s+(jr|sr|ii|iii|iv|v)$/, '').replace(/\s+/g, ' ').trim();
function byName(V) {
  if (V._n) return V._n;
  const o = {}; Object.values(V.p).forEach((p) => { const k = nkey(p[0]); if (!o[k] || (+o[k][4] || 0) < (+p[4] || 0)) o[k] = p; });
  return (V._n = o);
}
function xFmt(L) {
  const s = L.slots || {}, n = (k) => +s[k] || 0;
  return { dyn: !!L.dyn, sf: n(7) > 0 || n(0) >= 2, starters: Object.keys(s).filter((k) => k !== '20' && k !== '21').reduce((a, k) => a + n(k), 0) || 9 };
}
const xTradeId = (t) => t.id || `${Math.round((+t.ts || 0) / 1000)}-${(t.sides || []).map((x) => x.rid).join('-')}`;
function xTradeMsg(t, L, V) {
  const fmt = xFmt(L), col = colOf(fmt), NV = byName(V), team = {};
  (L.teams || []).forEach((x) => { team[x.rid] = clean(x.name) || 'Team ' + x.rid; });
  const sides = (t.sides || []).map((x) => ({ team: team[x.rid] || 'Team ' + x.rid,
    items: (x.got || []).map((nm) => { const p = NV[nkey(nm)]; return { n: clean(nm), v: p ? +p[col] || 0 : 0 }; }).concat((x.pk || []).map((k) => pickItem(k[0], k[1], fmt, V))) })).filter((x) => x.items.length);
  return sides.length === 2 ? gradeEmbed(L.name, fmt, sides, V) : null;
}
function xPowerMsg(L, V) {
  const fmt = xFmt(L), col = colOf(fmt), NV = byName(V);
  return powerEmbed(L.name, fmt, (L.teams || []).map((t) => ({ name: clean(t.name) || 'Team ' + t.rid, vals: (t.p || []).map((x) => { const p = NV[nkey(x[0])]; return p ? +p[col] || 0 : 0; }) })), +L.week || 1);
}
const XLID = /^(mfl|ff)-(\d{1,12})$/;   // a league id in the app: mfl-12345, ff-12345
async function discordHourly(env, D, week) {
  const rows = (await D.prepare('SELECT user_id, league_id, name, hook FROM push_discord').all()).results || [];
  if (!rows.length) return;
  const V = await ext(SITE + 'api/nfl.json', { cf: { cacheTtl: 600 } }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  if (!V || !V.p) return;
  const now = new Date(), tuesday = now.getUTCDay() === 2 && now.getUTCHours() === 15, wk = Math.floor(now.getTime() / (7 * 864e5));
  const info = {}, tx = {}, done = new Set();
  for (const row of rows.slice(0, 40)) {
    const id = row.league_id, hk = (await sha(row.hook)).slice(0, 16);
    if (done.has(id + hk)) continue; done.add(id + hk);
    const xm = XLID.exec(id);
    if (!xm && /^espn-/.test(id)) continue;   // saved before Fair Catch stopped reading ESPN
    if (xm) {
      const L = await mainLeague(env, xm[1], xm[2]); if (!L || !Array.isArray(L.teams)) continue;
      for (const t of (L.trades || []).filter((x) => Date.now() - (+x.ts || 0) < 6 * 3600e3)) {
        if (!(await once(D, 0, `dc|${hk}|${id}|${xTradeId(t)}`))) continue;
        const m = xTradeMsg(t, L, V); if (!m) continue;
        const st = await discord(row.hook, m);
        if (st === 404 || st === 401) { await D.prepare('DELETE FROM push_discord WHERE hook = ?1').bind(row.hook).run(); break; }
      }
      // the weekly power ranking needs the rosters
      if (tuesday && L.teams.some((t) => (t.p || []).length) && (await once(D, 0, `dcp|${hk}|${id}|${wk}`))) await discord(row.hook, xPowerMsg(L, V));
      continue;
    }
    if (!(id in info)) info[id] = await leagueInfo(id);
    const L = info[id]; if (!L) continue;
    if (!(id in tx)) tx[id] = [].concat(...(await Promise.all([week, week - 1].filter((w) => w >= 0).map((w) => sj(`/league/${id}/transactions/${w}`)))).map((x) => x || []));
    for (const t of tx[id].filter((x) => x.type === 'trade' && x.status === 'complete' && Date.now() - (+x.status_updated || 0) < 6 * 3600e3)) {
      if (!(await once(D, 0, `dc|${hk}|${t.transaction_id}`))) continue;
      const m = tradeMsg(t, L, V); if (!m) continue;
      const st = await discord(row.hook, m);
      if (st === 404 || st === 401) { await D.prepare('DELETE FROM push_discord WHERE hook = ?1').bind(row.hook).run(); break; }   // the channel's webhook was deleted
    }
    if (tuesday && (await once(D, 0, `dcp|${hk}|${id}|${wk}`))) await discord(row.hook, powerMsg(L, V, week));
  }
}
/* ---------- basketball watchlist: values from the site's nba/values.json (0 points, 1 dynasty, 2 9-cat) ---------- */
async function nbaWatch(D, uid, NBA, msgs) {
  const w = await D.prepare('SELECT k, list FROM push_watch WHERE user_id = ?1 AND sport = ?2').bind(uid, 'nba').first();
  if (!w || !NBA) return;
  let list = []; try { list = JSON.parse(w.list); } catch (e) {}
  if (!list.length) return;
  const all = await D.prepare('SELECT pid, v, inj FROM push_wstate WHERE user_id = ?1 AND sport = ?2').bind(uid, 'nba').all();   // one read for the whole list
  const ST = {}; for (const r of (all && all.results) || []) ST[r.pid] = r;
  for (const x of list.slice(0, 60)) {
    const p = NBA[x.id]; if (!p || !p.v) continue;
    const cur = +p.v[w.k] || 0, inj = String(p.i || ''), nm = clean(p.n);
    const st = ST[x.id];
    if (!st) { await D.prepare('INSERT OR REPLACE INTO push_wstate (user_id, sport, pid, v, inj) VALUES (?1, ?2, ?3, ?4, ?5)').bind(uid, 'nba', x.id, cur, inj).run(); continue; }
    let v = st.v;
    if (!x.r && st.v >= 100 && Math.abs(cur - st.v) / st.v >= 0.1) {   // r: an injured player on the person's own team, watched only for his return
      const pct = Math.round((cur - st.v) / st.v * 100); v = cur;
      msgs.push(pct < 0 ? { title: `${nm} is down ${-pct}%`, body: 'A player on your basketball watchlist dropped in value. Could be a good time to buy.', url: SITE + 'nba.html#rank' }
        : { title: `${nm} is up ${pct}%`, body: 'A player on your basketball watchlist is getting pricier.', url: SITE + 'nba.html#rank' });
    }
    // out -> day-to-day is kept as 'DTD<', so the alert for being fully back still comes later
    const was = String(st.inj || ''), wasOut = /^(Out|IR|Sus)/i.test(was), half = was.endsWith('<'), isOut = /^(Out|IR|Sus)/i.test(inj), url = SITE + (x.r ? 'nba.html#league' : 'nba.html#rank');
    const now = inj && !isOut && (wasOut || half) ? inj + '<' : inj;
    if ((wasOut || half) && !inj) msgs.push({ title: `${nm} is back`, body: 'He is off the injury list.' + (x.r ? ' Check your lineup.' : ' His value counts the games he can play again.'), url });
    else if (wasOut && !isOut) msgs.push({ title: `${nm} could be back soon`, body: 'He went from out to day-to-day.' + (x.r ? ' Check your lineup before his next game.' : ''), url });
    else if (!x.r && !wasOut && isOut) msgs.push({ title: `${nm} is now ${inj}`, body: 'A player on your basketball watchlist was ruled out. His value counts the games he will miss.', url: SITE + 'nba.html#rank' });
    if (v !== st.v || now !== was) await D.prepare('UPDATE push_wstate SET v = ?4, inj = ?5 WHERE user_id = ?1 AND sport = ?2 AND pid = ?3').bind(uid, 'nba', x.id, v, now).run();
  }
}

async function hourly(env) {
  RUN = { ext: 0, main: 0, memo: new Map() };
  try { await hourlyRun(env); } finally { console.log('run used', RUN.ext, 'outside calls and', RUN.main, 'main server calls'); RUN = null; }
}
async function hourlyRun(env) {
  const D = env.DB; await tables(D); const keys = await vapid(D);
  const state0 = await sj('/state/nfl'), week0 = Math.max(1, +((state0 && (state0.week || state0.display_week)) || 1));
  try { await discordHourly(env, D, week0); } catch (e) { console.warn('discord', e && e.message); }
  const users = ((await D.prepare('SELECT DISTINCT user_id FROM push_subs').all()).results || []).map((r) => r.user_id);
  if (!users.length) return;
  const nbaRaw = await ext(SITE + 'nba/values.json', { cf: { cacheTtl: 600 } }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  const NBA = nbaRaw && nbaRaw.players ? Object.fromEntries(nbaRaw.players.map((p) => [String(p.id), p])) : null;
  const hist = await ext(SITE + 'history.json', { cf: { cacheTtl: 600 } }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  const week = week0;
  const txCache = {};
  await D.prepare('DELETE FROM push_sent WHERE at < ?1').bind(Date.now() - 60 * 864e5).run();
  for (const uid of users) {
    const row = await D.prepare('SELECT data FROM user_data WHERE user_id = ?1').bind(uid).first();
    let data = {}; try { data = row ? JSON.parse(row.data) : {}; } catch (e) {}
    const get = (k) => { try { return JSON.parse(data[k] || 'null'); } catch (e) { return null; } };
    const msgs = [];
    // 1. scouting: big moves in value this week
    const scout = get('faircatch-scout') || [], st = (get('faircatch-v4') || {}).S || {};
    if (hist && hist.p && scout.length) {
      const col = st.mode === 'redraft' || !st.mode ? (st.qb === 'sf' ? 1 : 0) : (st.qb === 'sf' ? 3 : 2), D0 = hist.dates || [], n = D0.length;
      const cut = new Date(Date.now() - 7 * 864e5).toISOString().slice(0, 10), i0 = D0.findIndex((d) => d >= cut);
      for (const name of scout.slice(0, 30)) {
        const p = hist.p[name]; if (!p || n < 2 || i0 < 0) continue;
        const a = (p[i0] || [])[col], b = (p[n - 1] || [])[col]; if (!a || !b) continue;
        const pct = (b - a) / a; if (Math.abs(pct) < 0.1) continue;
        const k = `scout|${name}|${pct < 0 ? 'dn' : 'up'}|${D0[n - 1].slice(0, 7)}-${Math.floor(+D0[n - 1].slice(8) / 7)}`;
        if (await once(D, uid, k)) msgs.push(pct < 0
          ? { title: `${name} is ${Math.round(-pct * 100)}% cheaper this week`, body: 'A player on your Scouting list dropped in value. Could be the moment to make an offer.', url: SITE + '#scout' }
          : { title: `${name} is up ${Math.round(pct * 100)}% this week`, body: 'A player on your Scouting list is getting pricier. If you want him, move soon.', url: SITE + '#scout' });
      }
    }
    // 2. a new trade in one of your Sleeper leagues
    const conn = get('faircatch-connected') || [];
    for (const l of (Array.isArray(conn) ? conn : []).filter((x) => x && x.id && (!x.platform || x.platform === 'Sleeper')).slice(0, 4)) {
      const key = l.id + '|' + week;
      if (!(key in txCache)) txCache[key] = await sj(`/league/${encodeURIComponent(l.id)}/transactions/${week}`);
      for (const t of (txCache[key] || []).filter((x) => x.type === 'trade' && x.status === 'complete' && Date.now() - (+x.status_updated || 0) < 3 * 3600e3)) {
        if (await once(D, uid, 'trade|' + t.transaction_id)) msgs.push({ title: `A trade just went through in ${l.name || 'your league'}`, body: 'See who won it in Trade grades.', url: SITE + '#grades:' + l.id });
      }
    }
    // 2b. a new trade in one of your MyFantasyLeague or Fleaflicker leagues (read through the main server)
    for (const l of (Array.isArray(conn) ? conn : []).filter((x) => x && (x.xk === 'mfl' || x.xk === 'ff') && x.xid).slice(0, 4)) {
      const kind = l.xk, xid = String(l.xid), L = await mainLeague(env, kind, xid);
      for (const t of ((L && L.trades) || []).filter((x) => Date.now() - (+x.ts || 0) < 3 * 3600e3)) {
        if (await once(D, uid, 'trade|' + kind + '|' + xid + '|' + xTradeId(t))) msgs.push({ title: `A trade just went through in ${clean(l.name || (L && L.name)) || 'your league'}`, body: 'See who won it in Trade grades.', url: SITE + '#grades:' + l.id });
      }
    }
    // 3. basketball watchlist
    try { await nbaWatch(D, uid, NBA, msgs); } catch (e) {}
    for (const m of msgs.slice(0, 3)) await sendUser(D, keys, uid, m);
  }
}

/* ---------- keep the site fresh ----------
   GitHub's own hourly timer often runs hours late, so this server starts the data refresh every hour. The secret
   GH_REFRESH_TOKEN (set by the owner in Cloudflare) may only start workflows of this one repository. Without it, or if
   GitHub says no, nothing breaks: GitHub's own timer still runs. */
async function freshen(env, now = Date.now()) {
  if (!env.GH_REFRESH_TOKEN) return 'no key yet';
  const wf = 'https://api.github.com/repos/amit20b/fair-catch/actions/workflows/refresh.yml';
  const headers = { Authorization: 'Bearer ' + env.GH_REFRESH_TOKEN.trim(), Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': UA };
  // a "push" run only puts a design change online and leaves the data as it was, so it does not count as a refresh
  const l = await fetch(wf + '/runs?per_page=20', { headers });
  if (l.ok) { const r = ((await l.json()).workflow_runs || []).find((x) => x.event !== 'push'); if (r && now - new Date(r.created_at) < 40 * 60e3) return 'one ran a short while ago'; }
  const d = await fetch(wf + '/dispatches', { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: '{"ref":"main"}' });
  return d.ok ? 'started' : 'GitHub answered ' + d.status;
}

export default {
  async fetch(req, env) {
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(req) });
    const url = new URL(req.url), p = url.pathname, D = env.DB;
    try {
      await tables(D);
      if (p === '/push/key' && req.method === 'GET') return json(req, { key: (await vapid(D)).pub });
      const uid = await userOf(req, D);
      if (!uid) return json(req, { error: 'Please sign in first.' }, 401);
      const body = req.method === 'POST' ? await req.json().catch(() => ({})) : {};
      if (p === '/push/subscribe' && req.method === 'POST') {
        const s = body.sub || {}, k = s.keys || {};
        if (!PUSH_HOST.test(s.endpoint || '') || !k.p256dh || !k.auth || s.endpoint.length > 1000 || String(k.p256dh).length > 200 || String(k.auth).length > 100) return json(req, { error: 'Bad subscription.' }, 400);
        await D.prepare('INSERT OR REPLACE INTO push_subs (endpoint, user_id, p256dh, auth, created) VALUES (?1, ?2, ?3, ?4, ?5)').bind(s.endpoint, uid, k.p256dh, k.auth, Date.now()).run();
        const n = (await D.prepare('SELECT COUNT(*) AS n FROM push_subs WHERE user_id = ?1').bind(uid).first()).n;
        if (n > 5) await D.prepare('DELETE FROM push_subs WHERE user_id = ?1 AND endpoint IN (SELECT endpoint FROM push_subs WHERE user_id = ?1 ORDER BY created LIMIT ?2)').bind(uid, n - 5).run();
        return json(req, { ok: true });
      }
      if (p === '/push/unsubscribe' && req.method === 'POST') {
        await D.prepare('DELETE FROM push_subs WHERE endpoint = ?1 AND user_id = ?2').bind(String(body.endpoint || ''), uid).run();
        return json(req, { ok: true });
      }
      if (p === '/push/test' && req.method === 'POST') {
        if (!(await once(D, uid, 'test|' + Math.floor(Date.now() / 30000)))) return json(req, { error: 'Wait a few seconds and try again.' }, 429);   // one test every 30 seconds
        const n = await sendUser(D, await vapid(D), uid, { title: 'Alerts are on', body: "You'll get an alert when a player you scout moves, or a trade happens in your league.", url: SITE });
        return json(req, { ok: n > 0, sent: n });
      }
      if (p === '/push/watch' && req.method === 'POST') {
        if (body.sport !== 'nba') return json(req, { error: 'Bad sport.' }, 400);
        const k = [0, 1, 2].includes(+body.k) ? +body.k : 0;
        const list = (Array.isArray(body.list) ? body.list : []).slice(0, 60).map((x) => ({ id: String((x && x.id) || '').replace(/[^\w-]/g, '').slice(0, 20), n: clean(x && x.n), ...(x && x.r ? { r: 1 } : {}) })).filter((x) => x.id);
        if (!list.length) {
          await D.batch([D.prepare('DELETE FROM push_watch WHERE user_id = ?1 AND sport = ?2').bind(uid, 'nba'), D.prepare('DELETE FROM push_wstate WHERE user_id = ?1 AND sport = ?2').bind(uid, 'nba')]);
          return json(req, { ok: true, n: 0 });
        }
        const old = await D.prepare('SELECT k FROM push_watch WHERE user_id = ?1 AND sport = ?2').bind(uid, 'nba').first();
        await D.prepare('INSERT OR REPLACE INTO push_watch (user_id, sport, k, list, updated) VALUES (?1, ?2, ?3, ?4, ?5)').bind(uid, 'nba', k, JSON.stringify(list), Date.now()).run();
        if (old && old.k !== k) await D.prepare('DELETE FROM push_wstate WHERE user_id = ?1 AND sport = ?2').bind(uid, 'nba').run();   // a new format starts from today's values
        const subs = await D.prepare('SELECT COUNT(*) AS n FROM push_subs WHERE user_id = ?1').bind(uid).first();
        return json(req, { ok: true, n: list.length, alerts: !!(subs && subs.n) });
      }
      if (p === '/push/discord' && req.method === 'GET') {
        const r = (await D.prepare('SELECT league_id, name, created FROM push_discord WHERE user_id = ?1').bind(uid).all()).results || [];
        return json(req, { hooks: r });
      }
      if (p === '/push/discord' && req.method === 'POST') {
        const raw = String(body.league_id || '').trim(), xm = XLID.exec(raw), lid = xm ? raw : raw.replace(/\D/g, '').slice(0, 24), hook = String(body.hook || '').trim();
        if (/^espn-/.test(raw)) return json(req, { error: 'ESPN leagues cannot post to Discord.' }, 400);
        if (!lid) return json(req, { error: 'Open a league first.' }, 400);
        if (!HOOK.test(hook)) return json(req, { error: 'That is not a Discord webhook link. In Discord: Edit Channel, Integrations, Webhooks, New Webhook, then Copy Webhook URL.' }, 400);
        if (!(await once(D, uid, 'dctry|' + Math.floor(Date.now() / 20000)))) return json(req, { error: 'Wait a few seconds and try again.' }, 429);
        const n = await D.prepare('SELECT COUNT(*) AS n FROM push_discord WHERE user_id = ?1 AND league_id != ?2').bind(uid, lid).first();
        if (n && n.n >= 5) return json(req, { error: 'You can post up to 5 leagues to Discord. Remove one first.' }, 400);
        let name = '';
        if (xm) {
          const L = await mainLeague(env, xm[1], xm[2]);
          if (!L || !Array.isArray(L.teams)) return json(req, { error: 'Could not read that league right now. Try again in a minute.' }, 400);
          name = clean(L.name);
        } else {
          const L = await leagueInfo(lid); if (!L) return json(req, { error: 'Could not find that league on Sleeper.' }, 400);
          name = clean(L.lg.name);
        }
        const st = await discord(hook, { embeds: [{ title: 'Fair Catch is connected', url: SITE, color: 0xC6FF3D, description: `Every trade in **${name}** will show up here with a grade from Fair Catch, plus a power ranking every Tuesday.` }] });
        if (st < 200 || st >= 300) return json(req, { error: 'Discord did not accept the message. Check the webhook link and try again.' }, 400);
        await D.prepare('INSERT OR REPLACE INTO push_discord (user_id, league_id, name, hook, created) VALUES (?1, ?2, ?3, ?4, ?5)').bind(uid, lid, name, hook, Date.now()).run();
        return json(req, { ok: true, name });
      }
      if (p === '/push/discord/remove' && req.method === 'POST') {
        const raw = String(body.league_id || '').trim();
        await D.prepare('DELETE FROM push_discord WHERE user_id = ?1 AND league_id = ?2').bind(uid, XLID.test(raw) ? raw : raw.replace(/\D/g, '').slice(0, 24)).run();
        return json(req, { ok: true });
      }
      return json(req, { error: 'Not found' }, 404);
    } catch (e) { return json(req, { error: 'Server error' }, 500); }
  },
  async scheduled(ev, env, ctx) { ctx.waitUntil(freshen(env).then((r) => console.log('refresh: ' + r)).catch((e) => console.log('refresh failed: ' + e.message))); ctx.waitUntil(hourly(env)); },
};
