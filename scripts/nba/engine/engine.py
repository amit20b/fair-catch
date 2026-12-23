"""Fair Catch basketball engine: from open box scores to what a player will do next. Plain Python, no packages.

Data: SportsDataverse (hoopR-nba-data, CC BY 4.0). For every player it predicts 13 statistics a game and how many games he
plays for the rest of this season, and his fantasy points a game and games in each of the next five seasons.
Every forecast averages a linear model and small decision trees, learned from 20 NBA seasons (2006-07 to 2025-26)."""
import datetime, json, math, os
HERE = os.path.dirname(os.path.abspath(__file__))
ST = ["pts", "reb", "ast", "stl", "blk", "to", "tpm", "fgm", "fga", "ftm", "fta", "dd", "td"]; COLS = ST + ["min", "fp"]
NAN = float("nan"); ok = lambda v: v is not None and v == v
fp = lambda s: s[0] + 1.2 * s[1] + 1.5 * s[2] + 3 * s[3] + 3 * s[4] - s[5]

def features(players, games, teams):
    """players: {id: dict(team, age, exp, pick, height, past=[[games of 82, [15 averages], games] or None] * 3, was=last season's team,
              best=his best season (points a game), cgp=games before this season, dur=share of games in his last four seasons,
              end=[minutes, points] in his last 20 games of last season or None, pos=1 (guard) to 5 (centre))}
    games: {id: [[day, team, started, [15 numbers]]]} this season, oldest first; teams: {team: [days it has played]}"""
    out = {}
    for i, p in players.items():
        g = games.get(i, []); n = len(g); tm = p["team"]; days = teams.get(tm, []); q = dict(id=i, team=tm, gp=n, tg=len(days))
        prev = p["past"]
        if not n and not any(prev) and p["exp"] > 0: continue
        q["age"] = p["age"] if ok(p["age"]) else NAN; q["exp"] = p["exp"]; q["pk"] = math.log(p["pick"]) if p["pick"] else math.log(75); q["ht"] = p["height"] or 79.
        for j in range(3): q["g%d" % (j + 1)] = prev[j][0] if prev[j] else 0
        w = [(1, .5, .25)[j] * min(prev[j][2], 70) if prev[j] else 0 for j in range(3)]; sw = sum(w)
        past = [sum(w[j] * prev[j][1][k] for j in range(3) if prev[j]) / sw for k in range(15)] if sw else None
        cur = [sum(x[3][k] for x in g) / n for k in range(15)] if n else None; base = past or cur; l10 = g[-10:]
        for k, s in enumerate(COLS):
            q["c_" + s] = cur[k] if cur else NAN; q["p_" + s] = past[k] if past else NAN
            q["l_" + s] = (sum(x[3][k] for x in l10) + 3 * cur[k]) / (len(l10) + 3) if n else NAN
            q["e_" + s] = ((cur[k] * n if n else 0) + 12 * base[k]) / (n + 12) if base else NAN
        q["pw"] = sw; q["fpm"] = q["e_fp"] / max(q["e_min"], 1) if base else NAN
        # form, role and career
        q["posn"] = p["pos"]; q["best"] = p["best"] if p["best"] else NAN; q["cgp"] = p["cgp"] + n; q["dur"] = p["dur"] if ok(p["dur"]) else NAN; q["ly_min"], q["ly_fp"] = p["end"] or (NAN, NAN)
        q["y1"], q["y2"], q["y3"] = (prev[j][1][14] if prev[j] else NAN for j in range(3)); q["m1p"] = prev[0][1][13] if prev[0] else NAN
        if n:
            hw = [.5 ** ((n - 1 - k) / 7) for k in range(n)]; sh = sum(hw); mi = [x[3][13] for x in g]; q["ew_min"] = sum(a * b for a, b in zip(hw, mi)) / sh; q["ew_fp"] = sum(a * x[3][14] for a, x in zip(hw, g)) / sh
            m15 = mi[-15:]; mu = sum(m15) / len(m15); q["sd_min"] = math.sqrt(sum((v - mu) ** 2 for v in m15) / len(m15)); q["st5"] = sum(1 for x in g[-5:] if x[2]) / len(g[-5:]); q["sts"] = sum(1 for x in g if x[2]) / n
            q["tn"] = sum(1 for x in g if x[1] != tm) / n; tot = lambda k: sum(x[3][k] for x in g); q["use"] = (tot(8) + .44 * tot(10) + tot(5)) / max(tot(13), 1); q["fpm10"] = sum(x[3][14] for x in l10) / max(sum(x[3][13] for x in l10), 1)
            q["gap"] = float((datetime.date.fromisoformat(max(days[-1], g[-1][0])) - datetime.date.fromisoformat(g[-1][0])).days) if days else 0.
        else: q.update(ew_min=NAN, ew_fp=NAN, sd_min=NAN, st5=NAN, sts=NAN, tn=0., use=NAN, fpm10=NAN, gap=NAN)
        q["st"] = sum(1 for x in l10 if x[2]) / len(l10) if n else NAN; q["l5m"] = sum(x[3][13] for x in g[-5:]) / len(g[-5:]) if n else NAN
        q["miss"] = sum(1 for d in days if not n or d > g[-1][0]) if days else 0; q["sh"] = n / max(len(days), 1) if days else NAN
        q["new"] = 1 if prev[0] and p["was"] and p["was"] != tm else 0; q["left"] = max(82 - len(days), 0); out[i] = q
    T = {}
    for q in out.values(): T.setdefault(q["team"], []).append(q)
    e = lambda q: q["e_min"] if ok(q["e_min"]) else 0
    for L in T.values():
        gone = [q for q in L if 3 <= q["miss"] < 40 and e(q) >= 15]; act = [q for q in L if q not in gone]
        for q in L:
            q["rk"] = 1 + sum(1 for o in act if e(o) > e(q)); q["vac"] = sum(e(o) for o in gone if o is not q)
            near = lambda o: abs(o["posn"] - q["posn"]) <= 1
            q["vacp"] = sum(e(o) for o in gone if o is not q and near(o)); q["rkp"] = 1 + sum(1 for o in act if e(o) > e(q) and near(o))
            q["younger"] = sum(1 for o in act if o is not q and near(o) and ok(o["age"]) and o["age"] < 24 and e(o) > 18)
            q["tmfp"] = sum(sorted((o["e_fp"] for o in act if ok(o["e_fp"]) and o is not q), reverse=True)[:7])
    return out

z0 = lambda v, d=0.: v if ok(v) else d
def extra(q, s=None):
    """a few combinations a straight line cannot find alone"""
    g = min(q["gp"], 30) / 30; a = q["age"]; x = {"old25": max(0, 25 - a) if ok(a) else NAN, "old32": max(0, a - 32) if ok(a) else NAN}
    k = s or "fp"; x["i1"] = z0(q["c_" + k]) * g; x["i2"] = z0(q["p_" + k]) * (1 - g); x["i3"] = z0(q["l_" + k]) * g
    if s: x["i4"] = q["e_" + s] / max(q["e_min"], 1) * (q["l_min"] if ok(q["l_min"]) else q["e_min"]) if ok(q["e_min"]) else NAN
    x["a2"] = (a - 26) ** 2 if ok(a) else NAN; x["pr"] = q["pk"] * max(0, 3 - q["exp"]); x["ex0"] = 1. if q["exp"] == 0 else 0.
    x["yf"] = x["old25"] * z0(q["e_fp"], 12.); x["of"] = x["old32"] * z0(q["e_fp"]); x["ms"] = math.log1p(q["miss"]); x["ms5"] = min(q["miss"], 5)
    em = q["ew_min"] if ok(q["ew_min"]) else q["e_min"]; x["pm"] = q["e_fp"] / max(q["e_min"], 1) * em if ok(q["e_min"]) else NAN; x["pm2"] = q["fpm"] * (q["l5m"] if ok(q["l5m"]) else q["e_min"]) if ok(q["fpm"]) else NAN
    x["trend"] = q["ew_min"] - q["c_min"] if q["gp"] else 0.; x["up"] = q["y1"] - q["y2"] if ok(q["y1"]) and ok(q["y2"]) else 0.; x["g_ew"] = z0(q["ew_fp"]) * g
    return x
def line(m, q, x):
    t = m["c"]
    for n, med, mu, sd, w in zip(m["f"], m["med"], m["mean"], m["sd"], m["w"]):
        v = x[n] if n in x else q[n]; t += w * ((med if v != v else v) - mu) / sd
    return t
def boost(trees, v):
    t = 0.
    for nodes in trees:
        n = nodes[0]
        while len(n) > 1: x = v[n[0]]; n = nodes[(n[2] if n[4] else n[3]) if x != x else (n[2] if x <= n[1] else n[3])]
        t += n[0]
    return t
def over(q, s, base, sig):
    z = (q - base) / sig; return s * (sig * math.exp(-z * z / 2) / math.sqrt(2 * math.pi) + (q - base) * .5 * (1 + math.erf(z / math.sqrt(2))))

def load(): return json.load(open(os.path.join(HERE, "model.json"), encoding="utf-8"))
def forecast(model, q):
    """(13 statistics a game, share of his team's games left, [(fantasy points a game, share of games)] for the next five seasons)"""
    x = extra(q); v = [x[n] if n in x else q[n] for n in model["inputs"]]; clip = lambda t: max(0., min(1., t))
    both = lambda m, w=.5: (1 - w) * line(m["lin"], q, x) + w * boost(m["tree"], v)
    st = [max(0., line(model["st"][s], q, extra(q, s))) for s in ST]; now = fp(st)
    # each statistic has its own model; together they are moved to the level of the better forecast of the whole player
    k = max(.8, min(1.25, both(model["rate"]) / now)) if now > 4 else 1.; st = [t * k for t in st]; st[7] = min(st[7], st[8]); st[9] = min(st[9], st[10])
    return st, clip(both(model["games"], .75)), [(both(model["f"][h]), clip(both(model["m"][h], .75))) for h in range(5)]
