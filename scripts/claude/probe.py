"""Data probe (run by .github/workflows/data-probe.yml, manual only).
Downloads a few public samples used to design features: draft-pick ownership on MyFantasyLeague and
Fleaflicker, the ESPN league activity feed (trades), and basketball leagues on ESPN and Fleaflicker.
Writes small files into the current folder. Reads only public data; logs in nowhere."""
import json, random, urllib.request, urllib.error

UA = {'Accept': 'application/json', 'User-Agent': 'FairCatch/1.0 (+https://amit20b.github.io/fair-catch/)'}
log = open('log.txt', 'w')


def get(url, headers=None):
    req = urllib.request.Request(url, headers={**UA, **(headers or {})})
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            return r.status, r.read().decode('utf-8', 'replace')
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode('utf-8', 'replace')[:300]
    except Exception as e:  # noqa
        return 0, str(e)[:300]


def save(name, body, n=60000):
    open(name, 'w').write(body[:n])


# 2. Fleaflicker basketball: find a league with players this season
FF = 'https://www.fleaflicker.com/api/'
nba = None
for lid in random.sample(range(250000, 460000), 45):
    c, b = get(FF + f'FetchLeagueRosters?sport=NBA&league_id={lid}')
    if c == 200 and '"proPlayer"' in b:
        try:
            j = json.loads(b)
            if any(len(r.get('players', [])) > 5 for r in j.get('rosters', [])):
                nba = lid; save('ff_nba_rosters.json', b, 60000); break
        except Exception as e:  # noqa
            pass
log.write(f'ff nba league {nba}\n')
if nba:
    for t in ('FetchLeagueRules', 'FetchLeagueScoreboard', 'FetchLeagueStandings'):
        c, b = get(FF + f'{t}?sport=NBA&league_id={nba}')
        log.write(f'ff nba {t} {c}\n'); save(f'ff_nba_{t}.json', b, 40000)
    try:
        tid = json.loads(open('ff_nba_rosters.json').read())['rosters'][0]['team']['id']
        c, b = get(FF + f'FetchRoster?sport=NBA&league_id={nba}&team_id={tid}')
        save('ff_nba_roster1.json', b, 40000)
    except Exception as e:  # noqa
        log.write(f'ff nba roster {e}\n')

# 3. ESPN: find public leagues, then read the activity feed (trades) and basketball
E = 'https://lm-api-reads.fantasy.espn.com/apis/v3/games/'
FILT = {"topics": {"filterType": {"value": ["ACTIVITY_TRANSACTIONS"]}, "limit": 50, "limitPerMessageSet": {"value": 25}, "offset": 0,
                   "sortMessageDate": {"sortPriority": 1, "sortAsc": False}, "sortFor": {"sortPriority": 2, "sortAsc": False},
                   "filterIncludeMessageTypeIds": {"value": [178, 180, 179, 239, 181, 244]}}}


def find(game, season, tries):
    found = []
    pool = random.sample(range(100000, 2000000), tries // 2) + random.sample(range(2000000, 200000000), tries - tries // 2)
    for lid in pool:
        c, b = get(f'{E}{game}/seasons/{season}/segments/0/leagues/{lid}?view=mSettings')
        log.write(f'espn {game} {lid} {c}\n')
        if c == 200:
            found.append(lid)
            if len(found) >= 3:
                break
    return found


ffl = [x for x in (42654852,) if get(f'{E}ffl/seasons/2026/segments/0/leagues/{x}?view=mSettings')[0] == 200] or find('ffl', 2026, 30)
log.write(f'espn ffl public {ffl}\n')
for i, lid in enumerate(ffl):
    c, b = get(f'{E}ffl/seasons/2026/segments/0/leagues/{lid}/communication/?view=kona_league_communication',
               {'x-fantasy-filter': json.dumps(FILT)})
    log.write(f'espn comm {lid} {c} {b[:200]}\n'); save(f'espn_comm_{i}.json', b, 60000)
    if i == 0:
        c, b = get(f'{E}ffl/seasons/2026/segments/0/leagues/{lid}?view=mTeam&view=mRoster&view=mSettings')
        save('espn_league_0.json', b, 30000)
fba = find('fba', 2027, 30)
log.write(f'espn fba public {fba}\n')
for lid in fba[:1]:
    c, b = get(f'{E}fba/seasons/2027/segments/0/leagues/{lid}?view=mTeam&view=mRoster&view=mSettings&view=mMatchupScore&view=mStatus')
    log.write(f'espn fba {lid} {c}\n'); save('espn_fba.json', b, 80000)
log.close()
print(open('log.txt').read()[-3000:])
