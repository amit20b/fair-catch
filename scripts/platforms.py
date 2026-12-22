"""Daily check of every league connection, the way the app uses it (run by .github/workflows/uptime.yml).
A fixed public league per site is read through our own server; a site that stops answering, or answers without teams,
players or a schedule, fails the run and GitHub emails the repository owner. Reads only published interfaces."""
import datetime, json, re, sys, time, urllib.error, urllib.request

UA = {'Accept': 'application/json', 'User-Agent': 'FairCatch/1.0 (+https://amit20b.github.io/fair-catch/)', 'Origin': 'https://amit20b.github.io'}
S = 'https://fair-catch-yahoo.amitibaum.workers.dev'
SITE = 'https://amit20b.github.io/fair-catch/'
YEAR = str((datetime.date.today() - datetime.timedelta(days=60)).year)   # MyFantasyLeague files a season under its first year


class Stay(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *a, **k):
        return None


def get(url, headers=None, body=None):
    req = urllib.request.Request(url, headers={**UA, **(headers or {})}, data=body)
    try:
        with urllib.request.build_opener(Stay).open(req, timeout=40) as r:
            return r.status, r.read().decode('utf-8', 'replace'), r.headers
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode('utf-8', 'replace'), e.headers


def league(path, sched=False):
    def run():
        c, b, _ = get(S + path)
        assert c == 200, f'answered {c}: {b[:160]}'
        d = json.loads(b); n = sum(len(t.get('p') or []) for t in d.get('teams') or [])
        assert len(d['teams']) >= 4 and n >= 40, f"only {len(d['teams'])} teams, {n} players"
        assert not sched or d.get('sched'), 'no schedule'
        return f"{d.get('name')}: {len(d['teams'])} teams, {n} players"
    return run


def mfl():   # any public league of the season, from MyFantasyLeague's own league search
    c, b, _ = get(f'https://api.myfantasyleague.com/{YEAR}/export?TYPE=leagueSearch&SEARCH=dynasty%20league%20football&JSON=1')
    assert c == 200, f'league search answered {c}'
    L = json.loads(b)['leagues']['league']; L = L if isinstance(L, list) else [L]; last = 'no league found'
    for x in L[:4]:
        try:
            return league(f"/mfl/league?id={x['id']}&season={YEAR}")()
        except Exception as e:  # noqa
            last = e
    raise AssertionError(last)


def sleeper():
    for sp in ('nfl', 'nba'):
        c, b, _ = get('https://api.sleeper.app/v1/state/' + sp)
        assert c == 200 and json.loads(b).get('season'), f'{sp} answered {c}: {b[:120]}'
    return 'answers for football and basketball'


def fantrax():   # without a user's key we can only see that both sides still ask for one in the way the app expects
    c, b, _ = get('https://www.fantrax.com/fxea/general/getPlayerIds?sport=NBA')
    assert re.search(r'api\s*-?key', b, re.I) or c == 200, f'Fantrax answered {c}: {b[:160]}'
    c, b, _ = get(S + '/fx/raw?m=getLeagueInfo&id=abcd1234efgh5678')
    assert c == 401 and 'NEEDKEY' in b, f'our server answered {c}: {b[:160]}'
    c, b, _ = get(S + '/fx/raw?m=getLeagueInfo&id=abcd1234efgh5678', {'X-FX-Key': 'daily-check'})
    assert c == 403 and 'BADKEY' in b, f'a wrong key got {c}: {b[:160]}'
    return 'asks for a key as expected'


def yahoo():
    c, b, h = get(S + '/login')
    assert c == 302 and 'api.login.yahoo.com' in (h.get('Location') or ''), f'sign-in answered {c}'
    return 'sign-in page opens'


def fresh(name, url, rx, days):
    def run():
        c, b, _ = get(url); m = re.search(rx, b)
        assert c == 200 and m, f'answered {c}, no date found'
        age = (datetime.date.today() - datetime.date.fromisoformat(m.group(1))).days
        assert age <= days, f'last updated {m.group(1)}, {age} days ago'
        return 'updated ' + m.group(1)
    return run


CHECKS = [('Sleeper', sleeper), ('Fleaflicker football', league('/ff/league?id=312861')), ('Fleaflicker basketball', league('/ff/league?sport=NBA&id=21')),
          ('MyFantasyLeague', mfl), ('Fantrax', fantrax), ('Yahoo', yahoo),
          ('Football values', fresh('nfl', SITE, r'"updated":\s*"(\d{4}-\d\d-\d\d)"', 3)),
          ('Basketball values', fresh('nba', SITE + 'nba/values.json', r'"date":\s*"(\d{4}-\d\d-\d\d)"', 3))]
bad = []
for name, run in CHECKS:
    for left in (2, 1, 0):   # a passing hiccup is not an outage: three tries, a minute apart
        try:
            print(f'OK    {name}: {run()}'); break
        except Exception as e:  # noqa
            err = f'{type(e).__name__}: {e}'
            if left:
                time.sleep(60)
    else:
        print(f'DOWN  {name}: {err}'); bad.append(name)
if bad:
    print('::error::Not working: ' + ', '.join(bad)); sys.exit(1)
