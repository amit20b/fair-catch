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
# real leagues as our server hands them to the app, to test the app's screens on real data
for n, u in (('ffnba_21', '/ff/league?sport=NBA&id=21'), ('ffnba_10592', '/ff/league?sport=NBA&id=10592'), ('ffnba_3180', '/ff/league?sport=NBA&id=3180'), ('ffnfl_312861', '/ff/league?id=312861'), ('mfl_29413', '/mfl/league?id=29413&season=2026')):
    c, b, h = get(S + u); log.write(f'{n} {c} {len(b)}\n')
    if c == 200: open(n + '.json', 'w').write(b)
log.close(); print(open('log.txt').read())
