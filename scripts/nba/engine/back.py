"""When is an injured player really back? The injury report gives one date, and it is usually too early: over the first ten weeks of 2026-27 only
35 of 100 rotation players listed as out had played by that date. back(h, out) turns "due in h days, last played `out` days ago" into the chance that
he has played by day 0, 1, 2 ... It is a day-by-day (hazard) fit on 3,308 player days (331 absences, Oct 20 to Dec 27, 2026; players still out count
as still out). Trained only on earlier days, the middle date had 48 to 56 of 100 back, and the end of the range 58 to 66 of 100."""
import math
B = [-3.41748, 0.61307, -0.56654, -0.8054, 3.18792, -0.13507, -0.07216, 0.06425, -0.1581, -1.23554]
DAYS = 180
def back(h, out):
    h = max(0., float(h)); out = min(90., max(0., float(out))); lh = math.log1p(h); left = 1.; res = []
    for j in range(DAYS):
        u = j - h; la = math.log1p(max(u, 0.)); lb = math.log1p(max(-u, 0.)); due = 1. if u >= 0 else 0.
        z = sum(b * x for b, x in zip(B, (1., lh, la, lb, due, 1. if j == 0 else 0., lb * lh, la * lh, math.log1p(out + j), lh * due)))
        left *= 1. - 1. / (1. + math.exp(-z)); res.append(1. - left)
    return res
def day(c, q): return next((j for j, v in enumerate(c) if v >= q), None)      # the first day with at least this chance that he is back
