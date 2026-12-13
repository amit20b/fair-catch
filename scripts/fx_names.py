"""Fantrax player names for the Fantrax league connection: Fantrax's published API lists every player by its own ID
(getPlayerIds); this keeps the ones the app uses as {id: [name, position, team]} in a small file per sport.
Run by the refresh workflow: python scripts/fx_names.py <folder with nfl.json and nba.json from getPlayerIds> <out folder>"""
import json, os, sys

src, out = sys.argv[1], sys.argv[2]
os.makedirs(out, exist_ok=True)
KEEP = {'nfl': {'QB', 'RB', 'WR', 'TE', 'K', 'DST'}, 'nba': {'PG', 'SG', 'SF', 'PF', 'C', 'G', 'F'}}


def nice(n):  # "St. Brown, Amon-Ra" -> "Amon-Ra St. Brown"
    a = [x.strip() for x in str(n or '').split(',')]
    return (a[1] + ' ' + a[0]) if len(a) == 2 and a[1] else str(n or '').strip()


for sport, keep in KEEP.items():
    p = os.path.join(src, sport + '.json')
    try:
        d = json.load(open(p))
    except Exception as e:  # noqa
        print(sport, 'skipped:', e); continue
    o = {}
    for k, v in d.items():
        pos = v.get('position')
        if pos not in keep:
            continue
        if pos == 'DST':
            o[k] = [v.get('teamName') or '', 'DST', v.get('teamShortName') or '']
        else:
            tm = v.get('team') or ''
            o[k] = [nice(v.get('name')), pos, '' if tm == '(N/A)' else tm]
    if len(o) < (800 if sport == 'nfl' else 300):
        print(sport, 'too few players, not saved:', len(o)); continue
    json.dump(o, open(os.path.join(out, sport + '.json'), 'w'), separators=(',', ':'), ensure_ascii=False)
    print(sport, len(o), 'players')
