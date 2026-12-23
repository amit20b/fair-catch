"""Once a year, after the season: keep each player's last games so the hourly refresh does not need the old seasons.

  python scripts/engine/make_past.py <folder> <last finished season>
The folder holds nflverse files: players.csv, games.csv, and for each season w<year>.csv (weekly player stats),
snap<year>.csv (snap counts), for the last 15 seasons or so."""
import json, os, sys
from features import *
def main(d, last):
    db = DB(); db.add_players(os.path.join(d, "players.csv"))
    for y in range(2012, last + 1):
        p = os.path.join(d, "snap%d.csv" % y)
        if os.path.exists(p): db.add_snaps(p)
    for y in range(2006, last + 1):
        p = os.path.join(d, "w%d.csv" % y)
        if os.path.exists(p): db.add_week(p)
    db.done(); out = {}; pf = {v: k for k, v in db.pfr.items()}; pfr = {}
    for i, q in db.info.items():
        gl = db.games.get(i) or []
        if (gl and gl[-1][0] >= last - 2) or (not gl and q["ry"] >= last - 1):
            keep = gl[-72:]; r = lambda v: int(v) if v == int(v) else round(v, 2)
            out[i] = [q["name"], q["pos"], q["birth"], q["pick"], q["ry"], sum(1 for g in gl[:-72] if played(g)) if len(gl) > 72 else 0, [[g[0], g[1], g[2]] + [r(v) for v in g[3:]] for g in keep]]
            if i in pf: pfr[pf[i]] = i
    # players who came later are still found by their snap-count id
    json.dump(dict(season=last, pfr=pfr, players=out), open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "past.json"), "w", encoding="utf-8"), separators=(",", ":"), ensure_ascii=False)
    print(len(out), "players kept")
if __name__ == "__main__": main(sys.argv[1], int(sys.argv[2]))
