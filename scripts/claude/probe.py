"""Data probe (run by .github/workflows/data-probe.yml, manual only). Reads only public data; logs in nowhere.
Current probe: checks that the latest site changes are live (pages and service worker)."""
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


S = 'https://amit20b.github.io/fair-catch/'
checks = {'index.html': ['pf-away', 'fc_acc', 'acc-ic', 'pg-s'], 'nba.html': ['playoffOdds', 'ttHtml', 'accBtn', 'pf-away', 'M19.4 15'],
          'sw.js': ['asked.build'], 'version.json': ['build']}
for f, keys in checks.items():
    c, b = get(S + f + '?probe=1')
    log.write(f'{f} {c} size={len(b)} ' + ' '.join(f'{k}={k in b}' for k in keys) + '\n')
log.close()
print(open('log.txt').read())
