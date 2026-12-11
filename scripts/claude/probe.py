"""Data probe (run by .github/workflows/data-probe.yml, manual only).
Downloads a few public samples used to design features. Reads only public data; logs in nowhere."""
import json, urllib.request, urllib.error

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


# ESPN: a public league's transactions (trades) without signing in
B = 'https://lm-api-reads.fantasy.espn.com/apis/v3/games/ffl/seasons/2026/segments/0/leagues/42654852'
c, b = get(B + '?view=mTransactions2')
log.write(f'tx none {c} {b[:300]}\n'); open('tx_none.json', 'w').write(b[:40000])
for sp in range(1, 16):
    c, b = get(B + f'?view=mTransactions2&scoringPeriodId={sp}')
    try:
        tx = json.loads(b).get('transactions', [])
    except Exception:  # noqa
        tx = None
    log.write(f'tx sp{sp} {c} n={None if tx is None else len(tx)} types={sorted(set(t.get("type") for t in (tx or [])))}\n')
    if tx and sp in (1, 5, 10):
        open(f'tx_{sp}.json', 'w').write(b[:40000])
F = {"transactions": {"filterType": {"value": ["TRADE_ACCEPT", "TRADE_UPHOLD", "TRADE_PROPOSAL"]}}}
c, b = get(B + '?view=mTransactions2', {'x-fantasy-filter': json.dumps(F)})
log.write(f'tx filter {c} {b[:300]}\n'); open('tx_filter.json', 'w').write(b[:40000])
c, b = get(B + '?view=kona_league_communication')
log.write(f'comm view {c} {b[:200]}\n')
c, b = get(B + '?view=mPendingTransactions')
log.write(f'pending {c} {b[:200]}\n')
log.close()
print(open('log.txt').read())
