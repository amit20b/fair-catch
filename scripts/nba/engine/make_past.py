"""Once a year, after the season: each player's averages in the last three seasons, so the refresh needs only this season.

  python scripts/nba/engine/make_past.py <folder> <last finished season, like 2026>
The folder holds SportsDataverse files: player_box_<season>.parquet (espn_nba_player_boxscores) for all the seasons since 2004, and
player_core_<season>.parquet (espn_nba_player_core) for the last few (draft pick and height).
Needs pandas and pyarrow; everything else in this folder is plain Python."""
import json, os, sys
import pandas as pd
from engine import ST
LEN = {2012: 66, 2020: 70, 2021: 72}
NM = dict(minutes="min", points="pts", rebounds="reb", assists="ast", steals="stl", blocks="blk", turnovers="to", three_point_field_goals_made="tpm", field_goals_made="fgm", field_goals_attempted="fga", free_throws_made="ftm", free_throws_attempted="fta")
def main(d, last):
    out = {}
    for y in range(2004, last + 1):
        b = pd.read_parquet(os.path.join(d, "player_box_%d.parquet" % y)); b = b[b.season_type == 2].rename(columns=NM)
        t = b.groupby("team_id").game_id.nunique(); b = b[b.team_id.isin(t[t > 5].index)].drop_duplicates(["game_id", "athlete_id"])
        for c in list(NM.values()): b[c] = pd.to_numeric(b[c], errors="coerce").fillna(0.)
        b = b[(b["min"] > 0) & (pd.to_numeric(b.athlete_id, errors="coerce") > 0)].sort_values("game_date"); n = sum((b[c] >= 10).astype(int) for c in ("pts", "reb", "ast", "stl", "blk"))
        b["dd"], b["td"] = (n >= 2).astype(float), (n >= 3).astype(float); b["fp"] = b.pts + 1.2 * b.reb + 1.5 * b.ast + 3 * b.stl + 3 * b.blk - b.to
        for i, x in b.groupby(b.athlete_id.astype(int)):
            p = out.setdefault(i, {"first": y, "s": {}})
            m = float(x.fp.mean()); p["n"] = p.get("n", 0) + len(x); p.setdefault("sh", {})[y] = min(1, len(x) / LEN.get(y, 82))
            if len(x) >= 25: p["best"] = round(max(p.get("best", 0), m), 3)
            if y == last: z = x.tail(20); p["end"] = [round(float(z["min"].mean()), 3), round(float(z.fp.mean()), 3)]
            if y > last - 3: p["s"][str(y)] = [round(len(x) / LEN.get(y, 82) * 82, 2), [round(float(v), 4) for v in x[ST + ["min", "fp"]].mean()], len(x)]; p["was"] = int(x.team_id.iloc[-1]); p["wy"] = y
    out = {i: p for i, p in out.items() if p["s"]}
    for y in range(last - 3, last + 1):
        f = os.path.join(d, "player_core_%d.parquet" % y)
        if not os.path.exists(f): continue
        for r in pd.read_parquet(f).to_dict("records"):
            p = out.get(int(r["athlete_id"]))
            if p: p["pick"] = int(r["draft_selection"]) if r["draft_selection"] == r["draft_selection"] and r["draft_selection"] else 0; p["ht"] = float(r["height"]) if r["height"] == r["height"] and r["height"] else 0; p["dob"] = (r["date_of_birth"] or "")[:10]; p["pos"] = r["position_abbreviation"] or ""
    for p in out.values(): sh = p.pop("sh"); yy = range(max(p["first"], last - 3), last + 1); p["dur"] = round(sum(sh.get(y, 0) for y in yy) / len(yy), 3)
    json.dump({"season": last, "players": out}, open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "past.json"), "w"), separators=(",", ":")); print(len(out), "players kept")
if __name__ == "__main__": main(sys.argv[1], int(sys.argv[2]))
