"""Data probe (run by .github/workflows/data-probe.yml, manual only). Reads only public data; logs in nowhere.
Current probe: checks the live Fantrax connection (our server's /fx/raw and the site's player-name files)."""
import urllib.request, urllib.error

UA = {'Accept': 'application/json', 'User-Agent': 'FairCatch/1.0 (+https://amit20b.github.io/fair-catch/)', 'Origin': 'https://amit20b.github.io'}
log = open('log.txt', 'w')


def get(url):
    try:
        with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=40) as r:
            return r.status, r.read().decode('utf-8', 'replace')
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode('utf-8', 'replace')[:300]
    except Exception as e:  # noqa
        return 0, str(e)[:300]


W = 'https://fair-catch-yahoo.amitibaum.workers.dev/fx/raw?m='
S = 'https://amit20b.github.io/fair-catch/'
for name, url in [('live_info', W + 'getLeagueInfo&id=v744203wmmvjqzv6'), ('live_rosters', W + 'getTeamRosters&id=v744203wmmvjqzv6'),
                  ('live_standings', W + 'getStandings&id=v744203wmmvjqzv6'), ('live_picks', W + 'getDraftPicks&id=v744203wmmvjqzv6'),
                  ('live_badid', W + 'getLeagueInfo&id=zzzzzzzzzzzzzzzz'), ('site_nfl', S + 'fx/nfl.json'), ('site_nba', S + 'fx/nba.json'),
                  ('site_index', S), ('site_nba_page', S + 'nba.html')]:
    c, b = get(url)
    extra = ''
    if name.startswith('site_index'): extra = ' has_fx=%s has_bm=%s' % ('fxRaw' in b, 'ESPN_BM' in b)
    if name == 'site_nba_page': extra = ' has_fx=%s' % ('fxGet' in b)
    log.write(f'{name} {c} size={len(b)}{extra} {b[:120]!r}\n')
log.close()
print(open('log.txt').read())
