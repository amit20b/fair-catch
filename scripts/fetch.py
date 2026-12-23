"""Download everything the refresh needs into a work folder.

  python scripts/fetch.py data  <work folder>    stats, snap counts, schedule, injuries, expert rankings, Sleeper league
  python scripts/fetch.py names <work folder>    names for Sleeper ids the page does not know yet (reads unmatched.txt)

Optional files that fail to download are skipped and noted in notes.txt; refresh.py works without them.
"""
import json, os, sys, time, urllib.request

LEAGUE = os.environ.get("SLEEPER_LEAGUE", "")   # empty: the public page carries only a demo league
NFL = "https://github.com/nflverse/nflverse-data/releases/download/"
DP = "https://raw.githubusercontent.com/dynastyprocess/data/master/files/"
SEASON = os.environ.get("SEASON", "2026")
PREV = str(int(SEASON) - 1)

FILES = [  # (file name, url, required)
    ("w2026.csv", NFL + "stats_player/stats_player_week_%s.csv" % SEASON, True),
    ("w2025.csv", NFL + "stats_player/stats_player_week_%s.csv" % PREV, True),
    ("ids.csv", DP + "db_playerids.csv", True),
    ("games.csv", NFL + "schedules/games.csv", False),
    ("inj2026.csv", NFL + "injuries/injuries_%s.csv" % SEASON, False),
    ("rw2026.csv", NFL + "weekly_rosters/roster_weekly_%s.csv" % SEASON, False),
    ("snap%s.csv" % SEASON, NFL + "snap_counts/snap_counts_%s.csv" % SEASON, False),
    ("rw2025.csv", NFL + "weekly_rosters/roster_weekly_%s.csv" % PREV, False),
    ("team2026.csv", NFL + "stats_team/stats_team_week_%s.csv" % SEASON, False),
    ("team2025.csv", NFL + "stats_team/stats_team_week_%s.csv" % PREV, False),
    ("fpecr.csv", DP + "db_fpecr_latest.csv", False),
]
UA = {"User-Agent": "FairCatch/1.0 (personal fantasy trade calculator)"}


def get(url, tries=3):
    last = None
    for i in range(tries):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=120) as r:
                return r.read()
        except Exception as e:  # network hiccup: wait and retry
            last = e
            time.sleep(4 * (i + 1))
    raise last


def note(wd, line):
    with open(os.path.join(wd, "notes.txt"), "a", encoding="utf-8") as f:
        f.write(line + "\n")
    print("note:", line)


def data(wd):
    for name, url, required in FILES:
        try:
            open(os.path.join(wd, name), "wb").write(get(url))
            print("ok  ", name)
        except Exception as e:
            if required:
                sys.exit("could not download %s: %s" % (name, e))
            note(wd, "download skipped: %s (%s)" % (name, e))
    # Sleeper league rosters and users (public read-only API); skipped when no league is set
    try:
        if not LEAGUE: raise RuntimeError("no league set")
        ro = json.loads(get("https://api.sleeper.app/v1/league/%s/rosters" % LEAGUE))
        for r in ro:
            r.setdefault("league_id", LEAGUE)
        us = json.loads(get("https://api.sleeper.app/v1/league/%s/users" % LEAGUE))
        json.dump(ro, open(os.path.join(wd, "rosters.json"), "w"))
        json.dump(us, open(os.path.join(wd, "users.json"), "w"))
        print("ok   sleeper: %d rosters, %d users" % (len(ro), len(us)))
    except Exception as e:
        note(wd, "sleeper league not refreshed (%s)" % e)


def names(wd):
    p = os.path.join(wd, "unmatched.txt")
    ids = [x.strip() for x in open(p).read().split() if x.strip()] if os.path.exists(p) else []
    if not ids:
        print("no unknown ids")
        return
    allp = json.loads(get("https://api.sleeper.app/v1/players/nfl"))
    out = []
    for i in ids:
        q = allp.get(i) or {}
        nm = (q.get("full_name") or ("%s %s" % (q.get("first_name", ""), q.get("last_name", ""))).strip())
        out.append("%s|%s" % (i, nm or "NOT_FOUND"))
    with open(os.path.join(wd, "idmap.txt"), "a", encoding="utf-8") as f:
        f.write("\n".join(out) + "\n")
    print("names for %d new ids" % len(out))


if __name__ == "__main__":
    mode, wd = sys.argv[1], sys.argv[2]
    os.makedirs(wd, exist_ok=True)
    {"data": data, "names": names}[mode](wd)
