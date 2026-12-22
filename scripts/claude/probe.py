"""Data probe (run by .github/workflows/data-probe.yml, manual only).
Current probe: how the live server answers for each platform, to pick fixed public leagues for the daily check.
Reads only public data through published interfaces; logs in nowhere."""
import json, urllib.request, urllib.error
UA = {'Accept': 'application/json', 'User-Agent': 'FairCatch/1.0 (+https://amit20b.github.io/fair-catch/)', 'Origin': 'https://amit20b.github.io'}
log = open('log.txt', 'w')
class NoRedir(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *a, **k): return None
def get(url, headers=None, follow=True):
    req = urllib.request.Request(url, headers={**UA, **(headers or {})})
    op = urllib.request.build_opener() if follow else urllib.request.build_opener(NoRedir)
    try:
        with op.open(req, timeout=30) as r: return r.status, r.read().decode('utf-8', 'replace'), dict(r.headers)
    except urllib.error.HTTPError as e: return e.code, e.read().decode('utf-8', 'replace')[:400], dict(e.headers)
    except Exception as e: return 0, str(e)[:300], {}  # noqa
S = 'https://fair-catch-yahoo.amitibaum.workers.dev'
def show(n, u, h=None, follow=True):
    c, b, hd = get(u, h, follow); extra = ''
    try:
        j = json.loads(b)
        if isinstance(j, dict) and j.get('teams'): extra = f"name={j.get('name')} teams={len(j['teams'])} players={sum(len(t.get('p') or []) for t in j['teams'])} week={j.get('week')} season={j.get('season')} reg={j.get('regWeeks')} pteams={j.get('pteams')} sched={len(j.get('sched') or [])} cat={j.get('cat')}"
    except Exception: pass  # noqa
    log.write(f'{n}: {c} len={len(b)} {extra or b[:220]} {("-> " + hd.get("Location", "")[:90]) if c in (301, 302, 303) else ""}\n')
show('fx no key', S + '/fx/raw?m=getLeagueInfo&id=v744203wmmvjqzv6')
show('fx wrong key', S + '/fx/raw?m=getLeagueInfo&id=v744203wmmvjqzv6', {'X-FX-Key': 'YourAPIKey'})
c, b, h = get('https://www.fantrax.com/fxea/general/getPlayerIds?sport=NFL'); log.write(f'fx direct no key: {c} {b[:200]}\n')
show('sleeper nfl', 'https://api.sleeper.app/v1/state/nfl'); show('sleeper nba', 'https://api.sleeper.app/v1/state/nba')
for i in (206154, 312861): show(f'ff nfl {i}', f'{S}/ff/league?id={i}')
for i in (21, 3180, 10592): show(f'ff nba {i}', f'{S}/ff/league?sport=NBA&id={i}')
c, b, h = get('https://api.myfantasyleague.com/2026/export?TYPE=leagueSearch&SEARCH=dynasty%20league%20football&JSON=1'); log.write(f'mfl search: {c} {b[:500]}\n')
try:
    L = json.loads(b)['leagues']['league']; L = L if isinstance(L, list) else [L]
    for x in L[:4]: show(f"mfl {x.get('id')}", f"{S}/mfl/league?id={x.get('id')}&season=2026")
except Exception as e: log.write(f'mfl search parse {e}\n')  # noqa
show('yahoo login', S + '/login', None, False)
for i in (336358, 1086064, 57145, 899513): show(f'espn {i}', f'{S}/espn/league?id={i}')
log.close(); print(open('log.txt').read())
