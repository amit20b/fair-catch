"""Fair Catch NBA values. Usage: values.py <sleeper folder> [site json out]. Writes values.json next to the folder,
and with a second argument the compact file the basketball page reads (site/nba/values.json).
Per-game estimate = season rate shrunk toward a prior (last season + preseason projection), k games.
Points: league scoring per game -> value above replacement x expected games left.
9-cat: per-game z-scores over the rosterable pool, FG%/FT% weighted by attempts, turnovers full weight.
Dynasty: current value x age curve (+ youth upside), picks on a ladder.
"""
import json, sys, math, unicodedata, datetime
D = sys.argv[1]
J = lambda f: json.load(open(f'{D}/{f}'))
P, S, Q, R = J('players.json'), J('season.json'), J('prev.json'), J('proj.json')
K = 18            # shrink strength (games)
TEAMS, SLOTS = 12, 10
POOL = TEAMS * 13  # rosterable players
SEASON_G = 82
TODAY = datetime.date.today()
CATS = ['fg', 'ft', 'tpm', 'pts', 'reb', 'ast', 'stl', 'blk', 'to']
BASE = ['pts', 'reb', 'ast', 'stl', 'blk', 'to', 'tpm', 'fgm', 'fga', 'ftm', 'fta', 'dd', 'td']
TO_W = 1.0
PTS_SCORING = {'pts': 1, 'reb': 1.2, 'ast': 1.5, 'stl': 3, 'blk': 3, 'to': -1}

def norm(s):
    return unicodedata.normalize('NFKD', s).encode('ascii', 'ignore').decode().lower().replace('.', '').replace("'", '').strip()

team_g = {}
for pid, s in S.items():
    t = (P.get(pid) or {}).get('t')
    if t and s.get('gp'):
        team_g[t] = max(team_g.get(t, 0), s['gp'])

def rate(d):
    g = d.get('gp') or 0
    return ({k: (d.get(k) or 0) / g for k in BASE}, g) if g else (None, 0)

def age(p):
    try:
        b = datetime.date.fromisoformat(p['b'])
        return (TODAY - b).days / 365.25
    except Exception:
        return p.get('a')

players = []
for pid, p in P.items():
    if not p.get('ac') or not p.get('t'):
        continue
    cur, g = rate(S.get(pid, {}))
    prv, gp = rate(Q.get(pid, {}))
    pj = R.get(pid) or {}
    proj = {k: pj.get(k) or 0 for k in BASE} if pj.get('pts') is not None else None
    # prior: average of last season (if 20+ games) and preseason projection
    pri = [x for x in [(prv if gp >= 20 else None), proj] if x]
    prior = {k: sum(x[k] for x in pri) / len(pri) for k in BASE} if pri else None
    if not cur and not prior:
        continue
    if cur and prior:
        w = g / (g + K)
        est = {k: w * cur[k] + (1 - w) * prior[k] for k in BASE}
    else:
        est = cur or prior
    # availability: share of team games played (shrunk to 0.85), minus injury absence
    tg = team_g.get(p['t'], 21)
    share = ((g or 0) + 0.85 * 10) / (tg + 10)
    left = SEASON_G - tg
    exp_g = left * min(1, share)
    inj = p.get('i')
    miss = {'Out': 10, 'IR': 30, 'DTD': 1, 'GTD': 0.5}.get(inj, 0)
    exp_g = max(0, exp_g - miss * min(1, share))
    players.append(dict(id=pid, name=p['n'], team=p['t'], pos=p.get('p'), age=age(p), inj=inj, gp=g,
                        est=est, cur=cur, exp_g=exp_g, left=left, adp_dyn=pj.get('adp_dynasty'), adp=pj.get('adp_std')))

# ---- points ----
for x in players:
    x['fp'] = sum(x['est'][k] * v for k, v in PTS_SCORING.items())
    x['fp_now'] = sum(x['cur'][k] * v for k, v in PTS_SCORING.items()) if x['cur'] else None
srt = sorted(players, key=lambda x: -x['fp'])
repl = srt[TEAMS * SLOTS]['fp']
for x in players:
    x['pts_var'] = (x['fp'] - repl) * x['exp_g']

# ---- 9-cat z-scores (iterate pool) ----
def soft(z):  # one extreme category should not decide a player alone
    return z if abs(z) <= 3 else math.copysign(3 + (abs(z) - 3) * 0.5, z)

def zscore(pool_ids):
    pool = [x for x in players if x['id'] in pool_ids]
    lg_fg = sum(x['est']['fgm'] for x in pool) / sum(x['est']['fga'] for x in pool)
    lg_ft = sum(x['est']['ftm'] for x in pool) / max(1e-9, sum(x['est']['fta'] for x in pool))
    def raw(x):
        e = x['est']
        return {'fg': e['fgm'] - lg_fg * e['fga'], 'ft': e['ftm'] - lg_ft * e['fta'], 'tpm': e['tpm'], 'pts': e['pts'],
                'reb': e['reb'], 'ast': e['ast'], 'stl': e['stl'], 'blk': e['blk'], 'to': -e['to']}
    vals = [raw(x) for x in pool]
    mu = {c: sum(v[c] for v in vals) / len(vals) for c in CATS}
    sd = {c: math.sqrt(sum((v[c] - mu[c]) ** 2 for v in vals) / len(vals)) or 1 for c in CATS}
    for x in players:
        r = raw(x)
        x['z'] = {c: soft((r[c] - mu[c]) / sd[c]) for c in CATS}
        x['z9'] = sum(v * (TO_W if c == 'to' else 1) for c, v in x['z'].items())

pool = {x['id'] for x in sorted(players, key=lambda x: -x['fp'])[:POOL]}
for _ in range(3):
    zscore(pool)
    pool = {x['id'] for x in sorted(players, key=lambda x: -x['z9'])[:POOL]}
zrep = sorted(players, key=lambda x: -x['z9'])[TEAMS * SLOTS]['z9']
for x in players:
    x['cat_var'] = (x['z9'] - zrep) * x['exp_g']

# ---- dynasty: 5 seasons, growth by age, discounted; blended with Sleeper dynasty ADP (draft market) ----
def growth(a):
    if a < 21: return 1.08
    if a < 24: return 1.05
    if a < 27: return 1.02
    if a < 30: return 1.0
    if a < 32: return 0.95
    if a < 35: return 0.90
    return 0.85
for x in players:
    a = x['age'] or 26; f = x['fp']; tot = 0
    for y in range(5):
        tot += max(0, f - repl) * 70 * (0.85 ** y)
        f *= growth(a + y)
    x['dyn_stats'] = tot
ds = sorted((x['dyn_stats'] for x in players), reverse=True)
for x in players:
    adp = x.get('adp_dyn')
    if adp and adp < 400:
        mkt = ds[min(len(ds) - 1, int(adp) - 1)]
        w = 0.6 if (P[x['id']].get('y') or 0) <= 2 else 0.4
        x['dyn'] = (1 - w) * x['dyn_stats'] + w * mkt
    else:
        x['dyn'] = x['dyn_stats']

json.dump([{k: v for k, v in x.items() if k not in ('est', 'cur', 'z')} for x in players], open(f'{D}/../values.json', 'w'))
if len(sys.argv) > 2:
    keep = [x for x in players if x['fp'] > 8 or (x.get('adp_dyn') or 999) < 300]
    if len(keep) < 250 or sorted(players, key=lambda x: -x['fp'])[0]['fp'] < 30:
        sys.exit('nba: values look wrong (%d players), not written' % len(keep))
    # default-settings values (points redraft, dynasty, 9-cat redraft; 12 teams) on the app's 0-10,000 scale, for the player pages
    mx = {k: max(max(x[k] for x in players), 1e-9) for k in ('pts_var', 'dyn', 'cat_var')}
    sv = lambda x, k: max(0, round(x[k] / mx[k] * 10000))
    out = {'date': TODAY.isoformat(), 'season': J('state.json').get('season'), 'k': K,
           'stats': BASE, 'players': [{
               'id': x['id'], 'n': x['name'], 't': x['team'], 'p': x['pos'] or [], 'a': round(x['age'], 1) if x['age'] else None,
               'y': P[x['id']].get('y') or 0, 'no': (str(P[x['id']].get('nu')) if P[x['id']].get('nu') not in (None, '') else None), 'i': x['inj'], 'gp': int(x['gp'] or 0), 'eg': round(x['exp_g'], 1),
               'ad': x['adp_dyn'] if (x.get('adp_dyn') or 999) < 400 else None,
               's': [round(x['est'][k], 2) for k in BASE],
               'c': [round(x['cur'][k], 1) for k in BASE] if x['cur'] else None,
               'v': [sv(x, 'pts_var'), sv(x, 'dyn'), sv(x, 'cat_var')]} for x in keep]}
    json.dump(out, open(sys.argv[2], 'w'), separators=(',', ':'))
    print('nba: %d players written to %s' % (len(keep), sys.argv[2]))
if __name__ == '__main__' and len(sys.argv) <= 2:
    for key in ['fp', 'pts_var', 'z9', 'cat_var', 'dyn']:
        top = sorted(players, key=lambda x: -x[key])[:15]
        print(key, ' | '.join(f"{x['name']} {x[key]:.1f}" for x in top))
