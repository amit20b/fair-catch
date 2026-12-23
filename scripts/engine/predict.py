"""Fair Catch value engine: from what is known about a player to his trade value. Plain Python, no packages.

For this season and each of the next five it predicts how many PPR points a game he scores and how much of the season he
plays. His worth is what that adds over a replacement (half way between the last starter and the waiver wire in redraft,
closer to the waiver wire in dynasty, where rosters are deep), with later seasons counting 20% less each year."""
import json, math, os
from features import snapshot, last_week
HERE = os.path.dirname(os.path.abspath(__file__))
SEASONS = 5

def load(path=None): return json.load(open(path or os.path.join(HERE, "model.json"), encoding="utf-8"))
def boost(trees, x):
    s = 0.0
    for t in trees:
        n = t[0]
        while len(n) > 1:
            v = x[n[0]]
            n = t[(n[2] if n[4] else n[3]) if v != v else (n[2] if v <= n[1] else n[3])]
        s += n[0]
    return s
def line(m, x): return m["c"] + sum(w * (((med if v != v else v) - mu) / sd) for v, med, mu, sd, w in zip(x, m["med"], m["mean"], m["sd"], m["w"]))
def extra(f):
    g = min(f["gp"], 10) / 10; p1 = f["p1"] * (1 - g)
    return [f["ppg"] * g, f["xpg"] * g, p1, f["x8"] * g, (f["age"] - 26) ** 2, max(0.0, 24 - f["age"]) if f["age"] == f["age"] else float("nan")]
def over(q, s, base, sig):
    """expected points over a replacement: a player who may be better than his forecast is worth something even below the line"""
    z = (q - base) / sig
    return s * (sig * math.exp(-z * z / 2) / math.sqrt(2 * math.pi) + (q - base) * .5 * (1 + math.erf(z / math.sqrt(2))))
clip = lambda v, a, b: a if v < a else b if v > b else v

def forecast(model, f):
    """[(points a game, share of the season he plays)] for the rest of this season and the next five"""
    m = model["pos"][f["pos"]]; x = [float(f[k]) for k in model["features"]]; X = x + extra(f)
    q = .5 * boost(m["q0g"], x) + .5 * line(m["q0r"], X); s = clip(boost(m["s0g"], x), 0.0, 1.0); d = line(m["d0r"], X)
    q = .65 * q + .35 * (clip(d / max(s, .25), q * .7, q * 1.3) if s > .25 else q); out = [(q, s)]
    for k in range(1, SEASONS + 1):
        out.append((.5 * boost(m["q%dg" % k], x) + .5 * line(m["q%dr" % k], X), clip(.6 * boost(m["s%dg" % k], x) + .4 * line(m["s%dr" % k], X), 0.0, 1.0)))
    return out
# how much a forecast can miss: more for young players, less for veterans (measured on 2008-2025), so upside counts
spread = lambda exp: 1.2 if exp <= 0 else 1.07 if exp == 1 else .9 if exp >= 5 else 1.0
def worth(model, pos, fc, left, exp=2):
    """(redraft 1QB, redraft superflex, dynasty 1QB, dynasty superflex), in points over a replacement; left = share of the season still to play"""
    m = model["pos"][pos]; r, d = [], []
    for j in (0, 1):
        lo, hi = model["waiver"][pos][j], model["starter"][pos][j]
        v = lambda q, s, sig, h: (1 - h) * over(q, s, hi, sig) + h * over(q, s, lo, sig)
        r.append(v(fc[0][0], fc[0][1], model["sig0"][pos], .5))
        d.append(v(fc[0][0], fc[0][1], model["sig0"][pos], .7) * left + sum(model["discount"] ** k * v(fc[k][0], fc[k][1], .9 * spread(exp) * m["sig%d" % k], .7) for k in range(1, SEASONS + 1)))
    return r + d
def value_all(db, model, y, w):
    end = last_week(y); left = max(end - w, 0) / end; out = {}
    for i, f in snapshot(db, y, w).items():
        fc = forecast(model, f); out[i] = dict(f=f, fc=fc, v=worth(model, f["pos"], fc, left, f["exp"]))
        if left == 0: out[i]["v"][0], out[i]["v"][1] = worth(model, f["pos"], [fc[1]] + fc[1:], 1.0, f["exp"])[:2]          # season over: redraft looks at next season
    return out
