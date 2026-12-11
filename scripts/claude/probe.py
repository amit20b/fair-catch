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
F = lambda o: {'x-fantasy-filter': json.dumps({'players': o})}
for name, url, h in [
    ('r_a', B + '?view=mRoster', F({'filterStatsForTopScoringPeriodIds': {'value': 1, 'additionalValue': ['002026']}, 'filterRanksForScoringPeriodIds': {'value': [1]}})),
    ('r_b', B + '?view=mRoster', F({'filterStatsForTopScoringPeriodIds': {'value': 1, 'additionalValue': ['002026']}, 'filterRanksForScoringPeriodIds': {'value': [1]}, 'filterRanksForRankTypes': {'value': ['PPR']}, 'filterRanksForSlotIds': {'value': [0]}})),
    ('r_c', B + '?view=mRoster', F({'filterStatsForSourceIds': {'value': [1]}, 'filterStatsForSplitTypeIds': {'value': [0]}, 'filterStatsForExternalIds': {'value': [2026]}})),
    ('r_none', B + '?view=mRoster', None),
]:
    c, b = get(url, h)
    log.write(f'{name} {c} size={len(b)} {b[:200]}\n'); open(f'{name}.json', 'w').write(b[:400000])
log.close()
print(open('log.txt').read())
