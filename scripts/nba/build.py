"""Basketball values from our own engine and open data.

  python scripts/nba/build.py <work folder> <site/nba/values.json now> <new values.json>
The folder holds this season's SportsDataverse files (CC BY 4.0): player_box.csv, rosters.csv, core.csv, schedule.csv and, when the runner can
read it, injuries.parquet. An optional players.json (Sleeper's list, once a day) only links players to people's Sleeper leagues:
their ids there, the way their names are written and the positions they may play. It is never part of a value.
The page itself turns the predicted statistics into values for each league's own scoring."""
import csv, datetime, json, math, os, re, sys, unicodedata
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "engine"))
import engine as E
from back import curve, window
wd, old_p, out_p = sys.argv[1:4]; W = lambda n: os.path.join(wd, n); TODAY = datetime.date.today()
rows = lambda n: list(csv.DictReader(open(W(n), encoding="utf-8")))
def F(v):
    try: return float(v)
    except (TypeError, ValueError): return 0.
I = lambda v: int(F(v))
def norm(s): return re.sub(r"[^a-z]", "", re.sub(r"\b(jr|sr|ii|iii|iv|v)\b\.?", "", unicodedata.normalize("NFKD", s).encode("ascii", "ignore").decode().lower()))
TF = {"GS": "GSW", "NO": "NOP", "NY": "NYK", "SA": "SAS", "UTAH": "UTA", "WSH": "WAS"}
NAMES = {}                                                 # names written differently in the two lists: ours -> Sleeper's
old = json.load(open(old_p, encoding="utf-8")); past = json.load(open(os.path.join(E.HERE, "past.json"), encoding="utf-8")); model = E.load()

# ---------- this season's games ----------
box = [r for r in rows("player_box.csv") if r["season_type"] == "2"]; season = max(I(r["season"]) for r in box)
if season != past["season"] + 1: sys.exit("nba: season %d needs a new past.json (it ends at %d)" % (season, past["season"]))
gd = {}
for r in box: gd.setdefault((r["team_id"], r["game_id"]), r["game_date"][:10])
cnt = {}
for (t, g), d in gd.items(): cnt.setdefault(t, []).append(d)
teams = {t: sorted(d) for t, d in cnt.items() if len(d) > 2 or len(gd) < 200}; games = {}; seen = set(); abbr = {}; names = {}
num = ("points", "rebounds", "assists", "steals", "blocks", "turnovers", "three_point_field_goals_made", "field_goals_made", "field_goals_attempted", "free_throws_made", "free_throws_attempted")
for r in sorted(box, key=lambda r: r["game_date"]):
    i, k = I(r["athlete_id"]), (r["game_id"], r["athlete_id"])
    if i <= 0 or r["team_id"] not in teams: continue
    abbr[r["team_id"]] = TF.get(r["team_abbreviation"], r["team_abbreviation"]); names[i] = (r["athlete_display_name"], r["team_id"], r["athlete_position_abbreviation"], r["athlete_jersey"])
    if F(r["minutes"]) <= 0 or k in seen: continue
    seen.add(k); s = [F(r[c]) for c in num]; n = sum(v >= 10 for v in s[:5]); s += [float(n >= 2), float(n >= 3), F(r["minutes"])]
    games.setdefault(i, []).append([r["game_date"][:10], r["team_id"], r["starter"].lower() in ("true", "1"), s + [E.fp(s)]])

# ---------- who is who ----------
def years(b, d=TODAY):
    try: return (d - datetime.date.fromisoformat(b[:10])).days / 365.25
    except (TypeError, ValueError): return float("nan")
PN = {"PG": 1, "SG": 2, "G": 1.5, "SF": 3, "F": 3.5, "PF": 4, "C": 5}
core = {I(r["athlete_id"]): r for r in rows("core.csv")} if os.path.exists(W("core.csv")) else {}
ros = {I(r["athlete_id"]): r for r in rows("rosters.csv")}; players = {}
for i in set(ros) | set(games):
    r, c, p = ros.get(i, {}), core.get(i, {}), past["players"].get(str(i), {}); t = str(I(r["team_id"])) if r else names[i][1]
    if t not in teams: continue
    if not r and len(ros) > 400: t = ""                      # not on any roster now
    first = p.get("first") or (season - I(r.get("experience_years")) if r.get("experience_years") else season)
    pick = I(c.get("draft_selection")) or p.get("pick"); y = p.get("s", {})
    players[i] = dict(team=t, name=r.get("display_name") or c.get("display_name") or names[i][0], age=years(r.get("date_of_birth") or c.get("date_of_birth") or p.get("dob") or ""), exp=max(0, season - first), pick=pick or None,
                      height=F(c.get("height")) or p.get("ht") or None, past=[y.get(str(season - k)) for k in (1, 2, 3)], was=str(p["was"]) if p.get("wy") == season - 1 else "", best=p.get("best"), cgp=p.get("n", 0), dur=p.get("dur", float("nan")), end=p.get("end"),
                      pos=PN.get(c.get("position_abbreviation") or p.get("pos") or "", 3), pa=r.get("position_abbreviation") or (names.get(i) or ("", "", "F"))[2], no=r.get("jersey") or (names.get(i) or ("",) * 4)[3])
q = E.features(players, games, teams)

# ---------- injuries: a name, a status and a date ----------
hurt = {}; news = {}
try:
    import pyarrow.parquet as pq
    t = pq.read_table(W("injuries.parquet"), columns=["as_of_date", "athlete_id", "status", "detail_return_date", "detail_type", "detail_fantasy_status", "injury_date", "short_comment"]).to_pylist(); last = max(r["as_of_date"] for r in t)
    if (TODAY - last).days <= 4:
        for r in t:
            if r["as_of_date"] == last: hurt[I(r["athlete_id"])] = ("DTD" if r["status"] == "Day-To-Day" else "Out" if r["status"] == "Out" else r["status"], r["detail_return_date"])
        for r in sorted((r for r in t if r["status"] == "Out"), key=lambda r: r["as_of_date"]):                 # what the return window needs: the newest line, and since when this date stands
            k = I(r["athlete_id"]); o = news.get(k); d = str(r["detail_return_date"])[:10]; g = games.get(k)
            since = o["since"] if o and o["d"] == d and not (g and g[-1][0] >= o["since"].isoformat()) else r["as_of_date"]
            news[k] = dict(d=d, since=since, part=r["detail_type"] or "", gtd=r["detail_fantasy_status"] == "GTD", at=str(r["injury_date"] or "")[:10], rest=r["detail_type"] == "Rest" or bool(re.search("management|rest", (r["short_comment"] or "").lower())))
except Exception as e: print("nba: no injury list this run (%s)" % type(e).__name__)
# every team's games still to come, for the return window
ahead = {}
if os.path.exists(W("schedule.csv")):
    for r in rows("schedule.csv"):
        if r["season_type"] != "2" or r["status_type_name"] in ("STATUS_POSTPONED", "STATUS_CANCELED"): continue
        for t in (r["home_id"], r["away_id"]):
            if r["game_date"][:10] >= TODAY.isoformat() and r["game_date"][:10] not in teams.get(t, []): ahead.setdefault(t, set()).add((datetime.date.fromisoformat(r["game_date"][:10]) - TODAY).days)

# ---------- links to Sleeper leagues ----------
link = {}
for p in old["players"]: link.setdefault(norm(p["n"]), []).append((p["id"], p["p"], p["t"], p["n"]))
if os.path.exists(W("players.json")):
    for sid, p in json.load(open(W("players.json"), encoding="utf-8")).items():
        if p.get("ac") and p.get("n") and p.get("t"): link[norm(p["n"])] = [x for x in link.get(norm(p["n"]), []) if x[0] != sid] + [(sid, p.get("p") or [], p["t"], p["n"])]
POS = {"G": ["PG", "SG"], "F": ["SF", "PF"], "C": ["C"], "PG": ["PG"], "SG": ["SG"], "SF": ["SF"], "PF": ["PF"]}

res = []; used = set()
for i, f in q.items():
    p = players[i]
    if not p["team"]: continue
    st, share, fut = E.forecast(model, f); g = games.get(i, []); left = f["left"]; eg = share * left; h = hurt.get(i); rb = None
    if h and h[0] == "Out" and h[1]:                       # out until a date: he cannot play the games before it
        try: due = (datetime.date.fromisoformat(str(h[1])[:10]) - TODAY).days
        except ValueError: due = 0
        if due > left * 174 / 82: lost = left              # not this season
        else:                                              # the report's date is usually too early: count the games he will really miss, on average
            x = news.get(i, {}); ds = sorted(ahead.get(p["team"], ())) or list(range(1, int(left * 174 / 82), 2)); td = teams[p["team"]]; f0 = g[-1][0] if g else ""; age = lambda a: (TODAY - a).days
            c = curve(due, ds, sum(d > f0 for d in td) if g else len(td) + 3, age(datetime.date.fromisoformat(f0)) if g else 60, x.get("part", ""), age(datetime.date.fromisoformat(x["at"])) if x.get("at") else 10,
                      age(x["since"]) if x else 0, x.get("gtd", False), x.get("rest", False)); lost = sum(1 - v for v in c); rb = window(c, ds, TODAY)
        eg = min(eg, max(0., left - lost) * .92)
    t = abbr.get(p["team"], ""); c = link.get(norm(NAMES.get(p["name"], p["name"])), []); m = next((x for x in c if x[2] == t), c[0] if c else None)
    sid = str(m[0]) if m and m[0] not in used else "e%d" % i; used.add(sid)
    cur = [sum(x[3][k] for x in g) / len(g) for k in range(13)] if g else None; now = E.fp(st)
    res.append(dict(id=sid, n=m[3] if m and sid == str(m[0]) else p["name"], t=t, p=(m[1] if m and m[1] else POS.get(p["pa"], ["SF"])), a=round(p["age"], 1) if E.ok(p["age"]) else None, y=p["exp"], no=str(p["no"]).split(".")[0] if p["no"] not in ("", None) else None,
                    i=h[0] if h else None, r=str(h[1])[:10] if h and h[0] == "Out" and h[1] else None, rb=rb, gp=len(g), eg=round(eg, 1), s=[round(v, 2) for v in st], c=[round(v, 1) for v in cur] if cur else None, f=[[round(max(0., a / max(now, 8.)), 3), round(b * 82, 1)] for a, b in fut], fp=now))
res.sort(key=lambda x: -x["fp"]); keep = [x for x in res if x["fp"] > 8 or (x["y"] <= 1 and x["f"][1][0] * max(x["fp"], 8) > 12)]
if len(keep) < 250 or keep[0]["fp"] < 30: sys.exit("nba: values look wrong (%d players), not written" % len(keep))

# ---------- values in the three default settings, for the player pages and the watchlist (12 teams; the page does its own) ----------
UP = lambda x: 1.15 if x["y"] == 0 else 1.05 if x["y"] <= 2 else 1. if (x["a"] or 26) < 30 else .95          # young players miss a forecast by more, so their upside counts more
P = keep; SL = 12 * 10; S = lambda x, k: x["s"][E.ST.index(k)]; repl = sorted((x["fp"] for x in P), reverse=True)[SL]
CATS = ("fg", "ft", "tpm", "pts", "reb", "ast", "stl", "blk", "to"); soft = lambda z: z if abs(z) <= 3 else math.copysign(3 + (abs(z) - 3) * .5, z); pool = P[:156]
for _ in range(3):
    lf, lt = sum(S(x, "fgm") for x in pool) / sum(S(x, "fga") for x in pool), sum(S(x, "ftm") for x in pool) / sum(S(x, "fta") for x in pool)
    raw = lambda x: dict(fg=S(x, "fgm") - lf * S(x, "fga"), ft=S(x, "ftm") - lt * S(x, "fta"), to=-S(x, "to"), **{k: S(x, k) for k in ("tpm", "pts", "reb", "ast", "stl", "blk")})
    R = [raw(x) for x in pool]; mu = {c: sum(r[c] for r in R) / len(R) for c in CATS}; sd = {c: math.sqrt(sum((r[c] - mu[c]) ** 2 for r in R) / len(R)) or 1 for c in CATS}
    for x in P: r = raw(x); x["z9"] = sum(soft((r[c] - mu[c]) / sd[c]) for c in CATS)
    pool = sorted(P, key=lambda x: -x["z9"])[:156]
zr = sorted((x["z9"] for x in P), reverse=True)[SL]
for x in P:
    x["v0"] = max(0, x["fp"] - repl) * x["eg"]; x["v2"] = max(0, x["z9"] - zr) * x["eg"]; x["v1"] = dyn = 0
    x["v1"] = E.over(x["fp"], 1, repl, 3.5) * x["eg"] + sum(.85 ** h * E.over(max(x["fp"], 8) * r, 1, repl, .9 * UP(x) * model["sig"][h - 1]) * g for h, (r, g) in enumerate(x["f"], 1))
top = [max(x["v%d" % k] for x in P) for k in range(3)]
for x in P: x["v"] = [round(x["v%d" % k] / top[k] * 10000) for k in range(3)]
out = dict(date=TODAY.isoformat(), season=str(season - 1), engine=2, through=max(d[-1] for d in teams.values()), links=datetime.datetime.now(datetime.timezone.utc).date().isoformat() if os.path.exists(W("players.json")) else old.get("links"), sig=model["sig"], stats=E.ST[:13], players=[{k: x[k] for k in ("id", "n", "t", "p", "a", "y", "no", "i", "gp", "eg", "s", "c", "f", "v")} | ({"r": x["r"]} if x["r"] else {}) | ({"rb": x["rb"]} if x["rb"] else {}) for x in P])
# every team's game days from Monday of this week to the end of the season, as days after that Monday (US Eastern dates), for
# "this week" and the title odds: on past seasons the number of games said more about a week than who the players are
if os.path.exists(W("schedule.csv")):
    mon = (datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(hours=5)).date(); mon -= datetime.timedelta(days=mon.weekday()); g = {}
    for r in rows("schedule.csv"):
        if r["season_type"] != "2" or "Championship" in r.get("notes_headline", "") or r["status_type_name"] in ("STATUS_POSTPONED", "STATUS_CANCELED"): continue
        d = (datetime.date.fromisoformat(r["game_date"][:10]) - mon).days
        for t in (r["home_abbreviation"], r["away_abbreviation"]):
            if d >= 0: g.setdefault(TF.get(t, t), set()).add(d)
    if len(g) >= 30: out["sched"] = {"from": mon.isoformat(), "t": {t: sorted(d) for t, d in sorted(g.items())}}
if "sched" not in out and old.get("sched"): out["sched"] = old["sched"]
out["stats"] = ["pts", "reb", "ast", "stl", "blk", "to", "tpm", "fgm", "fga", "ftm", "fta", "dd", "td"]
json.dump(out, open(out_p, "w", encoding="utf-8"), separators=(",", ":"), ensure_ascii=False)
print("nba: our engine, games through %s, %d players, %d linked to Sleeper, %d hurt" % (out["through"], len(P), sum(1 for x in P if not x["id"].startswith("e")), sum(1 for x in P if x["i"])))
