"""Data probe (run by .github/workflows/data-probe.yml, manual only). Reads only public data; logs in nowhere."""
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


G = 'https://lm-api-reads.fantasy.espn.com/apis/v3/games/ffl/seasons/2026'
B = G + '/segments/0/leagues/42654852'
ids = [3043078, 4241389, 3139477]
for name, url, h in [
    ('wl', G + '/players?view=players_wl', {'x-fantasy-filter': json.dumps({'filterIds': {'value': ids}})}),
    ('wl2', G + '/players?scoringPeriodId=0&view=players_wl', {'x-fantasy-filter': json.dumps({'filterActive': {'value': True}})}),
    ('light', B + '?view=mTeam&view=mSettings&view=mStatus', None),
    ('roster_ids', B + '?view=mRoster', {'x-fantasy-filter': json.dumps({'players': {'filterStatsForTopScoringPeriodIds': {'value': 0}, 'filterRanksForScoringPeriodIds': {'value': [0]}}})}),
    ('kona_small', B + '?view=kona_player_info', {'x-fantasy-filter': json.dumps({'players': {'filterIds': {'value': ids}, 'filterStatsForTopScoringPeriodIds': {'value': 0}, 'filterRanksForScoringPeriodIds': {'value': [0]}}})}),
]:
    c, b = get(url, h)
    log.write(f'{name} {c} size={len(b)} {b[:400]}\n'); open(f'{name}.json', 'w').write(b[:30000])
log.close()
print(open('log.txt').read())
