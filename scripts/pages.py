"""Player pages for search engines: one static page per player with his trade values, plus index pages and a sitemap.

    python scripts/pages.py site            writes site/nfl/..., site/nba/players/..., site/sitemap.xml

Built at publish time from the data already in the site (the football page's data block, history.json,
nba/values.json), so nothing here is committed and nothing here can break the app. Plain HTML, no scripts.
"""
import datetime, html, json, os, re, sys, unicodedata

SITE = sys.argv[1]
BASE = "https://amit20b.github.io/fair-catch/"
E = html.escape

def slug(n):
    n = unicodedata.normalize("NFKD", n).encode("ascii", "ignore").decode().lower().replace("'", "")
    return re.sub(r"[^a-z0-9]+", "-", n).strip("-")

def fmt(v):
    return "{:,}".format(int(round(v or 0)))

CSS = """:root{color-scheme:dark;--bg:#070B1A;--card:#0F1630;--card2:#151F40;--line:#25305A;--ink:#EEF2FF;--muted:#A3AED3;--acc:#C6FF3D;--on:#0A1200;--win:#3DDC97;--lose:#FF5D73}
*{box-sizing:border-box}html,body{background:var(--bg);color:var(--ink)}
body{margin:0;font:16px/1.55 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
a{color:var(--acc)}
.w{max-width:760px;margin:0 auto;padding:0 16px}
header{border-bottom:1px solid var(--line);padding:14px 0}
header .w{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
.logo{font-weight:900;letter-spacing:.04em;color:var(--ink);text-decoration:none;font-size:18px}.logo b{color:var(--acc)}
nav a{color:var(--muted);text-decoration:none;font-weight:600;font-size:14px;margin-left:14px}nav a:hover{color:var(--ink)}
h1{font-size:clamp(28px,6vw,40px);line-height:1.1;margin:26px 0 6px}
.sub{color:var(--muted);margin:0 0 18px}
.hero{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;margin:0 0 18px}
.hero div{background:var(--card);border:1px solid var(--line);border-radius:16px;padding:14px}
.hero small{display:block;color:var(--muted);font-size:12px;font-weight:700;letter-spacing:.08em;text-transform:uppercase}
.hero b{display:block;font-size:30px;line-height:1.15;font-variant-numeric:tabular-nums}
.hero span{color:var(--muted);font-size:13px}
.up{color:var(--win)}.down{color:var(--lose)}
table{width:100%;border-collapse:collapse;background:var(--card);border:1px solid var(--line);border-radius:16px;overflow:hidden;font-variant-numeric:tabular-nums}
th,td{padding:11px 12px;border-bottom:1px solid var(--line);text-align:left}
th{font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:var(--muted);background:var(--card2)}
tr:last-child td{border-bottom:0}td.r,th.r{text-align:right}
h2{font-size:20px;margin:28px 0 10px}
.cta{display:inline-block;background:var(--acc);color:var(--on);font-weight:800;text-decoration:none;border-radius:12px;padding:12px 18px;margin:6px 0 4px}
.spark{display:block;width:100%;height:80px;color:var(--acc);margin:4px 0}
.chips{display:flex;flex-wrap:wrap;gap:8px;padding:0;list-style:none}
.chips a{display:inline-block;background:var(--card);border:1px solid var(--line);border-radius:999px;padding:6px 12px;color:var(--ink);text-decoration:none;font-size:14px}
.chips a span{color:var(--muted)}
.list td a{color:var(--ink);text-decoration:none;font-weight:600}.list td a:hover{color:var(--acc)}
.pos{display:inline-block;font-size:11px;font-weight:800;border-radius:6px;padding:1px 6px;background:var(--card2);color:var(--muted);margin-left:6px}
footer{border-top:1px solid var(--line);margin-top:36px;padding:18px 0 40px;color:var(--muted);font-size:13px}
@media(max-width:520px){th,td{padding:9px 8px}nav a{margin-left:10px}.list th:nth-child(3),.list td:nth-child(3){display:none}}
.tw{overflow-x:auto}"""

def page(path_depth, title, desc, canon, body, updated):
    up = "../" * path_depth
    return f"""<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>{E(title)}</title><meta name="description" content="{E(desc)}"><link rel="canonical" href="{E(canon)}">
<meta property="og:title" content="{E(title)}"><meta property="og:description" content="{E(desc)}"><meta property="og:type" content="website"><meta property="og:url" content="{E(canon)}">
<link rel="icon" href="{up}favicon-48.png"><style>{CSS}</style></head>
<body><header><div class="w"><a class="logo" href="{up}index.html">FAIR <b>CATCH</b></a><nav><a href="{up}nfl/">Football values</a><a href="{up}nba/players/">Basketball values</a></nav></div></header>
<main class="w">{body}</main>
<footer><div class="w">Values by Fair Catch, updated {E(updated)}. Fair Catch is independent and not affiliated with the NFL, the NBA, Sleeper or Yahoo.
<a href="{up}privacy.html">Privacy</a> · <a href="{up}terms.html">Terms</a></div></footer></body></html>
"""

def spark(series):
    pts = [v for v in series if v]
    if len(pts) < 3: return ""
    W, H, P = 600, 80, 4
    mn, mx = min(pts), max(pts); rg = max(1, mx - mn)
    xy = [(P + i * (W - 2 * P) / (len(pts) - 1), H - P - (v - mn) / rg * (H - 2 * P)) for i, v in enumerate(pts)]
    d = "M" + " L".join("%.1f,%.1f" % p for p in xy)
    return f'<svg class="spark" viewBox="0 0 {W} {H}" preserveAspectRatio="none" role="img" aria-label="Value over the last {len(pts)} days, from {fmt(pts[0])} to {fmt(pts[-1])}"><path d="{d}" fill="none" stroke="currentColor" stroke-width="2.5" vector-effect="non-scaling-stroke"/></svg>'

urls = []
def write(rel, text):
    p = os.path.join(SITE, rel)
    os.makedirs(os.path.dirname(p), exist_ok=True)
    open(p, "w", encoding="utf-8").write(text)
    urls.append(BASE + rel.replace("index.html", ""))

# ================= football =================
h = open(os.path.join(SITE, "index.html"), encoding="utf-8").read()
D = json.loads(re.search(r'<script type="application/json" id="data">(.*?)</script>', h, re.S).group(1).replace("<\\/", "</"))
try: HIST = json.load(open(os.path.join(SITE, "history.json")))
except Exception: HIST = None
upd = D.get("updated") or datetime.date.today().isoformat()
FMT = [("d2", "Dynasty superflex"), ("d1", "Dynasty 1QB"), ("r2", "Redraft superflex"), ("r1", "Redraft 1QB")]
HK = {"r1": 0, "r2": 1, "d1": 2, "d2": 3}
pl = [p for p in D["players"] if p.get("p") in ("QB", "RB", "WR", "TE") and not p.get("out")]
pk = D.get("picks", [])
allv = pl + pk
rank, prank = {}, {}
for k, _ in FMT:
    srt = sorted([p for p in allv if (p.get(k) or 0) > 0], key=lambda p: -p[k])
    rank[k] = {p["n"]: i + 1 for i, p in enumerate(srt)}
    c = {}
    prank[k] = {}
    for p in srt:
        c[p["p"]] = c.get(p["p"], 0) + 1; prank[k][p["n"]] = c[p["p"]]
keep = sorted([p for p in allv if max(p.get("d2") or 0, p.get("r1") or 0) >= 250], key=lambda p: -(p.get("d2") or 0))[:450]
slugs, used = {}, set()
for p in keep:
    s = slug(p["n"]) or "player"
    if s in used: s = s + "-" + p["p"].lower()
    used.add(s); slugs[p["n"]] = s
POSN = {"QB": "quarterback", "RB": "running back", "WR": "wide receiver", "TE": "tight end", "PICK": "rookie draft pick"}

def nfl_link(names_a):
    import base64
    d = {"a": names_a, "b": [], "s": {"mode": "dynasty", "qb": "sf", "teams": "12", "scoring": "ppr", "tep": "0"}}
    b = base64.b64encode(json.dumps(d, separators=(",", ":")).encode()).decode().replace("+", "-").replace("/", "_").rstrip("=")
    return "../../index.html#t=" + b

for p in keep:
    n, s, pos = p["n"], slugs[p["n"]], p["p"]
    pick = pos == "PICK"
    rows = ""
    for k, lbl in FMT:
        v = p.get(k) or 0
        if v <= 0: continue
        rows += f'<tr><td>{lbl}</td><td class="r"><b>{fmt(v)}</b></td><td class="r">#{rank[k][n]}</td><td class="r">{"" if pick else pos + str(prank[k][n])}</td></tr>'
    ser = [x[HK["d2"]] for x in (HIST or {}).get("p", {}).get(n, []) if x] if HIST else []
    ch = ""
    if len(ser) >= 8 and ser[-1] and ser[-31 if len(ser) > 30 else 0]:
        base = ser[-31 if len(ser) > 30 else 0]; pct = (ser[-1] - base) / base
        ch = f'<span class="{"up" if pct > .03 else "down" if pct < -.03 else ""}">{"▲" if pct > 0 else "▼"} {abs(pct) * 100:.0f}% in {min(30, len(ser) - 1)} days</span>' if abs(pct) >= .03 else f"<span>Steady over {min(30, len(ser) - 1)} days</span>"
    d2, r1 = p.get("d2") or 0, p.get("r1") or 0
    age = f'{int(p["a"])} years old' if p.get("a") else ""
    team = p.get("t") or ""
    sub = " · ".join(x for x in ([POSN.get(pos, pos).capitalize()] if pick else [pos, team, age]) if x)
    hero = f'<div><small>Dynasty superflex</small><b>{fmt(d2)}</b><span>#{rank["d2"].get(n, "–")} overall{"" if pick else " · " + pos + str(prank["d2"].get(n, ""))}</span></div>' if d2 else ""
    if r1 and not pick: hero += f'<div><small>Redraft 1QB</small><b>{fmt(r1)}</b><span>#{rank["r1"].get(n, "–")} overall · {pos}{prank["r1"].get(n, "")}</span></div>'
    if ch: hero += f'<div><small>Trend</small><b style="font-size:20px;margin-top:6px">{ch}</b></div>'
    if pick:
        text = (f"The {E(n)} is worth {fmt(d2)} in superflex dynasty leagues and {fmt(p.get('d1') or 0)} in 1QB dynasty leagues, "
                f"#{rank['d2'].get(n, '–')} among all players and picks. Our pick values come from how much the players taken there in past drafts were worth.")
    else:
        text = (f"{E(n)} is a {POSN[pos]}{' for ' + E(team) if team and team != 'FA' else ''}. "
                f"In superflex dynasty leagues his trade value is {fmt(d2)} (#{rank['d2'].get(n, '–')} overall, {pos}{prank['d2'].get(n, '')}). "
                + (f"In 1QB redraft leagues, for the rest of this season, it is {fmt(r1)} (#{rank['r1'].get(n, '–')}). " if r1 else "")
                + "Values run from 0 to 10,000. They come from Fair Catch's own model, which predicts his points for the rest of this season and the next five from his stats, role, age and health.")
    near = sorted((q for q in keep if q is not p and (q.get("d2") or 0) > 0), key=lambda q: abs((q.get("d2") or 0) - d2))[:8]
    near_html = "".join(f'<li><a href="../{slugs[q["n"]]}/">{E(q["n"])} <span>{fmt(q.get("d2"))}</span></a></li>' for q in sorted(near, key=lambda q: -(q.get("d2") or 0)))
    body = (f'<h1>{E(n)} trade value</h1><p class="sub">{E(sub)} · Updated {E(upd)}</p><div class="hero">{hero}</div>'
            + (f"<h2>Dynasty value, last {len(ser)} days</h2>{spark(ser)}" if len(ser) >= 3 else "")
            + f'<h2>Value in every format</h2><table><thead><tr><th>Format</th><th class="r">Value</th><th class="r">Rank</th><th class="r">{"" if pick else "Position"}</th></tr></thead><tbody>{rows}</tbody></table>'
            + f"<p>{text}</p>"
            + f'<a class="cta" href="{nfl_link([n])}">Check a trade {"with this pick" if pick else "for " + E(n.split(" ")[0])}</a>'
            + f"<h2>Similar value</h2><ul class=\"chips\">{near_html}</ul>"
            + '<p><a href="../">All football trade values</a></p>')
    title = f"{n} Trade Value: Dynasty & Redraft ({datetime.date.fromisoformat(upd).strftime('%B %Y')}) | Fair Catch"
    desc = (f"{n} dynasty trade value: {fmt(d2)} in superflex (#{rank['d2'].get(n, '–')})" + (f", {fmt(r1)} in 1QB redraft" if r1 and not pick else "") + ". Updated every hour. Check any trade for free.")
    write(f"nfl/{s}/index.html", page(2, title, desc, f"{BASE}nfl/{s}/", body, upd))

def nfl_rows(ps):
    return "".join(f'<tr><td class="r">{i + 1}</td><td><a href="{slugs[p["n"]]}/">{E(p["n"])}</a><span class="pos">{p["p"] if p["p"] != "PICK" else "PICK"}</span></td><td>{E(p.get("t") or "")}</td><td class="r"><b>{fmt(p.get("d2"))}</b></td><td class="r">{fmt(p.get("r1")) if p.get("r1") else "–"}</td></tr>' for i, p in enumerate(ps))
secs = [("All", keep)] + [(x, [p for p in keep if p["p"] == x]) for x in ("QB", "RB", "WR", "TE", "PICK")]
idx = ('<h1>Fantasy football trade values</h1><p class="sub">Every player and rookie pick, on one 0 to 10,000 scale. Updated ' + E(upd) + ".</p>"
       + '<p><a class="cta" href="../index.html">Open the trade calculator</a></p>'
       + '<ul class="chips">' + "".join(f'<li><a href="#{x.lower()}">{"Rookie picks" if x == "PICK" else x}</a></li>' for x, _ in secs[1:]) + "</ul>")
for x, ps in secs:
    if x == "All": ps = ps[:150]
    idx += f'<h2 id="{x.lower()}">{"Top 150" if x == "All" else "Rookie picks" if x == "PICK" else x}</h2><table class="list"><thead><tr><th class="r">#</th><th>Player</th><th>Team</th><th class="r">Dynasty SF</th><th class="r">Redraft</th></tr></thead><tbody>{nfl_rows(ps)}</tbody></table>'
write("nfl/index.html", page(1, "Fantasy Football Trade Value Chart: Dynasty & Redraft | Fair Catch",
      "Trade values for every NFL player and rookie pick in dynasty and redraft, superflex and 1QB. Updated every hour.", BASE + "nfl/", idx, upd))
n_nfl = len(keep)

# ---- a small values file for the notifications server (Discord trade grades and power rankings): Sleeper id -> values ----
try:
    sids = json.loads(re.search(r'<script type="application/json" id="sleeperids">(.*?)</script>', h, re.S).group(1))
    byn = {p["n"]: p for p in D["players"]}
    api = {"u": upd, "p": {sid: [nm, byn[nm]["p"], byn[nm].get("r1", 0), byn[nm].get("r2", 0), byn[nm].get("d1", 0), byn[nm].get("d2", 0)] for sid, nm in sids.items() if nm in byn},
           "k": {p["n"]: [p.get("d1", 0), p.get("d2", 0)] for p in D.get("picks", [])}}
    os.makedirs(os.path.join(SITE, "api"), exist_ok=True)
    json.dump(api, open(os.path.join(SITE, "api", "nfl.json"), "w"), separators=(",", ":"))
    print("api: %d players" % len(api["p"]))
except Exception as e:
    print("api: not written (%s)" % e)

# ================= basketball =================
n_nba = 0
try:
    B = json.load(open(os.path.join(SITE, "nba", "values.json")))
except Exception:
    B = None
if B and B.get("players") and B["players"][0].get("v"):
    ST = {k: i for i, k in enumerate(B["stats"])}
    bupd = B.get("date") or upd
    ps = [p for p in B["players"] if p.get("v")]
    BF = [(1, "Dynasty"), (0, "Points, rest of season"), (2, "9-category, rest of season")]
    brank = {i: {p["id"]: r + 1 for r, p in enumerate(sorted(ps, key=lambda p: -p["v"][i]))} for i, _ in BF}
    bkeep = sorted(ps, key=lambda p: -max(p["v"]))[:300]
    bslug, bused = {}, set()
    for p in bkeep:
        s = slug(p["n"]) or "player"
        if s in bused: s += "-" + str(p["id"])
        bused.add(s); bslug[p["id"]] = s
    for p in bkeep:
        s, v = bslug[p["id"]], p["v"]
        pos = "/".join(p.get("p") or [])
        st = p.get("c") or p.get("s") or []
        g = lambda k: st[ST[k]] if k in ST and ST[k] < len(st) else 0
        line = ", ".join(f"{g(k):.1f} {lbl}" for k, lbl in (("pts", "points"), ("reb", "rebounds"), ("ast", "assists"), ("stl", "steals"), ("blk", "blocks"), ("tpm", "threes")))
        rows = "".join(f'<tr><td>{lbl}</td><td class="r"><b>{fmt(v[i])}</b></td><td class="r">#{brank[i][p["id"]]}</td></tr>' for i, lbl in BF)
        hero = (f'<div><small>Dynasty</small><b>{fmt(v[1])}</b><span>#{brank[1][p["id"]]} overall</span></div>'
                f'<div><small>Points league</small><b>{fmt(v[0])}</b><span>#{brank[0][p["id"]]} rest of season</span></div>'
                f'<div><small>9-category</small><b>{fmt(v[2])}</b><span>#{brank[2][p["id"]]} rest of season</span></div>')
        sub = " · ".join(x for x in (pos, p.get("t") or "Free agent", f'{int(p["a"])} years old' if p.get("a") else "", p.get("i") or "") if x)
        text = (f"{E(p['n'])} averages {line} per game this season ({p.get('gp') or 0} games). "
                f"His dynasty trade value is {fmt(v[1])} (#{brank[1][p['id']]}), and for the rest of this season he is worth {fmt(v[0])} in points leagues "
                f"and {fmt(v[2])} in 9-category leagues (12 teams). Values run from 0 to 10,000, come from Fair Catch's own model, count expected games and injuries, and update every day.")
        near = sorted((q for q in bkeep if q is not p), key=lambda q: abs(q["v"][1] - v[1]))[:8]
        near_html = "".join(f'<li><a href="../{bslug[q["id"]]}/">{E(q["n"])} <span>{fmt(q["v"][1])}</span></a></li>' for q in sorted(near, key=lambda q: -q["v"][1]))
        body = (f'<h1>{E(p["n"])} trade value</h1><p class="sub">{E(sub)} · Updated {E(bupd)}</p><div class="hero">{hero}</div>'
                f'<h2>Value in every format</h2><table><thead><tr><th>Format</th><th class="r">Value</th><th class="r">Rank</th></tr></thead><tbody>{rows}</tbody></table>'
                f"<p>{text}</p>"
                f'<a class="cta" href="../../../nba.html#t=~{E(str(p["id"]))}">Check a trade for {E(p["n"].split(" ")[0])}</a>'
                f'<h2>Similar dynasty value</h2><ul class="chips">{near_html}</ul><p><a href="../">All basketball trade values</a></p>')
        title = f"{p['n']} Fantasy Basketball Trade Value ({datetime.date.fromisoformat(bupd).strftime('%B %Y')}) | Fair Catch"
        desc = f"{p['n']} trade value: {fmt(v[1])} in dynasty (#{brank[1][p['id']]}), {fmt(v[0])} in points leagues, {fmt(v[2])} in 9-cat. Updated every hour."
        write(f"nba/players/{s}/index.html", page(3, title, desc, f"{BASE}nba/players/{s}/", body, bupd))
    rws = "".join(f'<tr><td class="r">{i + 1}</td><td><a href="{bslug[p["id"]]}/">{E(p["n"])}</a><span class="pos">{E("/".join(p.get("p") or []))}</span></td><td>{E(p.get("t") or "")}</td><td class="r"><b>{fmt(p["v"][1])}</b></td><td class="r">{fmt(p["v"][0])}</td><td class="r">{fmt(p["v"][2])}</td></tr>' for i, p in enumerate(sorted(bkeep, key=lambda p: -p["v"][1])))
    bidx = ('<h1>Fantasy basketball trade values</h1><p class="sub">Dynasty, points and 9-category values for every NBA player, on one 0 to 10,000 scale. Updated ' + E(bupd) + ".</p>"
            '<p><a class="cta" href="../../nba.html">Open the basketball trade calculator</a></p>'
            f'<table class="list"><thead><tr><th class="r">#</th><th>Player</th><th>Team</th><th class="r">Dynasty</th><th class="r">Points</th><th class="r">9-Cat</th></tr></thead><tbody>{rws}</tbody></table>')
    write("nba/players/index.html", page(2, "Fantasy Basketball Trade Value Chart: Dynasty, Points & 9-Cat | Fair Catch",
          "Trade values for every NBA player in dynasty, points and 9-category leagues. Updated every hour.", BASE + "nba/players/", bidx, bupd))
    n_nba = len(bkeep)

# ================= sitemap =================
today = datetime.date.today().isoformat()
sm = ['<?xml version="1.0" encoding="UTF-8"?>', '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">']
for u in [BASE, BASE + "nba.html"] + urls:
    sm.append(f"<url><loc>{E(u)}</loc><lastmod>{today}</lastmod></url>")
sm.append("</urlset>")
open(os.path.join(SITE, "sitemap.xml"), "w", encoding="utf-8").write("\n".join(sm) + "\n")
print("pages: %d football, %d basketball, sitemap with %d urls" % (n_nfl, n_nba, len(urls) + 2))
