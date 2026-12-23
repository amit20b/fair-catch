"""Safety check before the new page goes live: the data blocks must be valid JSON and the app script must exist.
  python scripts/check.py <page.html> <out.js> [<live page.html>]     (then: node --check <out.js>)
It also checks the values: every format has its best player at 10,000 and a sensible spread below him, and (given the live
page) one run never reshuffles the top of the list. Any of these stops the run.
"""
import json, re, sys

h = open(sys.argv[1], encoding="utf-8").read()
for name in ("data", "leaguedata", "statsdata", "marketdata", "offerdata"):
    m = re.search(r'<script type="application/json" id="%s">(.*?)</script>' % name, h, re.S)
    if not m:
        sys.exit("missing data block: " + name)
    json.loads(m.group(1).replace("<\\/", "</"))
scripts = re.findall(r"<script>(.*?)</script>", h, re.S)
if not scripts or len(scripts[-1]) < 50000:
    sys.exit("app script missing or too short")
m = re.search(r'<meta http-equiv="Content-Security-Policy" content="[^"]*\'sha256-([^\']+)\'', h)
if m:
    import hashlib, base64
    if base64.b64encode(hashlib.sha256(scripts[-1].encode("utf-8")).digest()).decode() != m.group(1):
        sys.exit("security policy does not match the app script (rebuild the page)")
# ---------- value sanity: a broken value never goes live ----------
def block(html, name):
    m = re.search(r'<script type="application/json" id="%s">(.*?)</script>' % name, html, re.S)
    return json.loads(m.group(1).replace("<\\/", "</"))
players = [p for p in block(h, "data")["players"] if p.get("p") in ("QB", "RB", "WR", "TE") and not p.get("out")]
problems = []
if len(players) < 250: problems.append("only %d players" % len(players))
for key in ("r1", "r2", "d1", "d2"):
    vals = sorted((p.get(key, 0) for p in players), reverse=True)
    if vals[0] > 10000 or vals[0] < 9500: problems.append("%s: the best player is at %d" % (key, vals[0]))
    if not 3500 < vals[11] < 8500 or not 1200 < vals[49] < 5500: problems.append("%s: strange spread (#12 is %d, #50 is %d)" % (key, vals[11], vals[49]))
    n = {ps: sum(1 for p in sorted(players, key=lambda p: -p.get(key, 0))[:50] if p["p"] == ps) for ps in ("QB", "RB", "WR", "TE")}
    if min(n["RB"], n["WR"]) < 8 or n["TE"] > 12 or n["QB"] > 28: problems.append("%s: strange top 50 (%s)" % (key, n))
# compare with the page that is live now: in one week of this season at most 4 of the top 50 moved up 25 places or more
if len(sys.argv) > 3:
    try:
        was = block(open(sys.argv[3], encoding="utf-8").read(), "data"); cur = block(h, "data")
        old = [p for p in was["players"] if p.get("p") in ("QB", "RB", "WR", "TE")]
        if was.get("engine") == cur.get("engine"):
            for key in ("r1", "d2"):
                rank = lambda ps: {p["id"]: i for i, p in enumerate(sorted(ps, key=lambda p: -p.get(key, 0)))}
                rn, ro = rank(players), rank(old)
                jump = [p["n"] for p in players if rn[p["id"]] < 50 and ro.get(p["id"], 999) - rn[p["id"]] > 25]
                if len(jump) > 10: problems.append("%s: %d players jumped 25+ places into the top 50 in one run (%s)" % (key, len(jump), ", ".join(jump[:8])))
        rated = lambda ps: sum(1 for p in ps if p.get("d2", 0) > 0)
        if rated(cur["players"]) < 0.8 * rated(old): problems.append("lost more than a fifth of the rated players (%d to %d)" % (rated(old), rated(cur["players"])))
    except FileNotFoundError:
        pass
if problems:
    sys.exit("values look wrong, nothing published:\n- " + "\n- ".join(problems[:20]))
open(sys.argv[2], "w", encoding="utf-8").write(scripts[-1])
print("page ok: %d KB" % (len(h) // 1024))
