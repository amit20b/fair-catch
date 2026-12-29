"""When is an injured player really back? The injury report gives one date, and it is usually too early: over the first ten weeks of 2026-27 only
3 to 4 of 10 rotation players listed as out had played by that date.

curve() gives the chance that he is back on each of his team's coming game days. It blends two fits on this season's daily injury reports and
box scores (3,308 player days, 331 absences, Oct 20 to Dec 27, 2026; players still out count as still out):
- day by day: how far off the report's date is, and how long he has been out (DAY)
- game by game: the same date, what is hurt, how old the news is, how long the date has stood, and how fast rotation players came back after
  missing that many games in a row over the last nine seasons, 45,000 games (GAME, PRIOR)
Tested on players and on weeks it had not seen, days off by at most 30: the report's date misses by 8.5 days, the middle of our window by 6.6;
half were back by the middle and 2 in 3 by the end. Left out because they did not help: words in the news, surgery, how often the date moved,
minutes a game, learning from bench players too."""
import datetime, math
PRIOR = [-0.04852, -1.13397, 0.01605, -0.32768, 0.0509]
GAME = [-1.53513, 0.26576, -0.28818, -0.49317, 2.11437, -0.26508, -0.05137, -0.005, -0.59633, 0.13988, 0.75111, 1.22341, 0.03088, -0.32826, -0.81193, -0.4809, 0.00306, -0.24767, 0.02055, 0.16206]
DAY = [-3.41748, 0.61307, -0.56654, -0.8054, 3.18792, -0.13507, -0.07216, 0.06425, -0.1581, -1.23554]
LOG = math.log1p; dot = lambda b, x: b[0] + sum(p * q for p, q in zip(b[1:], x)); P = lambda z: 1 / (1 + math.exp(-z))
def due(h, d): u = d - h; return LOG(h), LOG(max(u, 0)), LOG(max(-u, 0)), float(u >= 0)
def curve(h, days, missed, last, part="", note=0, hold=0, gtd=False, rest=False):
    """h: days until the report's date. days: his team's coming games, as days from now. missed: games missed in a row. last: days since he last
    played (60 = not this season). part: what is hurt. note: age of the news in days. hold: days this very date has stood on the report.
    gtd: listed as a game-time call. rest: rest or injury management. Returns the chance that he has played by each of those games."""
    h = float(max(h, 0)); last = float(min(max(last, 0), 90)); byday = []; left = 1.
    kind = (part in ("Illness", "Personal", "Not Injury Related"), part in ("Hamstring", "Calf", "Groin", "Quadriceps", "Achilles"), part == "Knee", part == "Ankle", part == "Back")
    for d in range((days[-1] if days else 0) + 1):
        lh, la, lb, on = due(h, d); left *= 1 - P(dot(DAY, (lh, la, lb, on, float(d == 0), lb * lh, la * lh, LOG(last + d), lh * on))); byday.append(1 - left)
    left = 1.; res = []
    for j, d in enumerate(days):
        lh, la, lb, on = due(h, d); k = math.log(max(missed + j, 1)); prior = dot(PRIOR, (k, k * k, max(k - 2.3, 0), max(k - 3.2, 0)))
        left *= 1 - P(dot(GAME, (lh, la, lb, on, float(j == 0), lb * lh, la * lh, on * lh, float(gtd), float(gtd and d == 0), float(rest), *map(float, kind), LOG(min(max(note, 0), 60)), LOG(hold), prior)))
        res.append(.6 * (1 - left) + .4 * byday[d])
    return res
def window(c, days, today):      # 1 in 4 back, half back (the middle, used in every calculation), 6 in 10 back by the numbers (2 in 3 in the tests); None = not this season
    f = lambda q: next(((today + datetime.timedelta(days=d)).isoformat() for d, v in zip(days, c) if v >= q), None)
    return [f(.25), f(.5), f(.6)]
