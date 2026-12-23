"""The values step of the hourly refresh: this season's open NFL data in, trade values out (0 to 10,000, the best player = 10,000)."""
import csv, os
import features as F, predict as P
HERE = os.path.dirname(os.path.abspath(__file__))
VERSION = 1                                                # raise it when the model changes a lot: that run may move every value

def finished_week(games_csv, stats_csv, season):
    """the last week in which every game is over and the player stats are in"""
    left, have = {}, {}
    for r in csv.DictReader(open(games_csv, encoding="utf-8")):
        if r["season"] == str(season) and r["game_type"] == "REG":
            w = int(r["week"]); left[w] = left.get(w, 0) + (r["home_score"] in ("", "NA"))
    for r in csv.DictReader(open(stats_csv, encoding="utf-8")):
        if r["season_type"] == "REG": have.setdefault(int(r["week"]), set()).add(r["team"])
    w = 0
    # a postponed game never holds the whole league back: the next week may start with one game still missing
    while left.get(w + 1, 99) <= 1 and len(have.get(w + 1, ())) >= 24: w += 1
    return w

def load(wd, season):
    p = lambda n: os.path.join(wd, n)
    db = F.load_past(os.path.join(HERE, "past.json"))
    db.add_schedule(p("games.csv"), season - 1, season); db.add_rosters(p("rw%d.csv" % season))
    if os.path.exists(p("snap%d.csv" % season)): db.add_snaps(p("snap%d.csv" % season))
    db.add_week(p("w%d.csv" % season))
    if os.path.exists(p("inj%d.csv" % season)): db.add_injuries(p("inj%d.csv" % season))
    db.done(); return db

def scaled(vals):
    """each of the four formats on its own 0-10,000 scale"""
    top = [max(o["v"][j] for o in vals.values()) for j in range(4)]
    return {i: [max(0, round(o["v"][j] / top[j] * 10000)) for j in range(4)] for i, o in vals.items()}, top

def picks(model, top, season, week):
    """rookie picks: what the engine gave the players of 14 rookie classes before their first game, 20% less for every year of waiting"""
    first = season + 1 if week >= 1 else season; out = {}
    for y in range(first, first + 3):
        for k, v in model["picks"].items():
            rd, tier = int(k[0]), k[1:]
            if tier and y > first: continue                # early, mid or late is only known for the next draft
            nm = "%d %s%s" % (y, tier + " " if tier else "", {1: "1st", 2: "2nd", 3: "3rd"}.get(rd, "%dth" % rd))
            out[nm] = [round(.8 ** (y - season) * v[j] / top[2 + j] * 10000) for j in (0, 1)]
    return out

def values(wd, season, week=None, db=None):
    db = db or load(wd, season); model = P.load()
    w = finished_week(os.path.join(wd, "games.csv"), os.path.join(wd, "w%d.csv" % season), season) if week is None else week
    raw = P.value_all(db, model, season, w); val, top = scaled(raw)
    ps = [dict(id=i, n=db.info[i]["name"], p=db.info[i]["pos"], t=o["f"]["team"], v=val[i], a=o["f"]["age"], gp=o["f"]["gp"], ir=o["f"]["ir"], irw=o["f"]["irw"], miss=o["f"]["miss"], ry=db.info[i]["ry"], fc=o["fc"]) for i, o in raw.items()]
    return dict(version=VERSION, left=max(F.last_week(season) - w, 0), week=w, players=ps, picks=picks(model, top, season, w), top=top)
