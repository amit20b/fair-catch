/* Fair Catch: accounts, Yahoo Fantasy sign-in and read-only proxy (Cloudflare Worker).
   Settings in Cloudflare (Settings > Variables and Secrets):
     YAHOO_CLIENT_ID      text
     YAHOO_CLIENT_SECRET  secret (type it there yourself; it never goes in this file)
     GOOGLE_CLIENT_ID     text    (optional: turns on "Continue with Google")
     GOOGLE_CLIENT_SECRET secret  (optional, type it there yourself)
     OWNER_EMAILS         text    (optional: comma separated; always Pro, never use a free-month spot)
     MAIL_FROM            text    (optional, e.g. "Fair Catch <hello@faircatch.com>"; turns on email: verify + password reset)
     RESEND_API_KEY       secret  (optional; or bind Cloudflare Email Service as EMAIL). Sending needs a verified domain.
   Bindings (Settings > Bindings):
     DB                   a D1 database (accounts). Tables are created on first use.
   Account routes (JSON, called from the app; the session token goes in "Authorization: Bearer"):
     GET  /auth/config               {google, spots}  spots = free Pro months left for new sign-ups
     POST /auth/signup {email,password}  ->  {token, user}
     POST /auth/login  {email,password}  ->  {token, user}
     GET  /auth/me                   ->  {user}
     POST /auth/logout
     POST /auth/password {old,new}
     POST /auth/delete {password}    deletes the account, its data and its sessions (a password account must type its password)
     POST /auth/logout_all           signs the account out on every device
     GET  /auth/sync                 ->  {data, updated}   the account's saved leagues and settings
     POST /auth/sync {data}          saves them (a JSON string, up to 512 KB)
     POST /auth/forgot {email, app}  emails a reset link (always answers ok, so it never tells who has an account)
     POST /auth/reset {token, new}   sets a new password from the link, signs out everywhere else
     POST /auth/verify/send {app}    emails a verification link again
     GET  /auth/verify?t=&r=         the link in that email; marks the email verified and returns to the app
     GET  /auth/google?return=<app url>   Google sign-in; comes back to the app with #fc_tok=<token>
   Stats:
     POST /stats/ping {vid}          an anonymous visit heartbeat (vid = random id kept on the device), about once a minute
     GET  /admin/stats               owner only (a session of an OWNER_EMAILS account): sign-ups, emails, who is online, visits
   Yahoo routes:
     GET  /login?return=<app url>   sends the user to Yahoo's own sign-in page
     GET  /callback                 Yahoo sends the user back here; we swap the code for tokens
                                    and return to the app with them in the #fragment (never sent to a server)
     POST /refresh  {refresh_token} a fresh access token
     GET  /api/<fantasy path>       read-only Yahoo Fantasy API, e.g. /api/users;use_login=1/games;game_keys=nfl/leagues
   Other platforms (public league data, read-only, same short shape as ESPN):
     GET  /espn/league?id=&season=&sport=nba   GET  /espn/roster (the rosters, passed through)   GET  /mfl/league?id=&season=   GET  /ff/league?id=   GET  /ff/picks?id=  (draft picks each team owns)
     GET  /fx/raw?m=getLeagueInfo|getTeamRosters|getStandings|getDraftPicks&id=  (Fantrax's published API; the user's own key in X-FX-Key)
*/
const APP_ORIGINS = ['https://amit20b.github.io', 'https://faircatch.com', 'https://www.faircatch.com'];
const DEFAULT_RETURN = 'https://amit20b.github.io/fair-catch/';
const AUTH = 'https://api.login.yahoo.com/oauth2/request_auth';
const TOKEN = 'https://api.login.yahoo.com/oauth2/get_token';
const FANTASY = 'https://fantasysports.yahooapis.com/fantasy/v2/';

const cors = (req) => {
  const o = req.headers.get('Origin') || '';
  return APP_ORIGINS.includes(o)
    ? { 'Access-Control-Allow-Origin': o, 'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-MFL-Key, X-FX-Key', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Vary': 'Origin' }
    : {};
};
const json = (req, body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', ...cors(req) } });
const safeReturn = (u) => { try { const x = new URL(u); return APP_ORIGINS.includes(x.origin) ? x.origin + x.pathname : DEFAULT_RETURN; } catch { return DEFAULT_RETURN; } };
// a light brake on misuse: per visitor address, a minute window (Cloudflare's rate limiter when bound, else per instance)
const MEM = new Map();
async function tooMany(req, env) {
  const ip = req.headers.get('CF-Connecting-IP') || 'x';
  if (env.RL && env.RL.limit) { try { const { success } = await env.RL.limit({ key: ip }); return !success; } catch {} }
  const now = Date.now(), w = MEM.get(ip) || { t: now, n: 0 };
  if (now - w.t > 60000) { w.t = now; w.n = 0; }
  w.n++; MEM.set(ip, w); if (MEM.size > 5000) MEM.clear();
  return w.n > 120;
}
const fromApp = (req) => APP_ORIGINS.includes(req.headers.get('Origin') || '');
const b64 = (s) => btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/* ---------- accounts ---------- */
const PROMO_SLOTS = 10, PROMO_DAYS = 30, SESSION_DAYS = 60, PBKDF2_ITER = 100000;
const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const rand = (n) => { const a = new Uint8Array(n); crypto.getRandomValues(a); return a; };
const b64u = (a) => btoa(String.fromCharCode(...a)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const sha = async (s) => hex(await crypto.subtle.digest('SHA-256', enc.encode(s)));
async function hashPw(pw, saltHex) {
  const key = await crypto.subtle.importKey('raw', enc.encode(pw), 'PBKDF2', false, ['deriveBits']);
  const salt = new Uint8Array(saltHex.match(/../g).map((x) => parseInt(x, 16)));
  return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: PBKDF2_ITER }, key, 256));
}
const same = (a, b) => { if (a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0; };
const cleanEmail = (e) => String(e || '').trim().toLowerCase();
const okEmail = (e) => e.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e);
const owners = (env) => String(env.OWNER_EMAILS || '').toLowerCase().split(',').map((s) => s.trim()).filter(Boolean);
let READY = false;
async function db(env) {
  if (!env.DB) throw Object.assign(new Error('accounts are not set up yet'), { status: 503 });
  if (!READY) {
    await env.DB.batch([
      env.DB.prepare('CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT UNIQUE NOT NULL, pw TEXT, salt TEXT, google_sub TEXT UNIQUE, created INTEGER NOT NULL, pro_until INTEGER, promo INTEGER NOT NULL DEFAULT 0)'),
      env.DB.prepare('CREATE TABLE IF NOT EXISTS sessions (hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL, created INTEGER NOT NULL, expires INTEGER NOT NULL)'),
      env.DB.prepare('CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id)'),
      env.DB.prepare('CREATE TABLE IF NOT EXISTS promo_used (h TEXT PRIMARY KEY, at INTEGER NOT NULL)'),
      env.DB.prepare('CREATE TABLE IF NOT EXISTS visits (vid TEXT PRIMARY KEY, first INTEGER NOT NULL, last INTEGER NOT NULL, uid INTEGER, pings INTEGER NOT NULL DEFAULT 0)'),
      env.DB.prepare('CREATE INDEX IF NOT EXISTS visits_last ON visits(last)'),
      env.DB.prepare('CREATE TABLE IF NOT EXISTS visit_days (day TEXT NOT NULL, vid TEXT NOT NULL, PRIMARY KEY (day, vid))'),
      env.DB.prepare('CREATE TABLE IF NOT EXISTS user_data (user_id INTEGER PRIMARY KEY, data TEXT NOT NULL, updated INTEGER NOT NULL)'),
      env.DB.prepare('CREATE TABLE IF NOT EXISTS tokens (hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL, kind TEXT NOT NULL, expires INTEGER NOT NULL)'),
      env.DB.prepare('CREATE TABLE IF NOT EXISTS limits (k TEXT PRIMARY KEY, n INTEGER NOT NULL, first INTEGER NOT NULL)'),
    ]);
    try { await env.DB.prepare('ALTER TABLE users ADD COLUMN last_seen INTEGER').run(); } catch {}   // already there
    try { await env.DB.prepare('ALTER TABLE users ADD COLUMN verified INTEGER NOT NULL DEFAULT 0').run(); } catch {}
    READY = true;
  }
  return env.DB;
}
const userOut = (u, env) => {
  const own = owners(env).includes(u.email);
  return { email: u.email, created: u.created, pro_until: own ? 4102444800000 : (u.pro_until || 0), promo: !!u.promo, owner: own, google: !!u.google_sub, password: !!u.pw, verified: !!(u.verified || u.google_sub) };
};
/* ---------- email (verify + password reset) ---------- */
const mailOn = (env) => !!(env.MAIL_FROM && (env.EMAIL || env.RESEND_API_KEY));
async function sendMail(env, to, subject, text, html) {
  if (env.EMAIL && env.EMAIL.send) { await env.EMAIL.send({ to, from: env.MAIL_FROM, subject, text, html }); return; }
  const r = await fetch('https://api.resend.com/emails', { method: 'POST', headers: { Authorization: 'Bearer ' + env.RESEND_API_KEY, 'Content-Type': 'application/json' }, body: JSON.stringify({ from: env.MAIL_FROM, to: [to], subject, text, html }) });
  if (!r.ok) throw new Error('email failed ' + r.status);
}
const mailHtml = (title, body, btn, link) => `<div style="background:#070B1A;padding:32px 16px;font-family:Arial,sans-serif"><div style="max-width:480px;margin:0 auto;background:#0F1630;border:1px solid #25305A;border-radius:16px;padding:28px;color:#EEF2FF">
<div style="font-weight:900;font-size:22px;letter-spacing:.04em">FAIR CATCH</div><h1 style="font-size:22px;margin:22px 0 10px">${title}</h1><p style="color:#B6C0E0;font-size:15px;line-height:1.5;margin:0 0 22px">${body}</p>
<a href="${link}" style="display:inline-block;background:#C6FF3D;color:#0A1200;font-weight:800;text-decoration:none;padding:13px 22px;border-radius:12px">${btn}</a>
<p style="color:#7480A3;font-size:12.5px;line-height:1.5;margin:22px 0 0">If the button does not work, copy this link:<br><span style="word-break:break-all">${link}</span></p>
<p style="color:#7480A3;font-size:12.5px;margin:16px 0 0">If you did not ask for this, ignore this email.</p></div></div>`;
async function newToken(D, uid, kind, minutes) {
  const t = b64u(rand(32));
  await D.prepare('DELETE FROM tokens WHERE (user_id = ?1 AND kind = ?2) OR expires < ?3').bind(uid, kind, Date.now()).run();
  await D.prepare('INSERT INTO tokens (hash, user_id, kind, expires) VALUES (?1, ?2, ?3, ?4)').bind(await sha(t), uid, kind, Date.now() + minutes * 60000).run();
  return t;
}
async function useToken(D, t, kind) {
  const h = await sha(String(t || ''));
  const row = await D.prepare('SELECT user_id FROM tokens WHERE hash = ?1 AND kind = ?2 AND expires > ?3').bind(h, kind, Date.now()).first();
  if (row) await D.prepare('DELETE FROM tokens WHERE hash = ?1').bind(h).run();
  return row ? row.user_id : null;
}
async function sendVerify(req, env, D, u, app) {
  const t = await newToken(D, u.id, 'verify', 60 * 48);
  const link = new URL(req.url).origin + '/auth/verify?' + new URLSearchParams({ t, r: safeReturn(app || '') });
  await sendMail(env, u.email, 'Confirm your email for Fair Catch', 'Confirm your email for Fair Catch: ' + link,
    mailHtml('Confirm your email', 'Tap the button to confirm this is your email.' + (PROMO_SLOTS ? ' If you are one of the first sign-ups, this also starts your free month of Pro.' : ''), 'Confirm email', link));
}
async function newSession(D, uid) {
  const tok = b64u(rand(32)), now = Date.now();
  await D.prepare('INSERT INTO sessions (hash, user_id, created, expires) VALUES (?1, ?2, ?3, ?4)').bind(await sha(tok), uid, now, now + SESSION_DAYS * 864e5).run();
  await D.prepare('UPDATE users SET last_seen = ?1 WHERE id = ?2').bind(now, uid).run();
  await D.prepare('DELETE FROM sessions WHERE expires < ?1').bind(now).run();
  return tok;
}
async function sessionUser(req, D) {
  const a = req.headers.get('Authorization') || '';
  if (!a.startsWith('Bearer ')) return null;
  const s = await D.prepare('SELECT user_id FROM sessions WHERE hash = ?1 AND expires > ?2').bind(await sha(a.slice(7).trim()), Date.now()).first();
  return s ? await D.prepare('SELECT * FROM users WHERE id = ?1').bind(s.user_id).first() : null;
}
// the first PROMO_SLOTS accounts (owners excluded) get Pro for PROMO_DAYS.
// A spot is recorded by a hash of the email and kept even if the account is deleted, so a spot is never handed out twice.
// The claim is one conditional insert, so two sign-ups at once cannot both take the last spot.
async function givePromo(D, env, u) {
  if (owners(env).includes(u.email)) return;
  const r = await D.prepare('INSERT OR IGNORE INTO promo_used (h, at) SELECT ?1, ?2 WHERE (SELECT COUNT(*) FROM promo_used) < ?3').bind(await sha('promo:' + u.email), Date.now(), PROMO_SLOTS).run();
  if (r && r.meta ? r.meta.changes : r.changes) await D.prepare('UPDATE users SET promo = 1, pro_until = ?1 WHERE id = ?2').bind(Date.now() + PROMO_DAYS * 864e5, u.id).run();
}
// with email on, a password account gets its free month only once the email is confirmed (stops fake accounts taking the spots)
async function createUser(D, env, email, fields) {
  const r = await D.prepare('INSERT INTO users (email, pw, salt, google_sub, created) VALUES (?1, ?2, ?3, ?4, ?5) RETURNING *').bind(email, fields.pw || null, fields.salt || null, fields.google_sub || null, Date.now()).first();
  if (!mailOn(env) || fields.google_sub) await givePromo(D, env, r);
  return await D.prepare('SELECT * FROM users WHERE id = ?1').bind(r.id).first();
}
/* ---------- brakes that hold across all servers (kept in the database) ----------
   per account: 8 wrong passwords in 15 minutes locks sign-in for that account for 15 minutes
   per address: 5 new accounts a day */

// ---------- ESPN: public leagues only, read-only. No ESPN login and no ESPN cookies are ever asked for or sent. ----------
const EPOS = { 1: 'QB', 2: 'RB', 3: 'WR', 4: 'TE', 5: 'K', 16: 'DST' };
const ETEAM = { 1: 'ATL', 2: 'BUF', 3: 'CHI', 4: 'CIN', 5: 'CLE', 6: 'DAL', 7: 'DEN', 8: 'DET', 9: 'GB', 10: 'TEN', 11: 'IND', 12: 'KC', 13: 'LV', 14: 'LA', 15: 'MIA', 16: 'MIN', 17: 'NE', 18: 'NO', 19: 'NYG', 20: 'NYJ', 21: 'PHI', 22: 'ARI', 23: 'PIT', 24: 'LAC', 25: 'SF', 26: 'SEA', 27: 'TB', 28: 'WAS', 29: 'CAR', 30: 'JAX', 33: 'BAL', 34: 'HOU' };
// basketball: positions, and the scoring (points per stat, or categories)
const BPOS = { 1: 'PG', 2: 'SG', 3: 'SF', 4: 'PF', 5: 'C' };
const BSTAT = { 0: 'pts', 6: 'reb', 3: 'ast', 2: 'stl', 1: 'blk', 11: 'to', 17: 'tpm', 37: 'dd', 38: 'td' };
function trimEspnNba(d) {
  const st = d.settings || {}, rs = st.rosterSettings || {}, ss = st.scoringSettings || {}, slots = rs.lineupSlotCounts || {};
  const cat = /CATEGOR|ROTO/i.test(String(ss.scoringType || '')), sc = {};
  arr(ss.scoringItems).forEach((x) => { const k = BSTAT[x.statId]; if (k) sc[k] = +x.points || 0; });
  if (!sc.reb) { const o = arr(ss.scoringItems).find((x) => x.statId === 4), dr = arr(ss.scoringItems).find((x) => x.statId === 5); if (o || dr) sc.reb = ((+((o || {}).points) || 0) + (+((dr || {}).points) || 0)) / ((o ? 1 : 0) + (dr ? 1 : 0)); }
  const teams = arr(d.teams).map((t) => ({ rid: t.id, name: String(t.name || [t.location, t.nickname].filter(Boolean).join(' ') || 'Team ' + t.id).slice(0, 60),
    rec: (({ wins, losses, ties }) => [+wins || 0, +losses || 0, +ties || 0])(((t.record || {}).overall) || {}), pf: +(((t.record || {}).overall || {}).pointsFor) || 0,
    p: arr((t.roster || {}).entries).map((e) => { const pl = (e.playerPoolEntry || {}).player || {}; return [String(pl.fullName || '').slice(0, 60), BPOS[pl.defaultPositionId] || '', '', e.lineupSlotId]; }).filter((x) => x[0]) }));
  const size = Object.values(slots).reduce((a, v) => a + (+v || 0), 0), kc = +((st.draftSettings || {}).keeperCount) || 0;
  // title odds: the games left in the regular season (who plays whom; the records so far are on the teams)
  const sch = st.scheduleSettings || {}, cur = +((d.status || {}).currentMatchupPeriod) || 1, reg = +sch.matchupPeriodCount || 0;
  const sched = arr(d.schedule).filter((m) => m.home && m.away && +m.matchupPeriodId >= cur && (!reg || +m.matchupPeriodId <= reg)).map((m) => [+m.matchupPeriodId, +m.away.teamId, +m.home.teamId]);
  return { id: String(d.id), sport: 'nba', pteams: +sch.playoffTeamCount || 0, regWeeks: reg, sched, name: String(st.name || 'ESPN league').slice(0, 80), season: String(d.seasonId || ''), week: (d.status || {}).currentMatchupPeriod || 1,
    starters: Object.entries(slots).filter(([k]) => k !== '12' && k !== '13').reduce((a, [, v]) => a + (+v || 0), 0) || 10, cat, sc: cat ? null : sc, teams,
    dyn: kc >= 6 && kc >= size * 0.5, keepers: kc, size };
}
function trimEspn(d) {
  const st = d.settings || {}, rs = st.rosterSettings || {}, ss = st.scoringSettings || {}, sch = st.scheduleSettings || {};
  const rec = ((ss.scoringItems || []).find((x) => x.statId === 53) || {}).points || 0;
  const teams = (d.teams || []).map((t) => {
    const o = (t.record || {}).overall || {};
    return { rid: t.id, name: String(t.name || [t.location, t.nickname].filter(Boolean).join(' ') || 'Team ' + t.id).slice(0, 60),
      rec: [o.wins || 0, o.losses || 0, o.ties || 0], pf: +o.pointsFor || 0,
      p: ((t.roster || {}).entries || []).map((e) => { const pl = (e.playerPoolEntry || {}).player || {}; return [String(pl.fullName || '').slice(0, 60), EPOS[pl.defaultPositionId] || '', ETEAM[pl.proTeamId] || '', e.lineupSlotId]; }).filter((x) => x[0]) };
  });
  const sched = {};
  (d.schedule || []).forEach((m) => { if (!m.home || !m.away) return; (sched[m.matchupPeriodId] = sched[m.matchupPeriodId] || []).push([m.away.teamId, m.home.teamId, +(m.away.totalPoints || 0), +(m.home.totalPoints || 0)]); });
  // ESPN has no dynasty setting: a league that keeps half its roster or more from year to year is treated as dynasty
  const size = Object.values(rs.lineupSlotCounts || {}).reduce((a, v) => a + (+v || 0), 0), kc = +((st.draftSettings || {}).keeperCount) || 0;
  return { id: String(d.id), name: String(st.name || 'ESPN league').slice(0, 80), season: String(d.seasonId || ''), week: (d.status || {}).currentMatchupPeriod || d.scoringPeriodId || 1,
    slots: rs.lineupSlotCounts || {}, rec, pteams: sch.playoffTeamCount || 6, regWeeks: sch.matchupPeriodCount || 14, teams, sched: Object.entries(sched).map(([w, ms]) => [+w, ms]),
    dyn: kc >= 6 && kc >= size * 0.5, keepers: kc, size };
}
// completed trades from ESPN's transactions (public leagues show them without signing in): one week per call, so the
// weeks before this one are read once a week and kept together; players by name from the rosters (or ESPN's player list)
const espnTx = (j) => arr((j || {}).transactions).filter((t) => /^TRADE/.test(t.type || '') && t.status === 'EXECUTED' && arr(t.items).some((i) => i.type === 'TRADE'))
  .map((t) => ({ id: String(t.relatedTransactionId || t.id || ''), ts: +t.processDate || +t.proposedDate || 0, items: arr(t.items).filter((i) => i.type === 'TRADE').map((i) => [+i.playerId, +i.fromTeamId, +i.toTeamId]) }));
async function espnTrades(base, d, out, nba) {
  const cur = +d.scoringPeriodId || 1, first = Math.max(+((d.status || {}).firstScoringPeriod) || 1, nba ? cur - 14 : 1), hdr = { headers: UA };
  const get = (sp) => fetch(base + '?view=mTransactions2&scoringPeriodId=' + sp, hdr).then((r) => (r.ok ? r.json() : Promise.reject(new Error('answered ' + r.status))));
  const past = cur > first ? await xcached(`espntx/${nba ? 'nba/' : ''}${out.season}/${out.id}/${cur}`, 7 * 86400,
    () => Promise.all(Array.from({ length: Math.min(cur - first, 18) }, (_, i) => cur - 1 - i).map((sp) => get(sp).then(espnTx).catch(() => null))), (o) => o.every(Boolean)).catch(() => []) : [];
  const now = await get(cur).then(espnTx).catch(() => []);
  const seen = new Set(), tx = [].concat(now, ...past.filter(Boolean)).sort((a, b) => b.ts - a.ts).filter((t) => { const k = t.items.map((i) => i.join(':')).sort().join(','); if (seen.has(k)) return false; seen.add(k); return true; }).slice(0, 60);
  if (!tx.length) return [];
  // player names from ESPN's short player list (the rosters are far too large to read here)
  const name = {}, ids = [...new Set([].concat(...tx.map((t) => t.items.map((i) => i[0]))))].slice(0, 120);
  if (ids.length) {
    const j = await fetch(base.replace(/\/segments\/.*$/, '/players?view=players_wl'), { headers: { ...UA, 'x-fantasy-filter': JSON.stringify({ filterIds: { value: ids } }) } }).then((r) => (r.ok ? r.json() : [])).catch(() => []);
    arr(j).forEach((pl) => { if (pl && pl.id) name[pl.id] = String(pl.fullName || ''); });
  }
  return tx.map((t) => {
    const rids = [...new Set([].concat(...t.items.map((i) => [i[1], i[2]])))].filter(Boolean);
    if (rids.length !== 2) return null;
    const got = (rid) => t.items.filter((i) => i[2] === rid).map((i) => name[i[0]]).filter(Boolean);
    return { id: t.id, ts: t.ts, picks: false, sides: rids.map((rid, k) => ({ rid, got: got(rid), gave: got(rids[1 - k]), pk: [] })) };
  }).filter(Boolean);
}
/* Fantrax: its published API (fxea, read-only). Since December 2026 Fantrax asks for an API key on every call. Each
   user requests a free single-league key from Fantrax (its Developer page) and pastes it in the app; it stays on their
   device and comes with each request as X-FX-Key. It goes on to Fantrax in the request body (never in an address) and is
   not kept or logged here. The 5-minute copy is filed under a hash of the key, so only someone with that key gets it. */
const FX_METHODS = new Set(['getLeagueInfo', 'getTeamRosters', 'getStandings', 'getDraftPicks']);
async function fxRoute(req, url) {
  if (req.method !== 'GET') return json(req, { error: 'not allowed' }, 405);
  const m = url.searchParams.get('m') || '', id = (url.searchParams.get('id') || '').toLowerCase();
  if (!FX_METHODS.has(m) || !/^[a-z0-9]{8,32}$/.test(id)) return json(req, { error: 'Paste your Fantrax league link or ID.' }, 400);
  const key = (req.headers.get('X-FX-Key') || '').trim();
  if (!key) return json(req, { error: 'NEEDKEY' }, 401);
  if (!/^[\w.+/=-]{6,200}$/.test(key)) return json(req, { error: 'BADKEY' }, 403);
  const h = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key)))].map((b) => b.toString(16).padStart(2, '0')).join('');
  const ck = new Request('https://cache.fair-catch.invalid/fx2/' + h + '/' + m + '/' + id), cache = caches.default;
  const out = (t) => new Response(t, { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...cors(req) } });
  const hit = await cache.match(ck);
  if (hit) return out(await hit.text());
  const body = { leagueId: id, apiKey: key };
  if (m === 'getLeagueInfo') body.excludePlayerInfo = true;   // a much smaller answer; the app does not use that part
  const r = await fetch('https://www.fantrax.com/fxea/general/' + m, { method: 'POST', headers: { ...UA, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const t = await r.text();
  // Fantrax reports problems as a short {"error":{...}}; anything about the key is told apart so the app can ask for it again
  const bad = t.length < 3000 && /"error"\s*:/.test(t);
  if (bad && /api\s*-?key/i.test(t)) return json(req, { error: 'BADKEY' }, 403);
  if (r.status === 401 || r.status === 403) return json(req, { error: 'BADKEY' }, 403);
  if (bad) return json(req, { error: 'NOTFOUND' }, 404);
  if (!r.ok) return json(req, { error: 'Fantrax answered ' + r.status }, 502);
  await cache.put(ck, new Response(t, { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'max-age=300' } }));
  return out(t);
}

async function espnRoute(req, env, url) {
  if (req.method !== 'GET') return json(req, { error: 'not allowed' }, 405);
  const id = (url.searchParams.get('id') || '').replace(/\D/g, '').slice(0, 12);
  // basketball: ESPN names a season by the year it ends (2026-27 is 2027)
  const nba = url.searchParams.get('sport') === 'nba', d0 = new Date(), y0 = d0.getUTCFullYear(), m0 = d0.getUTCMonth();
  const season = ((url.searchParams.get('season') || '').replace(/\D/g, '').slice(0, 4)) || String(nba ? (m0 >= 8 ? y0 + 1 : y0) : (m0 < 2 ? y0 - 1 : y0));
  if (!id) return json(req, { error: 'Enter your ESPN league ID.' }, 400);
  const base = `https://lm-api-reads.fantasy.espn.com/apis/v3/games/${nba ? 'fba' : 'ffl'}/seasons/${season}/segments/0/leagues/${id}`, cache = caches.default;
  // the rosters: several MB (ESPN sends every player's rankings and stats), so they are passed on to the app as they
  // come, without reading them here (reading them would take longer than a free server may use); the app picks the names
  if (url.pathname === '/espn/roster') {
    const rk = new Request('https://cache.fair-catch.invalid/espnr/' + (nba ? 'nba/' : '') + season + '/' + id);
    let raw = await cache.match(rk);
    if (!raw) {
      const r = await fetch(base + '?view=mRoster', { headers: UA });
      if (r.status === 401) return json(req, { error: 'PRIVATE' }, 403);
      if (r.status === 404) return json(req, { error: 'NOTFOUND' }, 404);
      if (!r.ok) return json(req, { error: 'ESPN answered ' + r.status }, 502);
      raw = new Response(r.body, { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'max-age=600' } });
      await cache.put(rk, raw.clone());
    }
    return new Response(raw.body, { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...cors(req) } });
  }
  const ck = new Request('https://cache.fair-catch.invalid/espn3/' + (nba ? 'nba2/' : '') + season + '/' + id);
  let hit = await cache.match(ck);
  if (!hit) {
    // everything but the rosters (small): teams, records, scoring, schedule and status
    const r = await fetch(base + '?view=mTeam&view=mSettings&view=mStatus&view=mMatchupScore', { headers: { Accept: 'application/json', 'User-Agent': 'FairCatch/1.0 (+https://amit20b.github.io/fair-catch/)' } });
    if (r.status === 401) return json(req, { error: 'PRIVATE' }, 403);
    if (r.status === 403) { console.warn('espn refused', (await r.text()).slice(0, 80)); return json(req, { error: 'ESPN did not answer our server. Bring the league over by hand below.' }, 502); }
    if (r.status === 404) return json(req, { error: 'NOTFOUND' }, 404);
    if (!r.ok) return json(req, { error: 'ESPN answered ' + r.status }, 502);
    const raw = await r.json(), out = nba ? trimEspnNba(raw) : trimEspn(raw);
    try { out.trades = await espnTrades(base, raw, out, nba); } catch (e) { console.warn('espn trades', e && e.message); out.trades = []; }
    hit = new Response(JSON.stringify(out), { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'max-age=600' } });
    await cache.put(ck, hit.clone());
  }
  return json(req, await hit.json());
}

// ---------- MyFantasyLeague and Fleaflicker: public league data, read-only. Their APIs do not let browsers read them, ----------
// so the server reads them and answers in the same short shape as ESPN above. No logins, no cookies, nothing stored.
const XTEAM = { JAC: 'JAX', KCC: 'KC', NEP: 'NE', GBP: 'GB', LVR: 'LV', OAK: 'LV', NOS: 'NO', SFO: 'SF', TBB: 'TB', LA: 'LAR', STL: 'LAR', SDC: 'LAC', SD: 'LAC', WSH: 'WAS' };
const xt = (t) => { t = String(t || '').toUpperCase(); return XTEAM[t] || t; };
const arr = (x) => (Array.isArray(x) ? x : x ? [x] : []);
const XPOS = { QB: 'QB', RB: 'RB', WR: 'WR', TE: 'TE', PK: 'K', K: 'K', TMPK: 'K', DEF: 'DST', 'D/ST': 'DST', DST: 'DST' };
const csv = (s) => String(s || '').split(',').map((x) => x.trim()).filter(Boolean);
function trimMfl(id, season, L, R, ST, SC, RU, players, T, W, FDP) {
  const lim = (s) => { const m = String(s || '').split('-').map(Number); return { min: m[0] || 0, max: m[1] || m[0] || 0 }; };
  const pos = {}; arr((L.starters || {}).position).forEach((p) => { pos[String(p.name).toUpperCase()] = lim(p.limit); });
  const cnt = +((L.starters || {}).count) || 0, q = pos.QB || { min: 1, max: 1 }, sf = q.max >= 2 ? 1 : 0;
  const mins = Object.values(pos).reduce((s, x) => s + x.min, 0);
  const slots = { 0: q.min || 1, 2: (pos.RB || {}).min || 0, 4: (pos.WR || {}).min || 0, 6: (pos.TE || {}).min || 0, 7: sf, 23: Math.max(0, cnt - mins - sf),
    17: (pos.PK || pos.K || pos.TMPK || {}).min || 0, 16: (pos.DEF || pos.TMDF || {}).min || 0, 20: Math.max(0, (+L.rosterSize || cnt + 6) - cnt), 21: +L.injuredReserve || 0 };
  let rec = 0;
  (function walk(o) { if (!o || typeof o !== 'object') return; if (o.event && o.event.$t === 'CC' && o.points) { const v = parseFloat(String(o.points.$t).replace('*', '')); if (v > rec) rec = v; } Object.values(o).forEach(walk); })(RU);
  const stand = {}; arr((ST || {}).franchise).forEach((f) => { stand[f.id] = f; });
  const roster = {}; arr((R || {}).franchise).forEach((f) => { roster[f.id] = arr(f.player); });
  // this week's starters (weeklyResults lists each franchise's starters, also for teams on a bye)
  const start = {}; let lineups = false;
  const fr = [].concat(...arr((W || {}).matchup).map((m) => arr(m.franchise)), arr((W || {}).franchise));
  fr.forEach((f) => { const s = new Set(csv(f.starters)); if (s.size) { start[f.id] = s; lineups = true; } });
  const nm = (pid) => { const p = players[pid]; return p && XPOS[p[1]] ? p : null; };
  const teams = arr((L.franchises || {}).franchise).map((f) => {
    const s = stand[f.id] || {};
    return { rid: +f.id, name: String(f.name || 'Team ' + +f.id).slice(0, 60), rec: [+s.h2hw || 0, +s.h2hl || 0, +s.h2ht || 0], pf: +s.pf || 0,
      p: (roster[f.id] || []).map((x) => { const p = nm(x.id); if (!p) return null; return [p[0], XPOS[p[1]], xt(p[2]), x.status === 'INJURED_RESERVE' ? 21 : start[f.id] && start[f.id].has(x.id) ? 0 : 20]; }).filter(Boolean) };
  });

  const sched = [], reg = +L.lastRegularSeasonWeek || 14; let week = 0;
  arr((SC || {}).weeklySchedule).forEach((w) => {
    const ms = arr(w.matchup).map((m) => { const f = arr(m.franchise); const a = f.find((x) => x.isHome !== '1') || f[0], h = f.find((x) => x.isHome === '1') || f[1]; return a && h ? [+a.id, +h.id, +a.score || 0, +h.score || 0] : null; }).filter(Boolean);
    if (ms.length) { sched.push([+w.week, ms]); if (!week && ms.every((m) => !m[2] && !m[3])) week = +w.week; }
  });
  // completed trades: players by name; future draft picks (FP_franchise_year_round) as [year, round, original team]
  const fp = (ids) => ids.map((i) => /^FP_(\d+)_(\d{4})_(\d+)$/.exec(i)).filter(Boolean).map((m) => [+m[2], +m[3], +m[1]]).filter((k) => k[1] <= 5);
  const trades = arr((T || {}).transaction).filter((x) => x.type === 'TRADE' && x.franchise && x.franchise2).map((x) => {
    const g1 = csv(x.franchise1_gave_up), g2 = csv(x.franchise2_gave_up), names = (ids) => ids.map(nm).filter(Boolean).map((p) => p[0]);
    return { ts: (+x.timestamp || 0) * 1000, picks: g1.concat(g2).some((i) => /^(FP|DP)_/.test(i)), sides: [{ rid: +x.franchise, got: names(g2), gave: names(g1), pk: fp(g2) }, { rid: +x.franchise2, got: names(g1), gave: names(g2), pk: fp(g1) }] };
  }).sort((a, b) => b.ts - a.ts).slice(0, 60);
  // the draft picks each team owns in the next seasons: [year, round, original team]
  const own = {}; arr(((FDP || {}).futureDraftPicks || {}).franchise).forEach((f) => { own[+f.id] = arr(f.futureDraftPick).map((k) => [+k.year, +k.round, +k.originalPickFor]).filter((k) => k[0] && k[1] && k[1] <= 5); });
  const fut = Object.values(own).some((x) => x.length);
  teams.forEach((t) => { if (own[t.rid]) t.pk = own[t.rid]; });
  return { id: String(id), name: String(L.name || 'MFL league').slice(0, 80), season: String(season), week: week || reg + 1, slots, rec, pteams: 6, regWeeks: reg, teams, sched,
    trades, lineups, dyn: fut || +L.taxiSquad > 0 };
}
function trimFfNba(id, ST, R, RU, TR, SB, WKS) {
  const lg = (ST && ST.league) || {};
  let starters = 0; arr(RU.rosterPositions).forEach((p) => { if (p.group === 'START') starters += +p.start || 0; });
  // points leagues give points per stat; category leagues do not
  let pts = false; const sc = {}, CAT = { PTS: 'pts', REB: 'reb', AST: 'ast', STL: 'stl', BLK: 'blk', TO: 'to', '3PM': 'tpm' };
  arr(RU.groups).forEach((g) => arr(g.scoringRules).forEach((r) => { const v = +((r.pointsPer || {}).value ?? ((r.points || {}).value / (r.forEvery || 1))); const k = CAT[String((r.category || {}).abbreviation || '').toUpperCase()]; if (isFinite(v) && v) { pts = true; if (k) sc[k] = v; } }));
  const teams = arr((R || {}).rosters).map((x) => { const t = x.team || {}, o = t.recordOverall || {};
    return { rid: +t.id, name: String(t.name || 'Team ' + t.id).slice(0, 60), rec: [+o.wins || 0, +o.losses || 0, +o.ties || 0], pf: +((t.pointsFor || {}).value) || 0, p: arr(x.players).map((y) => { const p = y.proPlayer || {}; return p.nameFull ? [String(p.nameFull).slice(0, 60), String(p.position || ''), String(p.proTeamAbbreviation || ''), 20] : null; }).filter(Boolean) }; });
  const seen = new Set();
  const trades = [].concat(...(TR || []).map((t) => arr((t || {}).trades))).filter((t) => /EXECUTED/.test(t.status || '') && arr(t.teams).length === 2 && !seen.has(t.id) && seen.add(t.id)).map((t) => {
    const s = t.teams.map((x) => ({ rid: +((x.team || {}).id), got: arr(x.playersObtained).map((p) => (p.proPlayer || {}).nameFull).filter(Boolean) }));
    return { id: String(t.id || ''), ts: +t.approvedOn || +t.proposedOn || 0, sides: [{ rid: s[0].rid, got: s[0].got, gave: s[1].got }, { rid: s[1].rid, got: s[1].got, gave: s[0].got }] };
  });
  // title odds: the regular season is every period whose games are set and not playoff games; the games left are the ones from this period on
  const cur = +(((SB || {}).schedulePeriod || {}).ordinal) || 1, periods = arr((SB || {}).eligibleSchedulePeriods).map((p) => +p.ordinal).filter(Boolean);
  const wk = (WKS || []).filter(([, sb]) => sb && arr(sb.games).length && !arr(sb.games).some((g) => g.isPlayoffs || g.isConsolation));
  const reg = wk.length ? Math.max(...wk.map(([w]) => w)) : 0, pteams = periods.length - reg >= 3 ? 6 : 4;
  const sched = [].concat(...wk.filter(([w]) => w >= cur).map(([w, sb]) => arr(sb.games).map((g) => [w, +((g.away || {}).id), +((g.home || {}).id)]).filter((m) => m[1] && m[2])));
  return { id: String(id), sport: 'nba', name: String(lg.name || 'Fleaflicker league').slice(0, 80), season: String((ST && ST.season) || ''), week: cur, starters: starters || 10, pteams: reg ? pteams : 0, regWeeks: reg, sched,
    cat: !pts, sc: pts ? sc : null, teams, trades, dyn: (+lg.maxKeepers || 0) >= 6 };
}
function trimFf(id, ST, R, RU, SB, TR, ROS, WKS) {
  const lg = (ST && ST.league) || {}, slots = { 0: 0, 2: 0, 4: 0, 6: 0, 7: 0, 23: 0, 17: 0, 16: 0, 20: +RU.numBench || 0, 21: 0 };
  arr(RU.rosterPositions).forEach((p) => {
    const e = arr(p.eligibility), n = +p.start || 0, l = String(p.label || '');
    if (p.group === 'INJURED') { slots[21] += +p.max || 1; return; }
    if (p.group !== 'START' || !n) return;
    if (e.length === 1) { const k = { QB: 0, RB: 2, WR: 4, TE: 6, K: 17, 'D/ST': 16 }[e[0]]; if (k != null) slots[k] += n; return; }
    if (e.includes('QB') && e.some((x) => x !== 'QB')) slots[7] += n; else if (/RB|WR|TE/.test(l)) slots[23] += n;
  });
  let rec = 0;
  arr(RU.groups).forEach((g) => arr(g.scoringRules).forEach((r) => { if (r.category && r.category.id === 41) rec = +((r.pointsPer || {}).value ?? ((r.points || {}).value / (r.forEvery || 1))) || 0; }));
  // this week's lineups: FetchRoster per team puts players in START, bench (no group) and INJURED groups
  const slotOf = {}; let lineups = false;
  (ROS || []).forEach((r) => arr((r || {}).groups).forEach((g) => arr(g.slots).forEach((s) => { const pp = ((s.leaguePlayer || {}).proPlayer) || {}; if (!pp.id) return; slotOf[pp.id] = g.group === 'START' ? 0 : g.group === 'INJURED' ? 21 : 20; if (g.group === 'START') lineups = true; })));
  const teams = arr((R || {}).rosters).map((x) => {
    const t = x.team || {}, o = t.recordOverall || {};
    return { rid: +t.id, name: String(t.name || 'Team ' + t.id).slice(0, 60), rec: [o.wins || 0, o.losses || 0, o.ties || 0], pf: +((t.pointsFor || {}).value) || 0,
      p: arr(x.players).map((y) => { const p = y.proPlayer || {}, ps = XPOS[String(p.position || '').toUpperCase()]; return ps && p.nameFull ? [String(p.nameFull).slice(0, 60), ps, xt(p.proTeamAbbreviation), slotOf[p.id] ?? 20] : null; }).filter(Boolean) };
  });
  const periods = arr((SB || {}).eligibleSchedulePeriods).map((p) => +p.ordinal).filter(Boolean), n = periods.length;
  const reg = n >= 15 ? n - 2 : n || 14, pteams = n - reg >= 3 ? 6 : 4;
  const sched = (WKS || []).map(([w, sb]) => [w, arr((sb || {}).games).map((g) => [+((g.away || {}).id), +((g.home || {}).id), +(((g.awayScore || {}).score || {}).value) || 0, +(((g.homeScore || {}).score || {}).value) || 0]).filter((m) => m[0] && m[1])]).filter((x) => x[1].length);
  const seen = new Set();
  const trades = [].concat(...(TR || []).map((t) => arr((t || {}).trades))).filter((t) => /EXECUTED/.test(t.status || '') && arr(t.teams).length === 2 && !seen.has(t.id) && seen.add(t.id)).map((t) => {
    const s = t.teams.map((x) => ({ rid: +((x.team || {}).id), got: arr(x.playersObtained).map((p) => (p.proPlayer || {}).nameFull).filter(Boolean),
      pk: arr(x.picksObtained).map((k) => { const q = k.pick || k; return [+q.season, +((q.slot || {}).round), +(((q.originalOwner || {}).id) || 0)]; }).filter((k) => k[0] && k[1] && k[1] <= 5) }));
    return { id: String(t.id || ''), ts: +t.approvedOn || +t.proposedOn || 0, picks: s.some((x) => x.pk.length), sides: [{ rid: s[0].rid, got: s[0].got, gave: s[1].got, pk: s[0].pk }, { rid: s[1].rid, got: s[1].got, gave: s[0].got, pk: s[1].pk }] };
  });
  const week = +(((SB || {}).schedulePeriod || {}).ordinal) || 1;
  return { id: String(id), name: String(lg.name || 'Fleaflicker league').slice(0, 80), season: String((ST && ST.season) || ''), week, slots, rec, pteams, regWeeks: reg, teams, sched,
    trades, lineups, dyn: (+lg.maxKeepers || 0) >= 6 };
}
const UA = { Accept: 'application/json', 'User-Agent': 'FairCatch/1.0 (+https://amit20b.github.io/fair-catch/)' };
async function xget(url) { const r = await fetch(url, { headers: UA, redirect: 'follow' }); if (!r.ok) throw Object.assign(new Error('answered ' + r.status), { st: r.status }); return r.json(); }
async function xcached(key, ttl, make, keep = () => true) {
  const ck = new Request('https://cache.fair-catch.invalid/' + key), cache = caches.default;
  const hit = await cache.match(ck); if (hit) return hit.json();
  const out = await make();
  if (keep(out)) await cache.put(ck, new Response(JSON.stringify(out), { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'max-age=' + ttl } }));
  return out;
}
async function mflLeague(id, season, key) {
  // a private league: read with the member's own API key for it (sent by the app each time, never kept here)
  const B = `https://api.myfantasyleague.com/${season}/export?JSON=1&L=${id}${key ? '&APIKEY=' + encodeURIComponent(key) : ''}&TYPE=`;
  const L = await xget(B + 'league');
  // a wrong league ID says "Invalid league ID"; a private league read without its key says something else
  if (!L.league) { const msg = String((L.error || {}).$t || ''); throw Object.assign(new Error(!msg || /invalid league/i.test(msg) ? 'NOTFOUND' : 'PRIVATE'), { st: !msg || /invalid league/i.test(msg) ? 404 : 403 }); }
  const [R, ST, SC, RU, T, FDP] = await Promise.all(['rosters', 'leagueStandings', 'schedule', 'rules', 'transactions&TRANS_TYPE=TRADE', 'futureDraftPicks'].map((t) => xget(B + t).catch(() => ({}))));
  if (!R.rosters) throw Object.assign(new Error('PRIVATE'), { st: 403 });
  const players = await xcached('mfl/players/' + season, 86400, async () => {
    const P = await xget(`https://api.myfantasyleague.com/${season}/export?TYPE=players&JSON=1`), o = {};
    arr((P.players || {}).player).forEach((p) => { const ps = String(p.position || '').toUpperCase(); if (XPOS[ps]) o[p.id] = [ps === 'DEF' ? String(p.name || '') : String(p.name || '').replace(/^([^,]+), (.+)$/, '$2 $1'), ps, p.team || '']; });
    return o;
  });
  // the current week = the first week without scores
  let wk = 0; arr((SC.schedule || {}).weeklySchedule).some((w) => { const ms = arr(w.matchup); if (ms.length && ms.every((m) => arr(m.franchise).every((f) => !+f.score))) { wk = +w.week; return true; } return false; });
  const W = wk ? await xget(B + 'weeklyResults&W=' + wk).catch(() => ({})) : {};
  return trimMfl(id, season, L.league, R.rosters, ST.leagueStandings, SC.schedule, RU.rules, players, T.transactions, W.weeklyResults, FDP);
}
async function ffLeague(id, sport) {
  const F = (t, q = '') => `https://www.fleaflicker.com/api/${t}?sport=${sport}&league_id=${id}${q}`;
  if (sport === 'NBA') { // basketball: rosters, scoring, trades, and the games left for title odds (no weekly lineups)
    const [ST, R, RU, TR, SB] = await Promise.all([xget(F('FetchLeagueStandings')), xget(F('FetchLeagueRosters')), xget(F('FetchLeagueRules')).catch(() => ({})),
      Promise.all([0, 10].map((o) => xget(F('FetchTrades', '&filter=TRADES_COMPLETED&result_offset=' + o)).catch(() => ({})))), xget(F('FetchLeagueScoreboard')).catch(() => ({}))]);
    if (!R.rosters || !R.rosters.length) throw Object.assign(new Error('NOTFOUND'), { st: 404 });
    // the matchups of this period and the ones after it (read once a week and kept together, like football)
    const cur = +(((SB || {}).schedulePeriod || {}).ordinal) || 1, season = (ST && ST.season) || '';
    const periods = arr((SB || {}).eligibleSchedulePeriods).map((p) => +p.ordinal).filter((w) => w > cur).slice(0, 26);
    const lite = (x) => ({ games: arr((x || {}).games).map((g) => ({ away: { id: (g.away || {}).id }, home: { id: (g.home || {}).id }, isPlayoffs: !!g.isPlayoffs, isConsolation: !!g.isConsolation })) });
    const later = await xcached(`ffwk/NBA/${id}/${season}/${cur}`, 7 * 86400, () =>
      Promise.all(periods.map((w) => xget(F('FetchLeagueScoreboard', '&scoring_period=' + w)).then((x) => [w, lite(x)]).catch(() => [w, null]))), (o) => o.every((x) => x[1])).catch(() => []);
    return trimFfNba(id, ST, R, RU, TR, SB, [[cur, lite(SB)]].concat(later));
  }
  const [ST, R, RU, SB] = await Promise.all([xget(F('FetchLeagueStandings')), xget(F('FetchLeagueRosters')), xget(F('FetchLeagueRules')).catch(() => ({})), xget(F('FetchLeagueScoreboard')).catch(() => ({}))]);
  if (!R.rosters || !R.rosters.length) throw Object.assign(new Error('NOTFOUND'), { st: 404 });
  const cur = +(((SB || {}).schedulePeriod || {}).ordinal) || 1, season = (ST && ST.season) || '';
  const periods = arr((SB || {}).eligibleSchedulePeriods).map((p) => +p.ordinal).filter(Boolean);
  // every week of the season, for the schedule. Only the current week changes during the week, so the others
  // (final scores before it, matchups after it) are read once a week and kept together in one cache entry
  // (not one per week: the free plan allows 50 outside calls per request)
  const lite = (x) => ({ games: arr((x || {}).games).map((g) => ({ away: { id: (g.away || {}).id }, home: { id: (g.home || {}).id }, awayScore: g.awayScore, homeScore: g.homeScore })) });
  const others = await xcached(`ffwk/${sport}/${id}/${season}/${cur}`, 7 * 86400, () =>
    Promise.all(periods.slice(0, 18).filter((w) => w !== cur).map((w) => xget(F('FetchLeagueScoreboard', '&scoring_period=' + w)).then((x) => [w, lite(x)]).catch(() => [w, null]))), (o) => o.every((x) => x[1]));
  const wks = others.concat(periods.includes(cur) ? [[cur, SB]] : []).sort((a, b) => a[0] - b[0]);
  const teamIds = R.rosters.map((x) => (x.team || {}).id).filter(Boolean).slice(0, 16);
  const [TR, ROS] = await Promise.all([
    Promise.all([0, 10].map((o) => xget(F('FetchTrades', '&filter=TRADES_COMPLETED&result_offset=' + o)).catch(() => ({})))),
    Promise.all(teamIds.map((t) => xget(F('FetchRoster', '&team_id=' + t)).catch(() => null))),
  ]);
  return trimFf(id, ST, R, RU, SB, TR, ROS, wks);
}
async function ffPicks(id, sport) {
  const F = (t, q = '') => `https://www.fleaflicker.com/api/${t}?sport=${sport}&league_id=${id}${q}`;
  const ST = await xget(F('FetchLeagueStandings'));
  const ids = [].concat(...arr(ST.divisions).map((d) => arr(d.teams).map((t) => +t.id))).filter(Boolean).slice(0, 16);
  if (!ids.length) throw Object.assign(new Error('NOTFOUND'), { st: 404 });
  const all = await Promise.all(ids.map((t) => xget(F('FetchTeamPicks', '&team_id=' + t)).then((j) => [t, arr(j.picks)]).catch(() => [t, null])));
  if (all.some((x) => !x[1])) throw new Error('some teams did not answer');
  // each team lists the picks it owns and its own picks owned by others: put each pick with its owner once
  const out = {}, seen = new Set();
  all.forEach(([t, ps]) => ps.forEach((k) => {
    const y = +k.season, r = +((k.slot || {}).round), owner = +((k.ownedBy || {}).id) || t, orig = +((k.originalOwner || {}).id) || owner;
    if (!y || !r || r > 5 || seen.has(y + '|' + r + '|' + orig)) return; seen.add(y + '|' + r + '|' + orig);
    (out[owner] = out[owner] || []).push([y, r, orig]);
  }));
  return { picks: out };
}
async function xleagueRoute(req, env, url) {
  if (req.method !== 'GET') return json(req, { error: 'not allowed' }, 405);
  const kind = url.pathname.startsWith('/mfl/') ? 'mfl' : 'ff';
  // Fleaflicker: a user's leagues by email (the email is only passed on to Fleaflicker, never kept)
  if (url.pathname === '/ff/user') {
    const email = String(url.searchParams.get('email') || '').trim().slice(0, 200), sport = url.searchParams.get('sport') === 'NBA' ? 'NBA' : 'NFL';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return json(req, { error: 'Enter the email of your Fleaflicker account.' }, 400);
    const j = await xget(`https://www.fleaflicker.com/api/FetchUserLeagues?sport=${sport}&email=${encodeURIComponent(email)}`).catch(() => ({}));
    return json(req, { leagues: arr(j.leagues).map((l) => ({ id: String(l.id), name: String(l.name || 'League').slice(0, 80), team: l.ownedTeam ? { id: +l.ownedTeam.id, name: String(l.ownedTeam.name || '').slice(0, 60) } : null })) });
  }
  const id = (url.searchParams.get('id') || '').replace(/\D/g, '').slice(0, 10);
  if (url.pathname === '/ff/picks') {
    if (!id) return json(req, { error: 'Enter your league ID.' }, 400);
    const sport = url.searchParams.get('sport') === 'NBA' ? 'NBA' : 'NFL';
    try { return json(req, await xcached(`ffpk/${sport}/${id}`, 6 * 3600, () => ffPicks(id, sport))); }
    catch (e) { return json(req, { error: e.message === 'NOTFOUND' ? 'NOTFOUND' : 'Could not reach Fleaflicker right now.' }, e.message === 'NOTFOUND' ? 404 : 502); }
  }
  const now = new Date(), season = ((url.searchParams.get('season') || '').replace(/\D/g, '').slice(0, 4)) || String(now.getUTCMonth() < 2 ? now.getUTCFullYear() - 1 : now.getUTCFullYear());
  if (!id) return json(req, { error: 'Enter your league ID.' }, 400);
  try {
    const key = kind === 'mfl' ? String(req.headers.get('X-MFL-Key') || '').trim() : '';
    if (key && !/^[A-Za-z0-9+/=_.-]{8,80}$/.test(key)) return json(req, { error: 'PRIVATE' }, 403);
    // a league read with a key is kept apart from the public copy (by a hash of the key), so only that key gets it back
    const sport = kind === 'ff' && url.searchParams.get('sport') === 'NBA' ? 'NBA' : 'NFL';
    const ck = key ? `${kind}2k/${season}/${id}/${(await sha(key)).slice(0, 20)}` : `${kind}2/${sport === 'NBA' ? 'nba/' : ''}${season}/${id}`;
    const out = await xcached(ck, 600, () => (kind === 'mfl' ? mflLeague(id, season, key) : ffLeague(id, sport))).catch((e) => { console.warn('league read failed', kind, id, e && e.message); throw e; });
    if (!out.teams.length || !out.teams.some((t) => t.p.length)) return json(req, { error: 'NOTFOUND' }, 404);
    return json(req, out);
  } catch (e) {
    if (e.st === 404 || e.st === 400 || e.message === 'NOTFOUND') return json(req, { error: 'NOTFOUND' }, 404);
    if (e.st === 401 || e.st === 403 || e.message === 'PRIVATE') return json(req, { error: 'PRIVATE' }, 403);
    throw e;
  }
}

async function hit(D, k, windowMs) {
  const now = Date.now();
  await D.prepare('INSERT INTO limits (k, n, first) VALUES (?1, 1, ?2) ON CONFLICT(k) DO UPDATE SET n = CASE WHEN first < ?3 THEN 1 ELSE n + 1 END, first = CASE WHEN first < ?3 THEN ?2 ELSE first END').bind(k, now, now - windowMs).run();
  const r = await D.prepare('SELECT n FROM limits WHERE k = ?1').bind(k).first();
  if (Math.random() < 0.02) await D.prepare('DELETE FROM limits WHERE first < ?1').bind(now - 2 * 864e5).run();
  return r ? r.n : 1;
}
async function count(D, k, windowMs) {
  const r = await D.prepare('SELECT n, first FROM limits WHERE k = ?1').bind(k).first();
  return r && r.first >= Date.now() - windowMs ? r.n : 0;
}
const LOCK_N = 8, LOCK_MS = 15 * 60000, SIGNUPS_PER_DAY = 5;
const WEAK = new Set(['password', 'password1', 'password123', '12345678', '123456789', '1234567890', 'qwerty123', 'qwertyuiop', '11111111', '00000000', 'iloveyou', 'football', 'football1', 'fantasy1', 'abcd1234', 'letmein1', '87654321', 'aaaaaaaa', 'passw0rd', 'welcome1']);
const pwProblem = (pw) => pw.length < 8 || pw.length > 200 ? 'Use a password of at least 8 characters.' : WEAK.has(pw.toLowerCase()) ? 'That password is too easy to guess. Pick another one.' : '';
// stricter brake for password guesses: 10 tries a minute per address, per instance
const AMEM = new Map();
function authTooMany(req) {
  const ip = req.headers.get('CF-Connecting-IP') || 'x', now = Date.now(), w = AMEM.get(ip) || { t: now, n: 0 };
  if (now - w.t > 60000) { w.t = now; w.n = 0; }
  w.n++; AMEM.set(ip, w); if (AMEM.size > 5000) AMEM.clear();
  return w.n > 10;
}
async function authRoute(req, env, url) {
  const p = url.pathname, D = await db(env);
  const len = +(req.headers.get('Content-Length') || 0);
  if (len > (p === '/auth/sync' ? 600 * 1024 : 16 * 1024)) return json(req, { error: 'Too much data.' }, 413);
  if (p === '/auth/config' && req.method === 'GET') {
    const c = await D.prepare('SELECT COUNT(*) AS n FROM promo_used').first();
    return json(req, { google: !!(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET), spots: Math.max(0, PROMO_SLOTS - (c ? c.n : 0)), days: PROMO_DAYS, email: mailOn(env) });
  }
  if ((p === '/auth/signup' || p === '/auth/login') && req.method === 'POST') {
    if (authTooMany(req)) return json(req, { error: 'Too many tries. Wait a minute and try again.' }, 429);
    const b = await req.json().catch(() => ({}));
    const email = cleanEmail(b.email), pw = String(b.password || '');
    if (!okEmail(email)) return json(req, { error: 'Enter a valid email address.' }, 400);
    if (p === '/auth/signup') {
      const bad = pwProblem(pw); if (bad) return json(req, { error: bad }, 400);
      if (await D.prepare('SELECT id FROM users WHERE email = ?1').bind(email).first()) return json(req, { error: 'That email already has an account. Sign in instead.' }, 409);
      const ipk = 'su:' + await sha((req.headers.get('CF-Connecting-IP') || 'x') + day(Date.now()));
      if (await count(D, ipk, 864e5) >= SIGNUPS_PER_DAY) return json(req, { error: 'Too many new accounts from this connection today. Try again tomorrow.' }, 429);
      await hit(D, ipk, 864e5);
      const salt = hex(rand(16)), u = await createUser(D, env, email, { pw: await hashPw(pw, salt), salt });
      let sent = false;
      if (mailOn(env)) { try { await sendVerify(req, env, D, u, b.app); sent = true; } catch (e) { console.warn('verify mail failed', e.message); } }
      return json(req, { token: await newSession(D, u.id), user: userOut(u, env), welcome: true, verify_sent: sent });
    }
    const lk = 'lf:' + await sha(email);
    if (await count(D, lk, LOCK_MS) >= LOCK_N) return json(req, { error: 'Too many wrong passwords for this account. Wait 15 minutes' + (mailOn(env) ? ', or reset your password.' : '.') }, 429);
    const u = await D.prepare('SELECT * FROM users WHERE email = ?1').bind(email).first();
    if (!u || !u.pw) { await hit(D, lk, LOCK_MS); if (u && u.google_sub) return json(req, { error: 'This account uses Google. Tap "Continue with Google".' }, 401); await hashPw(pw || 'x', '00'.repeat(16)); return json(req, { error: 'Wrong email or password.' }, 401); }
    if (!same(await hashPw(pw, u.salt), u.pw)) { await hit(D, lk, LOCK_MS); return json(req, { error: 'Wrong email or password.' }, 401); }
    await D.prepare('DELETE FROM limits WHERE k = ?1').bind(lk).run();
    return json(req, { token: await newSession(D, u.id), user: userOut(u, env) });
  }
  if (p === '/auth/forgot' && req.method === 'POST') {
    if (authTooMany(req)) return json(req, { error: 'Too many tries. Wait a minute and try again.' }, 429);
    if (!mailOn(env)) return json(req, { error: 'Password reset by email is not available yet. Write to support.' }, 503);
    const b = await req.json().catch(() => ({}));
    const email = cleanEmail(b.email);
    const u = okEmail(email) ? await D.prepare('SELECT * FROM users WHERE email = ?1').bind(email).first() : null;
    if (u) {
      const t = await newToken(D, u.id, 'reset', 30);
      const link = safeReturn(b.app || '') + '#fc_reset=' + t;
      try { await sendMail(env, u.email, 'Reset your Fair Catch password', 'Reset your Fair Catch password (the link works for 30 minutes): ' + link, mailHtml('Reset your password', 'Tap the button to choose a new password. The link works for 30 minutes.', 'Choose a new password', link)); }
      catch (e) { console.warn('reset mail failed', e.message); }
    }
    return json(req, { ok: true });
  }
  if (p === '/auth/reset' && req.method === 'POST') {
    if (authTooMany(req)) return json(req, { error: 'Too many tries. Wait a minute and try again.' }, 429);
    const b = await req.json().catch(() => ({}));
    const nw = String(b.new || '');
    const bad = pwProblem(nw); if (bad) return json(req, { error: bad }, 400);
    const uid = await useToken(D, b.token, 'reset');
    if (!uid) return json(req, { error: 'This reset link has expired or was already used. Ask for a new one.' }, 400);
    const salt = hex(rand(16));
    await D.prepare('UPDATE users SET pw = ?1, salt = ?2, verified = 1 WHERE id = ?3').bind(await hashPw(nw, salt), salt, uid).run();
    await D.prepare('DELETE FROM sessions WHERE user_id = ?1').bind(uid).run();
    const u = await D.prepare('SELECT * FROM users WHERE id = ?1').bind(uid).first();
    return json(req, { token: await newSession(D, uid), user: userOut(u, env) });
  }
  const u = await sessionUser(req, D);
  if (!u) return json(req, { error: 'Signed out. Sign in again.' }, 401);
  if (p === '/auth/sync' && req.method === 'GET') {
    const r = await D.prepare('SELECT data, updated FROM user_data WHERE user_id = ?1').bind(u.id).first();
    return json(req, r ? { data: r.data, updated: r.updated } : { data: null, updated: 0 });
  }
  if (p === '/auth/sync' && req.method === 'POST') {
    const b = await req.json().catch(() => ({}));
    const data = typeof b.data === 'string' ? b.data : '';
    if (!data || data.length > 512 * 1024) return json(req, { error: 'Too much to save.' }, 413);
    try { const o = JSON.parse(data); if (!o || typeof o !== 'object' || Array.isArray(o)) throw 0; } catch { return json(req, { error: 'bad data' }, 400); }
    const now = Date.now();
    await D.prepare('INSERT INTO user_data (user_id, data, updated) VALUES (?1, ?2, ?3) ON CONFLICT(user_id) DO UPDATE SET data = ?2, updated = ?3').bind(u.id, data, now).run();
    return json(req, { ok: true, updated: now });
  }
  if (p === '/auth/verify/send' && req.method === 'POST') {
    if (!mailOn(env)) return json(req, { error: 'Email is not set up yet.' }, 503);
    if (u.verified) return json(req, { ok: true, already: true });
    if (authTooMany(req)) return json(req, { error: 'Too many tries. Wait a minute and try again.' }, 429);
    const b = await req.json().catch(() => ({}));
    try { await sendVerify(req, env, D, u, b.app); } catch (e) { return json(req, { error: 'Could not send the email. Try again later.' }, 502); }
    return json(req, { ok: true });
  }
  if (p === '/auth/me' && req.method === 'GET') { await D.prepare('UPDATE users SET last_seen = ?1 WHERE id = ?2').bind(Date.now(), u.id).run(); return json(req, { user: userOut(u, env) }); }
  if (p === '/auth/logout' && req.method === 'POST') {
    await D.prepare('DELETE FROM sessions WHERE hash = ?1').bind(await sha((req.headers.get('Authorization') || '').slice(7).trim())).run();
    return json(req, { ok: true });
  }
  if (p === '/auth/password' && req.method === 'POST') {
    if (authTooMany(req)) return json(req, { error: 'Too many tries. Wait a minute and try again.' }, 429);
    const b = await req.json().catch(() => ({}));
    const nw = String(b.new || '');
    const bad = pwProblem(nw); if (bad) return json(req, { error: bad }, 400);
    if (u.pw && !same(await hashPw(String(b.old || ''), u.salt), u.pw)) return json(req, { error: 'Your current password is not right.' }, 401);
    const salt = hex(rand(16));
    await D.prepare('UPDATE users SET pw = ?1, salt = ?2 WHERE id = ?3').bind(await hashPw(nw, salt), salt, u.id).run();
    await D.prepare('DELETE FROM sessions WHERE user_id = ?1 AND hash != ?2').bind(u.id, await sha((req.headers.get('Authorization') || '').slice(7).trim())).run();
    return json(req, { ok: true, others_signed_out: true });
  }
  if (p === '/auth/logout_all' && req.method === 'POST') {
    await D.prepare('DELETE FROM sessions WHERE user_id = ?1').bind(u.id).run();
    return json(req, { ok: true });
  }
  if (p === '/auth/delete' && req.method === 'POST') {
    if (u.pw) {
      if (authTooMany(req)) return json(req, { error: 'Too many tries. Wait a minute and try again.' }, 429);
      const b = await req.json().catch(() => ({}));
      if (!same(await hashPw(String(b.password || ''), u.salt), u.pw)) return json(req, { error: 'Type your password to delete the account.' }, 401);
    }
    await D.batch([D.prepare('DELETE FROM sessions WHERE user_id = ?1').bind(u.id), D.prepare('DELETE FROM user_data WHERE user_id = ?1').bind(u.id), D.prepare('DELETE FROM tokens WHERE user_id = ?1').bind(u.id), D.prepare('DELETE FROM users WHERE id = ?1').bind(u.id)]);
    return json(req, { ok: true });
  }
  return json(req, { error: 'not found' }, 404);
}
/* ---------- stats ---------- */
const ONLINE_MS = 150000;   // a visitor counts as online if the app pinged within the last 2.5 minutes (it pings every minute while open)
const day = (ms) => new Date(ms).toISOString().slice(0, 10);
async function statsRoute(req, env, url) {
  const D = await db(env), now = Date.now();
  // an app error report: message and place only (no personal data); the same error is counted, not stored again
  if (url.pathname === '/stats/err' && req.method === 'POST') {
    const b = await req.json().catch(() => ({}));
    const clip = (v, n) => String(v || '').replace(/[\u0000-\u001f]/g, ' ').slice(0, n);
    const msg = clip(b.m, 300), where = clip(b.w, 200).replace(/[?#].*$/, ''), ver = clip(b.v, 40), ua = clip(b.u, 60);
    if (!msg) return json(req, { ok: true });
    await D.prepare('CREATE TABLE IF NOT EXISTS app_errors (h TEXT PRIMARY KEY, msg TEXT, at_where TEXT, ver TEXT, ua TEXT, n INTEGER NOT NULL, first INTEGER NOT NULL, last INTEGER NOT NULL)').run();
    const h = await sha(msg + '|' + where);
    await D.prepare('INSERT INTO app_errors (h, msg, at_where, ver, ua, n, first, last) VALUES (?1, ?2, ?3, ?4, ?5, 1, ?6, ?6) ON CONFLICT(h) DO UPDATE SET n = n + 1, last = ?6, ver = ?4, ua = ?5').bind(h, msg, where, ver, ua, now).run();
    if (Math.random() < 0.05) await D.prepare('DELETE FROM app_errors WHERE h NOT IN (SELECT h FROM app_errors ORDER BY last DESC LIMIT 300)').run();
    return json(req, { ok: true });
  }
  if (url.pathname === '/stats/ping' && req.method === 'POST') {
    const b = await req.json().catch(() => ({}));
    const vid = String(b.vid || '');
    if (!/^[A-Za-z0-9_-]{16,48}$/.test(vid)) return json(req, { error: 'bad id' }, 400);
    const u = await sessionUser(req, D);
    await D.batch([
      D.prepare('INSERT INTO visits (vid, first, last, uid, pings) VALUES (?1, ?2, ?2, ?3, 1) ON CONFLICT(vid) DO UPDATE SET last = ?2, uid = COALESCE(?3, uid), pings = pings + 1').bind(vid, now, u ? u.id : null),
      D.prepare('INSERT OR IGNORE INTO visit_days (day, vid) VALUES (?1, ?2)').bind(day(now), vid),
      ...(u ? [D.prepare('UPDATE users SET last_seen = ?1 WHERE id = ?2').bind(now, u.id)] : []),
    ]);
    return json(req, { ok: true });
  }
  if (url.pathname === '/admin/stats' && req.method === 'GET') {
    const u = await sessionUser(req, D);
    if (!u || !owners(env).includes(u.email)) return json(req, { error: 'Owner only. Sign in with the owner account.' }, 403);
    const since = day(now - 29 * 864e5);
    const [users, online, onlineSigned, vToday, v7, vAll, sess, promo, daysV, daysU] = await Promise.all([
      D.prepare('SELECT id, email, created, pro_until, promo, google_sub IS NOT NULL AS google, pw IS NOT NULL AS password, last_seen, verified, (SELECT updated FROM user_data WHERE user_id = users.id) AS synced FROM users ORDER BY created DESC').all(),
      D.prepare('SELECT COUNT(*) AS n FROM visits WHERE last > ?1').bind(now - ONLINE_MS).first(),
      D.prepare('SELECT COUNT(DISTINCT uid) AS n FROM visits WHERE last > ?1 AND uid IS NOT NULL').bind(now - ONLINE_MS).first(),
      D.prepare('SELECT COUNT(*) AS n FROM visit_days WHERE day = ?1').bind(day(now)).first(),
      D.prepare('SELECT COUNT(DISTINCT vid) AS n FROM visit_days WHERE day >= ?1').bind(day(now - 6 * 864e5)).first(),
      D.prepare('SELECT COUNT(*) AS n FROM visits').first(),
      D.prepare('SELECT COUNT(*) AS n FROM sessions WHERE expires > ?1').bind(now).first(),
      D.prepare('SELECT COUNT(*) AS n FROM promo_used').first(),
      D.prepare('SELECT day, COUNT(*) AS n FROM visit_days WHERE day >= ?1 GROUP BY day ORDER BY day').bind(since).all(),
      D.prepare("SELECT strftime('%Y-%m-%d', created / 1000, 'unixepoch') AS day, COUNT(*) AS n FROM users WHERE created >= ?1 GROUP BY day ORDER BY day").bind(Date.parse(since)).all(),
    ]);
    const own = owners(env);
    return json(req, {
      now, online_ms: ONLINE_MS,
      online: online.n, online_signed_in: onlineSigned.n,
      visitors_today: vToday.n, visitors_7d: v7.n, visitors_all: vAll.n,
      sessions_active: sess.n, promo_used: promo.n, promo_slots: PROMO_SLOTS,
      users: users.results.map((x) => ({ email: x.email, created: x.created, last_seen: x.last_seen || null, method: x.google ? (x.password ? 'Google + email' : 'Google') : 'Email', promo: !!x.promo, owner: own.includes(x.email), pro: own.includes(x.email) || (x.pro_until || 0) > now, pro_until: x.pro_until || null, verified: !!(x.verified || x.google), synced: x.synced || null })),
      days_visitors: daysV.results, days_signups: daysU.results,
    });
  }
  return json(req, { error: 'not found' }, 404);
}

async function googleRoute(req, env, url) {
  const redirect_uri = url.origin + '/auth/google/callback';
  if (url.pathname === '/auth/google') {
    if (!env.GOOGLE_CLIENT_ID) return new Response('Google sign-in is not set up.', { status: 503 });
    const nonce = crypto.randomUUID();
    const state = b64(JSON.stringify({ r: safeReturn(url.searchParams.get('return') || ''), n: nonce }));
    const q = new URLSearchParams({ client_id: env.GOOGLE_CLIENT_ID, redirect_uri, response_type: 'code', scope: 'openid email', state, prompt: 'select_account' });
    return new Response(null, { status: 302, headers: { Location: 'https://accounts.google.com/o/oauth2/v2/auth?' + q, 'Set-Cookie': 'fc_g=' + nonce + '; Max-Age=600; Path=/auth/google/callback; HttpOnly; Secure; SameSite=Lax' } });
  }
  let back = DEFAULT_RETURN, nonce = '';
  try { const st = JSON.parse(atob(url.searchParams.get('state').replace(/-/g, '+').replace(/_/g, '/'))); back = safeReturn(st.r); nonce = String(st.n || ''); } catch {}
  const go = (frag) => new Response(null, { status: 302, headers: { Location: back + '#' + frag, 'Set-Cookie': 'fc_g=; Max-Age=0; Path=/auth/google/callback; HttpOnly; Secure; SameSite=Lax' } });
  const mine = ((req.headers.get('Cookie') || '').match(/(?:^|;\s*)fc_g=([^;]+)/) || [])[1] || '';
  if (!nonce || nonce !== mine) { console.warn('google callback refused: state mismatch'); return go('fc_err=' + encodeURIComponent('Sign-in expired, try again.')); }
  const code = url.searchParams.get('code');
  if (!code) return go('fc_err=' + encodeURIComponent('Google sign-in was cancelled.'));
  try {
    const t = await (await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ code, client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET, redirect_uri, grant_type: 'authorization_code' }) })).json();
    if (!t.access_token) throw new Error('Google did not sign you in.');
    const info = await (await fetch('https://openidconnect.googleapis.com/v1/userinfo', { headers: { Authorization: 'Bearer ' + t.access_token } })).json();
    if (!info.sub || !info.email || info.email_verified === false) throw new Error('Your Google email is not verified.');
    const D = await db(env), email = cleanEmail(info.email);
    let u = await D.prepare('SELECT * FROM users WHERE google_sub = ?1').bind(info.sub).first();
    let welcome = false;
    if (!u) {
      u = await D.prepare('SELECT * FROM users WHERE email = ?1').bind(email).first();
      if (u) await D.prepare('UPDATE users SET google_sub = ?1 WHERE id = ?2').bind(info.sub, u.id).run();
      else { u = await createUser(D, env, email, { google_sub: info.sub }); welcome = true; }
    }
    return go(new URLSearchParams({ fc_tok: await newSession(D, u.id), ...(welcome ? { fc_new: '1' } : {}) }).toString());
  } catch (e) { return go('fc_err=' + encodeURIComponent(e.message || 'Google sign-in failed.')); }
}

async function token(env, params) {
  const r = await fetch(TOKEN, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Authorization': 'Basic ' + btoa(env.YAHOO_CLIENT_ID + ':' + env.YAHOO_CLIENT_SECRET) },
    body: new URLSearchParams(params),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw new Error(j.error_description || j.error || 'Yahoo sign-in failed');
  return { access_token: j.access_token, refresh_token: j.refresh_token, expires_in: j.expires_in || 3600 };
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const redirect_uri = url.origin + '/callback';
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(req) });

    if (url.pathname === '/login') {
      // a one-time code is put in the state AND in a short cookie; /callback only continues when both match (stops forged sign-ins)
      const nonce = crypto.randomUUID();
      const state = b64(JSON.stringify({ r: safeReturn(url.searchParams.get('return') || ''), n: nonce }));
      const q = new URLSearchParams({ client_id: env.YAHOO_CLIENT_ID, redirect_uri, response_type: 'code', scope: 'fspt-r', state });   // fspt-r = Fantasy Sports, read only (without it Yahoo answers 403 to every API call)
      return new Response(null, { status: 302, headers: { Location: AUTH + '?' + q, 'Set-Cookie': 'fc_n=' + nonce + '; Max-Age=600; Path=/callback; HttpOnly; Secure; SameSite=Lax' } });
    }

    if (url.pathname === '/callback') {
      let back = DEFAULT_RETURN, nonce = '';
      try { const st = JSON.parse(atob(url.searchParams.get('state').replace(/-/g, '+').replace(/_/g, '/'))); back = safeReturn(st.r); nonce = String(st.n || ''); } catch {}
      const clear = { 'Set-Cookie': 'fc_n=; Max-Age=0; Path=/callback; HttpOnly; Secure; SameSite=Lax' };
      const go = (frag) => new Response(null, { status: 302, headers: { Location: back + '#' + frag, ...clear } });
      const mine = ((req.headers.get('Cookie') || '').match(/(?:^|;\s*)fc_n=([^;]+)/) || [])[1] || '';
      if (!nonce || nonce !== mine) { console.warn('callback refused: state does not match the browser that started the sign-in'); return go('yahoo_error=' + encodeURIComponent('sign-in expired, try again')); }
      const code = url.searchParams.get('code');
      if (!code) return go('yahoo_error=' + encodeURIComponent(url.searchParams.get('error') || 'cancelled'));
      try {
        const t = await token(env, { grant_type: 'authorization_code', code, redirect_uri });
        return go(new URLSearchParams({ yahoo_at: t.access_token, yahoo_rt: t.refresh_token || '', yahoo_exp: String(t.expires_in) }).toString());
      } catch (e) {
        return go('yahoo_error=' + encodeURIComponent(e.message));
      }
    }

    if (url.pathname === '/auth/google' || url.pathname === '/auth/google/callback') return googleRoute(req, env, url);
    if (url.pathname === '/auth/verify' && req.method === 'GET') {
      const back = safeReturn(url.searchParams.get('r') || '');
      try {
        const D = await db(env), uid = await useToken(D, url.searchParams.get('t'), 'verify');
        if (!uid) return Response.redirect(back + '#fc_err=' + encodeURIComponent('That link has expired. Open Account and send a new one.'), 302);
        await D.prepare('UPDATE users SET verified = 1 WHERE id = ?1').bind(uid).run();
        const u = await D.prepare('SELECT * FROM users WHERE id = ?1').bind(uid).first();
        if (u && !u.promo) await givePromo(D, env, u);
        return Response.redirect(back + '#fc_verified=1', 302);
      } catch (e) { return Response.redirect(back + '#fc_err=' + encodeURIComponent('Could not confirm right now. Try the link again.'), 302); }
    }

    if ((url.pathname === '/refresh' || url.pathname.startsWith('/api/') || url.pathname.startsWith('/auth/') || url.pathname.startsWith('/stats/') || url.pathname.startsWith('/admin/') || url.pathname.startsWith('/espn/') || url.pathname.startsWith('/mfl/') || url.pathname.startsWith('/ff/') || url.pathname.startsWith('/fx/')) && !fromApp(req)) { console.warn('blocked: origin not allowed', req.headers.get('Origin') || 'none'); return json(req, { error: 'not allowed' }, 403); }
    if (await tooMany(req, env)) { console.warn('rate limited'); return json(req, { error: 'too many requests, try again in a minute' }, 429); }


    if (url.pathname === '/espn/league' || url.pathname === '/espn/roster') {
      try { return await espnRoute(req, env, url); }
      catch (e) { console.warn('espn error', e && e.message); return json(req, { error: 'Could not reach ESPN right now.' }, 502); }
    }
    if (url.pathname === '/fx/raw') {
      try { return await fxRoute(req, url); }
      catch (e) { console.warn('fantrax error', e && e.message); return json(req, { error: 'Could not reach Fantrax right now.' }, 502); }
    }
    if (url.pathname === '/mfl/league' || url.pathname === '/ff/league' || url.pathname === '/ff/user' || url.pathname === '/ff/picks') {
      try { return await xleagueRoute(req, env, url); }
      catch (e) { console.warn('league read error', e && e.message); return json(req, { error: 'Could not reach that site right now.' }, 502); }
    }
    if (url.pathname.startsWith('/stats/') || url.pathname.startsWith('/admin/')) {
      try { return await statsRoute(req, env, url); }
      catch (e) { console.warn('stats error', e && e.message); return json(req, { error: e.status ? e.message : 'Something went wrong.' }, e.status || 500); }
    }
    if (url.pathname.startsWith('/auth/')) {
      try { return await authRoute(req, env, url); }
      catch (e) { console.warn('auth error', e && e.message); return json(req, { error: e.status ? e.message : 'Something went wrong. Try again.' }, e.status || 500); }
    }

    if (url.pathname === '/refresh' && req.method === 'POST') {
      const { refresh_token } = await req.json().catch(() => ({}));
      if (!refresh_token) return json(req, { error: 'missing refresh_token' }, 400);
      try { return json(req, await token(env, { grant_type: 'refresh_token', refresh_token, redirect_uri })); }
      catch (e) { return json(req, { error: e.message }, 401); }
    }

    if (url.pathname.startsWith('/api/') && req.method === 'GET') {
      const auth = req.headers.get('Authorization') || '';
      if (!auth.startsWith('Bearer ')) return json(req, { error: 'not signed in' }, 401);
      const path = url.pathname.slice(5) + url.search;
      if (/\.\.|^\/|:\/\//.test(path) || !/^(users;use_login=1|league\/|team\/)/.test(path)) return json(req, { error: 'bad path' }, 400);
      const target = FANTASY + path + (url.search ? '&' : '?') + 'format=json';
      const r = await fetch(target, { headers: { Authorization: auth, 'User-Agent': UA['User-Agent'] } });
      return new Response(await r.text(), { status: r.status, headers: { 'Content-Type': 'application/json', ...cors(req) } });
    }

    return new Response('Fair Catch Yahoo helper is running.', { headers: { 'Content-Type': 'text/plain' } });
  },
};
