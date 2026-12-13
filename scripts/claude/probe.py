"""Data probe (run by .github/workflows/data-probe.yml, manual only). Reads only public data; logs in nowhere.
Current probe: the published Fantrax API (fxea), to design the Fantrax league connection."""
import json, urllib.request, urllib.error

UA = {'Accept': 'application/json', 'User-Agent': 'FairCatch/1.0 (+https://amit20b.github.io/fair-catch/)'}
log = open('log.txt', 'w')


def get(url, headers=None, ua=True, data=None):
    h = {**(UA if ua else {'Accept': 'application/json'}), **(headers or {})}
    req = urllib.request.Request(url, headers=h, data=data)
    try:
        with urllib.request.urlopen(req, timeout=40) as r:
            return r.status, dict(r.headers), r.read().decode('utf-8', 'replace')
    except urllib.error.HTTPError as e:
        return e.code, dict(e.headers or {}), e.read().decode('utf-8', 'replace')[:600]
    except Exception as e:  # noqa
        return 0, {}, str(e)[:300]


X = 'https://www.fantrax.com/fxea/general/'
NFL = 'v744203wmmvjqzv6'   # a public dynasty football league used by an open-source project
NHL = 'uf1sdl47mo6nzpr6'   # a public league from Fantrax API notes (shape check)
for name, url, kw in [
    ('fx_info', X + 'getLeagueInfo?leagueId=' + NFL, {}),
    ('fx_rosters', X + 'getTeamRosters?leagueId=' + NFL, {}),
    ('fx_standings', X + 'getStandings?leagueId=' + NFL, {}),
    ('fx_picks', X + 'getDraftPicks?leagueId=' + NFL, {}),
    ('fx_results', X + 'getDraftResults?leagueId=' + NFL, {}),
    ('fx_scores', X + 'getMatchupScores?leagueId=' + NFL, {}),
    ('fx_rosters_noua', X + 'getTeamRosters?leagueId=' + NFL, {'ua': False}),
    ('fx_nhl_rosters', X + 'getTeamRosters?leagueId=' + NHL, {}),
    ('fx_ids_nfl', X + 'getPlayerIds?sport=NFL', {}),
    ('fx_ids_nba', X + 'getPlayerIds?sport=NBA', {}),
    ('fx_adp_nba', X + 'getAdp?sport=NBA&limit=5', {}),
    ('fx_leagues_bad', X + 'getLeagues?userSecretId=zzzzzzzzzzzzzzzz', {}),
    ('fx_info_bad', X + 'getLeagueInfo?leagueId=zzzzzzzzzzzzzzzz', {}),
    ('fx_cors', X + 'getStandings?leagueId=' + NFL, {'headers': {'Origin': 'https://amit20b.github.io'}}),
]:
    c, hd, b = get(url, **kw)
    hh = {k: v for k, v in hd.items() if k.lower() in ('access-control-allow-origin', 'content-type', 'cache-control', 'cf-cache-status', 'server', 'content-length')}
    log.write(f'{name} {c} size={len(b)} hdr={hh} {b[:160]!r}\n')
    open(f'{name}.json', 'w').write(b[:3000000])
log.close()
print(open('log.txt').read())
