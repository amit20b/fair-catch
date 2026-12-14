"""Data probe (run by .github/workflows/data-probe.yml, manual only).
Current probe: standings and schedules for Title odds on more platforms (Fantrax football, and basketball on ESPN,
Fleaflicker and Fantrax). Writes small files into the current folder. Reads only public data; logs in nowhere."""
import json, random, urllib.request, urllib.error
UA = {'Accept': 'application/json', 'User-Agent': 'FairCatch/1.0 (+https://amit20b.github.io/fair-catch/)'}
log = open('log.txt', 'w')
def get(url, headers=None):
    req = urllib.request.Request(url, headers={**UA, **(headers or {})})
    try:
        with urllib.request.urlopen(req, timeout=25) as r:
            return r.status, r.read().decode('utf-8', 'replace')
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode('utf-8', 'replace')[:300]
    except Exception as e:  # noqa
        return 0, str(e)[:300]
def save(name, body, n=200000):
    open(name, 'w').write(body[:n])
def keys(b):
    try:
        j = json.loads(b); return list(j.keys()) if isinstance(j, dict) else f'list[{len(j)}]'
    except Exception as e:  # noqa
        return 'not json'
# 1. Fantrax (football league from earlier probes): league info (does it carry the schedule?), standings, scores
X = 'https://www.fantrax.com/fxea/general/'
NFL = 'v744203wmmvjqzv6'
for t in ():
    c, b = get(X + t + '?leagueId=' + NFL)
    log.write(f'fx {t} {c} len={len(b)} keys={keys(b)}\n'); save(f'fx_{t}.json', b)
# 2. Fleaflicker basketball: find a league with players this season, then standings, rules and scoreboards
FF = 'https://www.fleaflicker.com/api/'
nba = None
for lid in random.sample(range(150000, 650000), 200):
    c, b = get(FF + f'FetchLeagueStandings?sport=NBA&league_id={lid}')
    if c == 200 and '"divisions"' in b and '"recordOverall"' in b:
        nba = lid; save('ff_nba_standings.json', b); break
log.write(f'ff nba league {nba}\n')
if nba:
    c, b = get(FF + f'FetchLeagueScoreboard?sport=NBA&league_id={nba}')
    log.write(f'ff nba scoreboard {c} len={len(b)} keys={keys(b)}\n'); save('ff_nba_scoreboard.json', b)
    try:
        j = json.loads(b); per = [p.get('ordinal') for p in j.get('eligibleSchedulePeriods', [])]; cur = (j.get('schedulePeriod') or {}).get('ordinal')
        log.write(f'ff nba periods {per} current {cur}\n')
        if cur and per and cur < max(per):
            c, b = get(FF + f'FetchLeagueScoreboard?sport=NBA&league_id={nba}&scoring_period={cur + 1}')
            log.write(f'ff nba next scoreboard {c} len={len(b)}\n'); save('ff_nba_scoreboard_next.json', b)
    except Exception as e:  # noqa
        log.write(f'ff nba periods error {e}\n')
    c, b = get(FF + f'FetchLeagueRules?sport=NBA&league_id={nba}')
    log.write(f'ff nba rules {c} len={len(b)}\n'); save('ff_nba_rules.json', b)
# 3. ESPN basketball: find public leagues, then teams, settings, status and the schedule (mMatchupScore)
E = 'https://lm-api-reads.fantasy.espn.com/apis/v3/games/'
found = []
for lid in random.sample(range(100000, 2000000), 120) + random.sample(range(2000000, 200000000), 120):
    c, b = get(f'{E}fba/seasons/2027/segments/0/leagues/{lid}?view=mSettings')
    if c == 200:
        found.append(lid)
        if len(found) >= 2: break
log.write(f'espn fba public {found}\n')
for i, lid in enumerate(found):
    c, b = get(f'{E}fba/seasons/2027/segments/0/leagues/{lid}?view=mTeam&view=mSettings&view=mStatus&view=mMatchupScore')
    log.write(f'espn fba {lid} matchupscore {c} len={len(b)}\n'); save(f'espn_fba_{i}.json', b, 400000)
    c, b = get(f'{E}fba/seasons/2027/segments/0/leagues/{lid}?view=mSchedule')
    log.write(f'espn fba {lid} schedule {c} len={len(b)}\n'); save(f'espn_fba_sched_{i}.json', b, 400000)
# 4. the live server: basketball league reads still answer (title odds fields), and a found Fleaflicker league through it
W = 'https://fair-catch-yahoo.amitibaum.workers.dev'
for path in ['/espn/league?sport=nba&id=1', '/ff/league?sport=NBA&id=1'] + ([f'/ff/league?sport=NBA&id={nba}'] if nba else []) + [f'/espn/league?sport=nba&id={x}' for x in found[:1]]:
    c, b = get(W + path, {'Origin': 'https://amit20b.github.io'})
    try:
        j = json.loads(b); info = {k: (j.get(k) if not isinstance(j.get(k), list) else len(j.get(k))) for k in ('error', 'week', 'pteams', 'regWeeks', 'sched')}
        info['rec0'] = (j.get('teams') or [{}])[0].get('rec')
    except Exception as e:  # noqa
        info = b[:120]
    log.write(f'server {path} {c} {info}\n')
log.close()
print(open('log.txt').read()[-3000:])
