"""Data probe (run by .github/workflows/data-probe.yml, manual only).
Downloads public league samples used to test the server's league readers. Reads only public data; logs in nowhere."""
import json, urllib.request, urllib.error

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


for t in ('league', 'rosters', 'leagueStandings', 'schedule', 'rules'):
    c, b = get(f'https://api.myfantasyleague.com/2026/export?TYPE={t}&L=10005&JSON=1')
    log.write(f'mfl {t} {c} {len(b)}\n'); open(f'mfl_{t}.json', 'w').write(b)
FF = 'https://www.fleaflicker.com/api/'
for t in ('FetchLeagueStandings', 'FetchLeagueRosters', 'FetchLeagueRules', 'FetchLeagueScoreboard'):
    c, b = get(FF + f'{t}?sport=NFL&league_id=197269')
    log.write(f'ff {t} {c} {len(b)}\n'); open(f'ff_{t}.json', 'w').write(b)
teams = []
for d in json.loads(open('ff_FetchLeagueStandings.json').read()).get('divisions', []):
    teams += [t['id'] for t in d.get('teams', [])]
allp = {}
for t in teams:
    c, b = get(FF + f'FetchTeamPicks?sport=NFL&league_id=197269&team_id={t}')
    allp[t] = json.loads(b).get('picks', []) if c == 200 else None
open('ff_teampicks.json', 'w').write(json.dumps(allp))
B = 'https://lm-api-reads.fantasy.espn.com/apis/v3/games/ffl/seasons/2026/segments/0/leagues/42654852'
c, b = get(B + '?view=mTeam&view=mRoster&view=mSettings&view=mMatchupScore&view=mStatus')
log.write(f'espn {c} {len(b)}\n'); open('espn_league.json', 'w').write(b)
c, b = get(B + '?view=kona_player_info', {'x-fantasy-filter': json.dumps({'players': {'filterIds': {'value': [3043078, 4241389]}}})})
log.write(f'espn kona {c} {b[:300]}\n'); open('espn_kona.json', 'w').write(b[:20000])
log.close()
print(open('log.txt').read())
