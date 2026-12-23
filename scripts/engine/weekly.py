"""Points each player should score this week, for Start/Sit and the title odds. Plain Python, open data only.

The same features as the value engine (features.py) plus this week's game: the points the betting lines expect from his team
and from the opponent, home or away, a roof, and what the defense he faces allows to his position. Half small trees, half a
line. Trained on 2011-2026 (scripts/engine/weekly.json, made once a year). Tested on 2019-2026, each season with a model that
had not seen it: rank agreement with the real points 0.46, against 0.39 for the rule the site used before."""
import csv, json, math, os
import features as F
from predict import boost, line
HERE = os.path.dirname(os.path.abspath(__file__))
GAME = ("imp", "oimp", "home", "dome", "dvp", "sp", "ri")
NONE = float("nan")

def sched(path, seasons):
    """(season, week, team) -> (opponent, at home, points expected from him, from the opponent, roof, own score, opponent's score)"""
    out = {}; f = lambda v: NONE if v in ("", "NA") else float(v)
    for r in csv.DictReader(open(path, encoding="utf-8")):
        if int(r["season"]) not in seasons or r["game_type"] != "REG": continue
        y, w, h, a = int(r["season"]), int(r["week"]), F.tm(r["home_team"]), F.tm(r["away_team"]); s, t = f(r["spread_line"]), f(r["total_line"]); roof = 1.0 if r["roof"] in ("dome", "closed") else 0.0
        out[(y, w, h)] = (a, 1.0, (t + s) / 2, (t - s) / 2, roof, f(r["home_score"]), f(r["away_score"])); out[(y, w, a)] = (h, 0.0, (t - s) / 2, (t + s) / 2, roof, f(r["away_score"]), f(r["home_score"]))
    return out

def allowed(db, sc, y, w):
    """fantasy points each defense gave up to each position before week w, against a usual team last season (1 = usual)"""
    per, tot, n = {}, {}, {}
    for i, g in db.games.items():
        p = db.info[i]["pos"]
        for x in g:
            if not F.played(x): continue
            if x[0] == y - 1: tot[p] = tot.get(p, 0) + x[3]; n.setdefault(p, set()).add((x[1], x[2]))
            elif x[0] == y and x[1] < w and (y, x[1], x[2]) in sc: d = per.setdefault((sc[(y, x[1], x[2])][0], p), {}); d[x[1]] = d.get(x[1], 0) + x[3]
    base = {p: tot[p] / len(n[p]) for p in tot}
    return lambda team, p: (sum(per.get((team, p), {}).values()) + 4 * base[p]) / (len(per.get((team, p), {})) + 4) / base[p]

def extra(f):
    g = min(f["gp"], 8) / 8; z = lambda v: 0.0 if v != v else v
    return [z(f["ppg"]) * g, z(f["l3"]) * g, z(f["x3"]) * g, f["x8"] * f["ri"], f["x8"] * (f["dvp"] - 1), f["e20"] * f["ri"], f["x8"] * f["vac"]]

def rows(db, sc, y, w):
    """everything known about each player before week w of season y; teams on a bye are left out"""
    al = allowed(db, sc, y, w); v = [g[2] for k, g in sc.items() if k[:2] == (y, w) and g[2] == g[2]]
    if len(v) < 8: return {}                              # no betting lines yet
    avg = sum(v) / len(v); out = {}
    for i, f in F.snapshot(db, y, w - 1).items():
        g = sc.get((y, w, f["team"]))
        if not g or g[2] != g[2]: continue
        f.update(imp=g[2], oimp=g[3], home=g[1], dome=g[4], dvp=al(g[0], f["pos"]), sp=g[2] - g[3], ri=g[2] / avg - 1); out[i] = f
    return out

def project(db, games_csv, y, w, model=None, practice=None):
    """{player id: (PPR points if he plays, catches, chance that he plays)}. practice: id -> F(ully), L(imited) or D(id not),
    for players listed as questionable: since 2019 they played 86%, 71% and 46% of the time"""
    practice = practice or {}; model = model or json.load(open(os.path.join(HERE, "weekly.json"), encoding="utf-8")); out = {}
    for i, f in rows(db, sched(games_csv, (y,)), y, w).items():
        m = model["pos"][f["pos"]]; x = [float(f[k]) for k in model["features"]]; X = x + extra(f)
        pr = practice.get(i) if f["q"] == 1 else None
        if f["ir"] or f["q"] == 3 or f["acted"] != 2: ch = 0.0
        elif f["q"] == 2: ch = .02                         # doubtful: 1 of the last 100 played
        else:
            f["prac"] = {"F": 1, "L": 2, "D": 3}.get(pr, 2) if f["q"] == 1 else 0
            ch = 1 / (1 + math.exp(-boost(model["play"][f["pos"]], [float(f[k]) for k in model["playFeatures"]])))
            if f["q"] == 1: ch = .5 * ch + .5 * model["questionable"].get(pr, .72)
        out[i] = (max(0.0, .5 * boost(m["g"], x) + .5 * line(m["r"], X)), max(0.0, line(m["c"], X)), ch)
    return out

def kick_def(model, kind, sc, y, w, hist):
    """kickers (kind K) and defenses (DST). hist: id -> (team, [(season, week, points)]). {id: points}"""
    m = model[kind]; av = m["avg"]; al = {}; out = {}
    for t, g in hist.values():
        for yy, k, v in g:
            o = sc.get((yy, k, t))
            if o and (yy, k) < (y, w): al.setdefault((o[0], yy), []).append((k, v))
    last = lambda t, yy: [v for _, v in sorted(al.get((t, yy), []))[-8:]]
    for i, (t, g) in hist.items():
        s = sc.get((y, w, t))
        if not s or s[2] != s[2]: continue
        c = [v for yy, k, v in g if yy == y and k < w]; p = [v for yy, k, v in g if yy == y - 1]; o, op = last(s[0], y), last(s[0], y - 1)
        x = dict(b2=(sum(c) + .5 * sum(p) + 12 * av) / (len(c) + .5 * len(p) + 12), oa=(sum(o) + .5 * sum(op) + 6 * av) / (len(o) + .5 * len(op) + 6), imp=s[2], oimp=s[3], home=s[1], dome=s[4])
        out[i] = max(0.0, m["c"] + sum(m["w"][k] * x[k] for k in x))
    return out
