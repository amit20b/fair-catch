"""The values step of the hourly refresh: this season's open NFL data in, trade values out (0 to 10,000, the best player = 10,000)."""
import csv, json, math, os, re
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

norm = lambda n: re.sub(r"[^a-z]", "", re.sub(r"\b(jr|sr|ii|iii|iv|v)\b\.?", "", n.lower().replace("\u2019", "'")))
ALIAS = {"marquisebrown": "hollywoodbrown", "gabrieldavis": "gabedavis", "joshpalmer": "joshuapalmer", "chigoziemokonkwo": "chigokonkwo", "kennethgainwell": "kennygainwell"}
AGE = {"QB": (28, .03), "RB": (25, .09), "WR": (26, .05), "TE": (27, .04)}         # usual age, and how much every year above it costs in dynasty

def anchor(vals, week, season, path=None):
    """Where thousands of fantasy managers drafted each player before the season (average draft position, Fantasy Football
    Calculator: free for personal and commercial use with credit) says something the statistics do not know yet: talent, role,
    trust. Each value moves part of the way to the price of his draft place, on our own scale and at his position. The part
    fades as games are played: 45% before the season, 16% by week 15; quarterbacks in dynasty 60% and 28%.
    Tested on 2020-2023: agreement with the next three seasons 0.640 -> 0.666 (superflex), 0.618 -> 0.637 (1QB)."""
    try: adp = json.load(open(path or os.path.join(HERE, "adp.json"), encoding="utf-8"))
    except (OSError, ValueError): return {}
    if adp.get("season") != season or len(adp.get("players", [])) < 100: return {}
    al = lambda n: ALIAS.get(norm(n), norm(n)); place, order = {}, {al(n): i for i, n in enumerate(adp["players"])}
    for ps in F.POS:
        ids = [i for i, o in vals.items() if o["f"]["pos"] == ps]; seen, mine = set(), []
        for i in sorted(ids, key=lambda i: -max(vals[i]["v"])):
            k = al(vals[i]["name"])
            if k in order and k not in seen: seen.add(k); mine.append((order[k], i))
        mine = [i for _, i in sorted(mine)]
        for n, i in enumerate(mine): place[i] = n + 1
        w = .45 / (1 + week / 8); cost = [sorted((vals[i]["v"][j] for i in ids), reverse=True) for j in range(4)]; new = {}
        for i in ids:
            o = vals[i]; a = o["f"]["age"]; a = a if a == a else AGE[ps][0]; n = place.get(i); v = []
            for j in range(4):
                if j < 2 and o["f"]["ir"]: v.append(o["v"][j]); continue        # hurt now: his draft place says nothing about the rest of this season
                x = cost[j][n - 1 if n else min(int(1.3 * len(mine)), len(ids) - 1)]
                if j > 1 and n: x *= math.exp(max(-.7, min(.7, AGE[ps][1] * (AGE[ps][0] - a))))
                if not n: x = min(x, o["v"][j])                                # nobody drafted him: that can lower a value, never lift one
                q = min(.6, w * (1.8 if ps == "QB" and j > 1 else 1)); v.append((1 - q) * o["v"][j] + q * x)
            new[i] = v
        for i, v in new.items(): vals[i]["v"] = v
    return place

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
    raw = P.value_all(db, model, season, w)
    for i, o in raw.items(): o["name"] = db.info[i]["name"]
    place = anchor(raw, w, season); val, top = scaled(raw)
    ps = [dict(id=i, n=db.info[i]["name"], p=db.info[i]["pos"], t=o["f"]["team"], v=val[i], a=o["f"]["age"], gp=o["f"]["gp"], ir=o["f"]["ir"], irw=o["f"]["irw"], miss=o["f"]["miss"], ry=db.info[i]["ry"], fc=o["fc"], dr=place.get(i)) for i, o in raw.items()]
    return dict(version=VERSION, left=max(F.last_week(season) - w, 0), week=w, players=ps, picks=picks(model, top, season, w), top=top)
