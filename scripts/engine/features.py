"""Fair Catch value engine: what we know about a player before a given week, from open NFL data (nflverse, CC BY 4.0).
Plain Python on purpose: the same code builds the training table and runs in the hourly refresh, so both always agree."""
import csv, math, datetime
POS = ("QB", "RB", "WR", "TE")
TF = {"LAR": "LA", "STL": "LA", "SD": "LAC", "SDG": "LAC", "OAK": "LV", "LVR": "LV", "JAC": "JAX", "GBP": "GB", "KCC": "KC", "NEP": "NE", "NOS": "NO", "SFO": "SF", "TBB": "TB", "WSH": "WAS", "CLV": "CLE", "BLT": "BAL", "HST": "HOU", "ARZ": "ARI"}
tm = lambda t: TF.get(t, t)
POSFIX = {"00-0040718": "WR"}      # Travis Hunter: listed as a cornerback, but fantasy teams start him at receiver
def N(v):
    try: return float(v)
    except (TypeError, ValueError): return 0.0
# points a usual game with this usage is worth (PPR), fitted on 2013-2024: targets, air yards, carries, pass attempts
def last_week(season): return 17 if season >= 2021 else 16          # fantasy seasons end a week before the NFL's

class DB:
    def __init__(s):
        s.info = {}      # id -> dict(name,pos,birth,pick,ry)
        s.games = {}     # id -> [(season, week, team, pts, tgt, ay, car, patt, snap, rec, xp)]
        s.tw = {}        # (season, team) -> [weeks played]
        s.tpts = {}      # (season, week, team) -> points scored
        s.ros = {}       # (season, week) -> {id: (team, status)}
        s.inj = {}       # (season, week) -> {id: status letter}
        s.snap = {}      # (season, week, pfr) -> offence snap share
        s.pfr = {}       # pfr id -> gsis id
        s.sleeper = {}   # sleeper id -> gsis id
        s.cg0 = {}       # id -> games he played before the ones kept in s.games
    def add_players(s, path):
        for r in csv.DictReader(open(path, encoding="utf-8")):
            p = POSFIX.get(r["gsis_id"], r["position"]); p = "RB" if p in ("FB", "HB") else p
            if r["pfr_id"]: s.pfr[r["pfr_id"]] = r["gsis_id"]
            if p in POS and r["gsis_id"]:
                s.info[r["gsis_id"]] = dict(name=r["display_name"], pos=p, birth=r["birth_date"], pick=int(N(r["draft_pick"])) or 0, ry=int(N(r["rookie_season"])) or 0)
    def add_schedule(s, path, lo, hi):
        for r in csv.DictReader(open(path, encoding="utf-8")):
            y = int(r["season"])
            if y < lo or y > hi or r["game_type"] != "REG" or r["home_score"] in ("", "NA"): continue
            w = int(r["week"])
            for t, p in ((r["home_team"], r["home_score"]), (r["away_team"], r["away_score"])):
                s.tw.setdefault((y, tm(t)), []).append(w); s.tpts[(y, w, tm(t))] = N(p)
        for k in s.tw: s.tw[k].sort()
    def add_snaps(s, path):
        for r in csv.DictReader(open(path, encoding="utf-8")):
            if r["game_type"] == "REG" and N(r["offense_snaps"]) > 0:
                g = s.pfr.get(r["pfr_player_id"])
                if g: s.snap[(int(r["season"]), int(r["week"]), g)] = N(r["offense_pct"])
    def add_week(s, path):
        for r in csv.DictReader(open(path, encoding="utf-8")):
            if r["season_type"] != "REG": continue
            i = r["player_id"]; q = s.info.get(i)
            if not q: 
                p = "RB" if r["position"] in ("FB", "HB") else r["position"]
                if p not in POS: continue
                q = s.info[i] = dict(name=r["player_display_name"], pos=p, birth="", pick=0, ry=int(r["season"]))
            y, w = int(r["season"]), int(r["week"])
            s.games.setdefault(i, []).append((y, w, tm(r["team"]), N(r["fantasy_points_ppr"]), N(r["targets"]), max(0.0, N(r["receiving_air_yards"])), N(r["carries"]), N(r["attempts"]), s.snap.get((y, w, i), -1.0), N(r["receptions"]), N(r["passing_epa"]) + N(r["rushing_epa"]) + N(r["receiving_epa"]), N(r["passing_yards"])))
    def add_rosters(s, path):
        for r in csv.DictReader(open(path, encoding="utf-8")):
            if r["game_type"] != "REG" or not r["gsis_id"]: continue
            p = "RB" if r["position"] in ("FB", "HB") else r["position"]
            if r["gsis_id"] not in s.info and p in POS:
                s.info[r["gsis_id"]] = dict(name=r["full_name"], pos=p, birth=r["birth_date"], pick=int(N(r["draft_number"])) or 0, ry=int(N(r["rookie_year"])) or int(r["season"]))
                if r.get("pfr_id"): s.pfr[r["pfr_id"]] = r["gsis_id"]
            if r["gsis_id"] in s.info: s.ros.setdefault((int(r["season"]), int(r["week"])), {})[r["gsis_id"]] = (tm(r["team"]), r["status"], r.get("status_description_abbr", ""))
            if r.get("sleeper_id"): s.sleeper[r["sleeper_id"].split(".")[0]] = r["gsis_id"]
    def add_injuries(s, path):
        for r in csv.DictReader(open(path, encoding="utf-8")):
            if r["report_status"] and r["report_status"] != "NA" and (r.get("season_type") or r.get("game_type")) == "REG":
                s.inj.setdefault((int(r["season"]), int(r["week"])), {})[r["gsis_id"]] = r["report_status"][0]
    def done(s):
        for g in s.games.values(): g.sort(key=lambda x: (x[0], x[1]))

XP = {  # expected points from usage: (per target, per air yard, per carry, per pass attempt, constant)
    "QB": (0, 0, .62, .43, 0), "RB": (1.45, .02, .62, 0, 0), "WR": (1.35, .045, .7, 0, 0), "TE": (1.45, .045, .6, 0, 0)}
def xp(pos, g):
    c = XP[pos]; return c[0] * g[4] + c[1] * g[5] + c[2] * g[6] + c[3] * g[7] + c[4]
PRIOR = {"QB": ((16.94, -1.54), (17.33, -1.21)), "RB": ((22.14, -3.09), (21.17, -2.89)), "WR": ((17.2, -2.25), (17.39, -2.18)), "TE": ((15.9, -2.33), (15.73, -2.29))}   # usual points and usual expected points a game of a young player, by position and draft pick
def prior(pos, pk, j): a, b = PRIOR[pos][j]; return max(1.0, a + b * pk)
def played(g): return g[8] > 0 or g[3] != 0 or g[4] + g[6] + g[7] > 0

def age_at(birth, y, w):
    try: b = datetime.date.fromisoformat(birth[:10])
    except ValueError: return None
    return ((datetime.date(y, 9, 7) + datetime.timedelta(days=7 * w)) - b).days / 365.25

FEATS = ["ppg", "xpg", "gp", "l3", "x3", "sn", "sn3", "p1", "p1x", "p1g", "p2", "p2g", "e8", "x8", "e20", "best", "cg", "age", "exp", "pk", "tp", "miss", "ir", "irw", "q", "shr", "rk", "vac", "wk", "acted", "slope", "u1", "u3", "s1", "rk3", "sh3", "qbq", "td", "eff", "ca", "ep", "ep30", "py", "age0"]

def snapshot(db, y, w):
    """features of every relevant player after week w of season y (w = 0: before the season). Returns {id: dict}"""
    now = dict(db.ros.get((y, w + 1)) or db.ros.get((y, w)) or {}); on = {x[0] for x in now.values()}
    for i, x in (db.ros.get((y, w)) or {}).items():            # a team on its bye has no roster rows that week: last week's still count
        if x[0] not in on and i not in now: now[i] = x
    inj = db.inj.get((y, w + 1)) or {}
    out = {}
    for i, q in db.info.items():
        gl = db.games.get(i) or []
        # only what was known then
        k = len(gl)
        while k and (gl[k - 1][0], gl[k - 1][1]) > (y, w): k -= 1
        st = now.get(i)
        if not k and not (st and q["ry"] == y): continue
        if k and gl[k - 1][0] < y - 1 and not st: continue
        pos = q["pos"]; h = [g for g in gl[max(0, k - 70):k] if played(g)]
        cur = [g for g in h if g[0] == y]; p1 = [g for g in h if g[0] == y - 1 and g[1] <= last_week(y - 1) + 1]; p2 = [g for g in h if g[0] == y - 2]
        if not st and not cur and w >= 3 and not (p1 and w < 3): continue        # out of the league by now
        team = st[0] if st else (h[-1][2] if h else "")
        f = dict(id=i, pos=pos, team=team)
        f["pk"] = math.log(q["pick"]) if q["pick"] else math.log(290)
        pr0, pr1 = prior(pos, f["pk"], 0), prior(pos, f["pk"], 1)
        # every average is pulled towards what is usual for such a player, so one big game in a tiny sample says little
        def ew(hl, fn, k0, base):
            a, b = k0 * base, k0
            for n, g in enumerate(reversed(h)):
                c = .5 ** (n / hl) * (.8 ** (y - g[0])); a += c * fn(g); b += c
            return a / b
        PT, XF = (lambda g: g[3]), (lambda g: xp(pos, g))
        f["e20"], x20 = ew(20, PT, 5, pr0), ew(20, XF, 4, pr1); f["e8"], f["x8"] = ew(8, PT, 3, f["e20"]), ew(8, XF, 2, x20)
        mean = lambda a, j=3, k0=3, base=None: (sum(g[j] for g in a) + k0 * (f["e20"] if base is None else base)) / (len(a) + k0)
        mx = lambda a, k0=2, base=None: (sum(xp(pos, g) for g in a) + k0 * (x20 if base is None else base)) / (len(a) + k0)
        f["ppg"], f["xpg"], f["gp"] = mean(cur), mx(cur), len(cur)
        f["l3"], f["x3"] = mean(cur[-3:], k0=1.5), mx(cur[-3:], k0=1)
        sn = [g[8] for g in cur if g[8] >= 0]; f["sn"] = sum(sn) / len(sn) if sn else float("nan"); f["sn3"] = sum(sn[-3:]) / len(sn[-3:]) if sn else float("nan")
        f["p1"], f["p1x"], f["p1g"], f["p2"], f["p2g"] = mean(p1, base=pr0) if p1 else float("nan"), mx(p1, base=pr1) if p1 else float("nan"), len(p1), mean(p2, base=pr0) if p2 else float("nan"), len(p2)
        by = {}
        for g in h: by.setdefault(g[0], []).append(g[3])
        f["best"] = max((sum(v) / len(v) for v in by.values() if len(v) >= 6), default=float("nan"))
        f["cg"] = getattr(db, "cg0", {}).get(i, 0) + sum(1 for g in gl[:k] if played(g))
        f["age"] = age_at(q["birth"], y, w); f["age"] = f["age"] if f["age"] else float("nan")
        f["exp"] = y - q["ry"] if q["ry"] else float("nan")
        f["age0"] = f["age"] - f["exp"]                    # how old he was as a rookie
        tws = [x for x in db.tw.get((y, team), []) if x <= w]
        tp = [db.tpts[(y, x, team)] for x in tws[-8:]]; pr = [db.tpts[(y - 1, x, team)] for x in db.tw.get((y - 1, team), [])]
        base = sum(pr) / len(pr) if pr else 22.0
        f["tp"] = (sum(tp) + 3 * base) / (len(tp) + 3)
        lastp = cur[-1][1] if cur else 0
        f["miss"] = sum(1 for x in tws if x > lastp)
        f["ir"] = 1 if st and st[1] in ("RES", "PUP", "NFI", "SUS") else 0
        n = 0; w1 = w + 1 if i in (db.ros.get((y, w + 1)) or {}) else w
        while f["ir"] and n < 18 and (db.ros.get((y, w1 - n)) or {}).get(i, ("", ""))[1] in ("RES", "PUP", "NFI", "SUS"): n += 1
        f["irw"] = n
        f["q"] = {"Q": 1, "D": 2, "O": 3}.get(inj.get(i), 0)
        f["acted"] = 0 if not st else 2 if st[1] in ("ACT", "INA") else 1 if st[1] == "DEV" else 0
        f["wk"] = w
        lt = {g[1]: g for g in cur if g[2] == team}; w3 = tws[-3:]
        f["u1"] = (xp(pos, lt[w3[-1]]) if w3[-1] in lt else 0.0) if w3 else float("nan")
        f["s1"] = (max(lt[w3[-1]][8], 0.0) if w3[-1] in lt else 0.0) if w3 else float("nan")
        f["u3"] = sum(xp(pos, lt[x]) for x in w3 if x in lt) / len(w3) if w3 else float("nan")
        f["td"] = ew(12, lambda g: g[4], 3, 2.0 if pos != "QB" else 0.0); f["eff"] = f["e20"] - f["x8"]
        f["ca"], f["ep"], f["ep30"], f["py"] = ew(12, lambda g: g[6], 3, {"QB": 3, "RB": 6}.get(pos, 0.0)), ew(10, lambda g: g[10], 5, -1.0 if pos == "QB" else 0.0), ew(30, lambda g: g[10], 8, -1.0 if pos == "QB" else 0.0), ew(12, lambda g: g[11], 3, 150.0 if pos == "QB" else 0.0)
        f["slope"] = (f["x3"] - f["xpg"]) if cur else 0.0
        out[i] = f
    # the player's place in his own team's position room, and work left by teammates who are out
    room = {}
    for f in out.values():
        if f["team"]: room.setdefault((f["team"], f["pos"]), []).append(f)
    for rs in room.values():
        o = lambda f: (f["x8"] if f["x8"] == f["x8"] else 0) * (1 if f["gp"] or f["wk"] < 3 else .6)
        act = [f for f in rs if not f["ir"] and f["q"] < 3 and f["acted"] == 2]
        tot = sum(o(f) for f in act) or 1.0
        gone = sum(o(f) for f in rs if (f["ir"] or f["q"] == 3) and f["miss"] <= 1)
        for f in rs:
            f["shr"] = o(f) / (tot if f in act else tot + o(f)); f["rk"] = 1 + sum(1 for x in act if o(x) > o(f)); f["vac"] = gone if f in act else 0.0
        u = lambda f: f["u3"] if f["u3"] == f["u3"] else o(f)
        t3 = sum(u(f) for f in rs) or 1.0
        for f in rs: f["rk3"] = 1 + sum(1 for x in rs if u(x) > u(f)); f["sh3"] = u(f) / t3
    # the passer the team has right now: the available quarterback who has been playing
    qb = {}
    for (t, p), rs in room.items():
        if p != "QB": continue
        ok = [f for f in rs if not f["ir"] and f["q"] < 3 and f["acted"] == 2] or rs
        b = max(ok, key=lambda f: ((f["u3"] if f["u3"] == f["u3"] else 0) * 2 + (f["x8"] if f["x8"] == f["x8"] else 0), -f["pk"])); qb[t] = b["e20"] if b["e20"] == b["e20"] else 13.0
    for f in out.values(): f["qbq"] = qb.get(f["team"], 14.0); f.setdefault("rk3", 5); f.setdefault("sh3", 0.0)
    for f in out.values(): f.setdefault("shr", 0.0); f.setdefault("rk", 5); f.setdefault("vac", 0.0)
    return out

def load_past(path):
    """earlier seasons, made once a year by make_past.py"""
    import json
    o = json.load(open(path, encoding="utf-8")); db = DB(); db.pfr = o["pfr"]
    for i, (name, pos, birth, pick, ry, cg0, games) in o["players"].items():
        db.info[i] = dict(name=name, pos=pos, birth=birth, pick=pick, ry=ry); db.cg0[i] = cg0
        if games: db.games[i] = [tuple(g) for g in games]
    db.last_past = o["season"]
    return db
