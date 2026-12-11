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


# 1. MyFantasyLeague future draft picks (and this year's draft, if any)
for L in ('10000', '10005'):
    for t in ('futureDraftPicks', 'draftResults'):
        c, b = get(f'https://api.myfantasyleague.com/2026/export?TYPE={t}&L={L}&JSON=1')
        log.write(f'mfl {L} {t} {c} {b[:200]}\n'); save(f'mfl_{L}_{t}.json', b, 20000)

# 2. Fleaflicker team picks (league 197269), and basketball leagues of the same user
FF = 'https://www.fleaflicker.com/api/'
c, b = get(FF + 'FetchLeagueStandings?sport=NFL&league_id=197269')
teams = []
try:
    for d in json.loads(b).get('divisions', []):
        teams += [t['id'] for t in d.get('teams', [])]
except Exception as e:  # noqa
    log.write(f'ff standings parse {e}\n')
log.write(f'ff teams {teams}\n')
for t in teams[:2]:
    c, b = get(FF + f'FetchTeamPicks?sport=NFL&league_id=197269&team_id={t}')
    log.write(f'ff picks {t} {c} {b[:200]}\n'); save(f'ff_picks_{t}.json', b, 30000)
c, b = get(FF + 'FetchLeagueRosters?sport=NFL&league_id=197269')
save('ff_rosters_nfl.json', b, 8000)
for sp in ('NBA',):
    c, b = get(FF + f'FetchUserLeagues?sport={sp}&user_id=474882')
    log.write(f'ff user leagues {sp} {c} {b[:300]}\n')
# a few public Fleaflicker basketball leagues: the site lists them on its public league pages
nba_ids = []
for lid in random.sample(range(10000, 400000), 25):
    c, b = get(FF + f'FetchLeagueStandings?sport=NBA&league_id={lid}')
    if c == 200 and '"divisions"' in b:
        nba_ids.append(lid)
        if len(nba_ids) >= 2:
            break
log.write(f'ff nba leagues {nba_ids}\n')
for lid in nba_ids[:1]:
    for t in ('FetchLeagueRosters', 'FetchLeagueRules', 'FetchLeagueScoreboard'):
        c, b = get(FF + f'{t}?sport=NBA&league_id={lid}')
        log.write(f'ff nba {lid} {t} {c}\n'); save(f'ff_nba_{t}.json', b, 40000)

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


ffl = find('ffl', 2026, 60)
log.write(f'espn ffl public {ffl}\n')
for i, lid in enumerate(ffl):
    c, b = get(f'{E}ffl/seasons/2026/segments/0/leagues/{lid}/communication/?view=kona_league_communication',
               {'x-fantasy-filter': json.dumps(FILT)})
    log.write(f'espn comm {lid} {c} {b[:200]}\n'); save(f'espn_comm_{i}.json', b, 60000)
    if i == 0:
        c, b = get(f'{E}ffl/seasons/2026/segments/0/leagues/{lid}?view=mTeam&view=mRoster&view=mSettings')
        save('espn_league_0.json', b, 30000)
fba = find('fba', 2027, 50)
log.write(f'espn fba public {fba}\n')
for lid in fba[:1]:
    c, b = get(f'{E}fba/seasons/2027/segments/0/leagues/{lid}?view=mTeam&view=mRoster&view=mSettings&view=mMatchupScore&view=mStatus')
    log.write(f'espn fba {lid} {c}\n'); save('espn_fba.json', b, 80000)
log.close()
print(open('log.txt').read()[-3000:])
