# Once a year: moving the site to a new season

Nothing breaks if this is late: the site keeps the last season's values until it is done.

## Football (August, before week 1)

1. Past games for the engine. Put these nflverse files in one folder: `players.csv`, `games.csv`, and for every season since 2012
   `w<year>.csv` (stats_player_week) and `snap<year>.csv` (snap_counts). Then: `python scripts/engine/make_past.py <folder> <season that just ended>`
2. Draft list: `scripts/engine/adp.json`. New `season`, dates, number of drafts and `players` in draft order (Fantasy Football
   Calculator, 2QB, 12 teams, late August). Free for commercial use with credit; the footer of the page links to it.
3. Move the year forward in: `scripts/fetch.py` (`SEASON`, and the names `w2026.csv`, `w2025.csv` and so on), `scripts/refresh.py`
   (every 2026 and 2025, and the date US daylight time ends), and in `site/index.html` the draft pick names (2027, 2028),
   the example league address and the two years in "No game stats for him".
4. Raise `VERSION` in `scripts/engine/run.py`, so that the first run may move every value.
5. Start a fresh `site/history.json`, so the new values do not look like huge moves.
6. `scripts/engine/weekly.json` (this week's projections) needs nothing: it was trained on 2011-2026 and reads the new season by itself.
7. Optional, once every few years: train again. Compare with the version before on seasons neither of them saw.

## Basketball (October, before opening night)

1. Put the SportsDataverse files `player_box_<season>.parquet` (since 2004) and `player_core_<season>.parquet` (last four) in one
   folder, then `python scripts/nba/engine/make_past.py <folder> <season that just ended, 2027 for 2026-27>`
2. Draft pick years in `site/nba.html` (2027, 2028).

The refresh finds the new basketball season by itself, and refuses to run until `past.json` ends one season before it.
