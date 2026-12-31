import math
import statistics
from typing import NamedTuple

# How a dataset's lines are outlined and cut for OCR: as rectangles, or along the line's
# own centre.
BOX, NOODLE = 'box', 'noodle'
SHAPES = (BOX, NOODLE)

SAMPLES = 64
# An outline is drawn through every fourth sample, few enough corners to move by hand.
OUTLINE_STEP = 4
MAX_DEGREE = 5
# A centre that strays less than this from a straight line, in line heights, is one.
MIN_BEND = 0.1
# Shorter than this many heights, an outline does not say where its middle runs.
MIN_LENGTH = 3
# An outline that hugs its letters is as high as its taller parts, so none is cut off.
TALL_PART = 0.8
# Pieces of one row may lie over each other by this much of the shorter one's length.
MAX_LAP = 0.2


class Centre(NamedTuple):
    """The middle of a bent line from its first word to its last, and how high the line is."""
    points: list[tuple[float, float]]
    height: float


def hull(points: list) -> list:
    """Convex hull, by Andrew's monotone chain."""
    ordered = sorted({(float(x), float(y)) for x, y in points})
    if len(ordered) < 3:
        return ordered

    def cross(o, a, b):
        return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])

    lower, upper = [], []
    for point in ordered:
        while len(lower) >= 2 and cross(lower[-2], lower[-1], point) <= 0:
            lower.pop()
        lower.append(point)
    for point in reversed(ordered):
        while len(upper) >= 2 and cross(upper[-2], upper[-1], point) <= 0:
            upper.pop()
        upper.append(point)
    return lower[:-1] + upper[:-1]


def _axis(poly: list) -> tuple[float, float]:
    """The direction a line reads in, taken from its two farthest corners."""
    corners = hull(poly)
    a, b = max(((p, q) for i, p in enumerate(corners) for q in corners[i + 1:]), key=lambda pair: math.dist(*pair))
    length = math.dist(a, b) or 1.0
    ux, uy = (b[0] - a[0]) / length, (b[1] - a[1]) / length
    return (-ux, -uy) if (ux if abs(ux) > abs(uy) else uy) < 0 else (ux, uy)


def _crossings(ring: list, at: float) -> list[float]:
    """Where the outline, laid along x, is met at one place along it."""
    met = []
    for (x0, y0), (x1, y1) in zip(ring, ring[1:] + ring[:1]):
        if min(x0, x1) <= at < max(x0, x1):
            met.append(y0 + (y1 - y0) * (at - x0) / (x1 - x0))
    return met


def _fit(xs: list[float], ys: list[float], degree: int) -> list[float]:
    """Least squares polynomial, lowest power first."""
    n = degree + 1
    rows = [[sum(x ** (i + j) for x in xs) for j in range(n)] + [sum(y * x ** i for x, y in zip(xs, ys))]
            for i in range(n)]
    for i in range(n):
        pivot = max(range(i, n), key=lambda r: abs(rows[r][i]))
        rows[i], rows[pivot] = rows[pivot], rows[i]
        for r in range(i + 1, n):
            factor = rows[r][i] / rows[i][i]
            rows[r] = [a - factor * b for a, b in zip(rows[r], rows[i])]
    solved = [0.0] * n
    for i in reversed(range(n)):
        solved[i] = (rows[i][n] - sum(rows[i][j] * solved[j] for j in range(i + 1, n))) / rows[i][i]
    return solved


def _middle(poly: list) -> tuple[list[tuple[float, float]], float] | None:
    """The smooth middle of any outline and its height; None where the outline is too short
    or too small to say."""
    if len(hull(poly)) < 3:
        return None
    ux, uy = _axis(poly)
    ring = [(x * ux + y * uy, y * ux - x * uy) for x, y in poly]
    first, last = min(x for x, _ in ring), max(x for x, _ in ring)
    span = last - first
    if span <= 0:
        return None
    sampled = []
    for i in range(SAMPLES):
        x = first + span * (i + 0.5) / SAMPLES
        met = _crossings(ring, x)
        if len(met) >= 2 and max(met) > min(met):
            sampled.append((x, (min(met) + max(met)) / 2, max(met) - min(met)))
    if len(sampled) < SAMPLES / 2:
        return None
    thick = statistics.median(t for *_, t in sampled)
    if span < MIN_LENGTH * thick:
        return None
    # A slanted end runs from one corner to the other; the line ends midway between them.
    full = [x for x, _, t in sampled if t >= 0.5 * thick]
    step = span / SAMPLES / 2
    first, last = full[0] - step, full[-1] + step
    span = last - first
    # Where the outline closes it is thinner, and its middle is the corner's, not the line's.
    body = [(x, y) for x, y, t in sampled if t >= 0.7 * thick]
    degree = min(MAX_DEGREE, 1 + int(span / (4 * thick)), len(body) - 1)
    half = span / 2
    place = [(x - first - half) / half for x, _ in body]
    curve = _fit(place, [y for _, y in body], degree)

    def height_at(s: float) -> float:
        # Beyond the last sample the curve goes on straight: a polynomial swings off there.
        inside = min(max(s, place[0]), place[-1])
        slope = sum(k * c * inside ** (k - 1) for k, c in enumerate(curve) if k)
        return sum(c * inside ** k for k, c in enumerate(curve)) + slope * (s - inside)

    level = []
    for i in range(SAMPLES + 1):
        s = 2 * i / SAMPLES - 1
        level.append((first + half + s * half, height_at(s)))
    slopes = [math.hypot(1, (b[1] - a[1]) / (b[0] - a[0])) for a, b in zip(level, level[1:])]
    tall = sorted(t for *_, t in sampled)[int(TALL_PART * (len(sampled) - 1))]
    return [(x * ux - y * uy, x * uy + y * ux) for x, y in level], tall / statistics.median(slopes)


def centre(poly: list) -> Centre | None:
    """The centre line a bent outline is cut along. None for a straight line, which a
    rectangle cuts as well."""
    found = _middle(poly)
    if found is None:
        return None
    points, height = found
    (x0, y0), (x1, y1) = points[0], points[-1]
    chord = math.dist(points[0], points[-1]) or 1.0
    bend = max(abs((x - x0) * (y1 - y0) - (y - y0) * (x1 - x0)) / chord for x, y in points)
    return Centre(points, height) if bend > MIN_BEND * height else None


def edges(line: Centre, reach: float) -> list[tuple[tuple[float, float], tuple[float, float]]]:
    """The points `reach` line heights above and below each point of the centre."""
    points = line.points
    out = []
    for i, (x, y) in enumerate(points):
        (ax, ay), (bx, by) = points[max(i - 1, 0)], points[min(i + 1, len(points) - 1)]
        length = math.hypot(bx - ax, by - ay) or 1.0
        nx, ny = -(by - ay) / length * reach * line.height, (bx - ax) / length * reach * line.height
        out.append(((x - nx, y - ny), (x + nx, y + ny)))
    return out


def outline(line: Centre) -> list[list[float]]:
    """The noodle round a centre line, at its even height."""
    pairs = edges(line, 0.5)[::OUTLINE_STEP]
    return [list(above) for above, _ in pairs] + [list(below) for _, below in reversed(pairs)]


def of_job(conn, job_id: str) -> bool:
    """Whether a dataset outlines and cuts its lines as noodles."""
    row = conn.execute('SELECT line_shape FROM jobs WHERE id = ?', (job_id,)).fetchone()
    return row is not None and row['line_shape'] == NOODLE


def _same_row(left: list, right: list) -> bool:
    """Whether the two pieces, each going on the way it runs, meet between them."""
    span = [(min(x for x, _ in p), max(x for x, _ in p)) for p in (left, right)]
    lap = span[0][1] - span[1][0]
    if lap > MAX_LAP * min(b - a for a, b in span):
        return False
    half_gap = max(0.0, -lap / 2)
    ends = []
    for poly, end, inner in ((left, -1, -6), (right, 0, 5)):
        found = _middle(poly)
        if found is None:
            ys = [y for _, y in poly]
            ends.append(((min(ys) + max(ys)) / 2, max(ys) - min(ys)))
            continue
        points, height = found
        (x, y), (back_x, back_y) = points[end], points[inner]
        slope = (y - back_y) / (x - back_x) if x != back_x else 0.0
        ends.append((y + slope * (half_gap if end else -half_gap), height))
    return abs(ends[0][0] - ends[1][0]) < 0.5 * min(ends[0][1], ends[1][1])


def _whole(pieces: list) -> list:
    if len(pieces) == 1:
        return pieces[0]
    if all(len(p) == 4 for p in pieces):
        return [list(pieces[0][0]), list(pieces[-1][1]), list(pieces[-1][2]), list(pieces[0][3])]
    above, below = [], []
    for poly in pieces:
        found = _middle(poly)
        half = [(list(a), list(b)) for a, b in edges(Centre(*found), 0.5)[::OUTLINE_STEP]] if found else [
            (list(poly[0]), list(poly[-1])), (list(poly[len(poly) // 2 - 1]), list(poly[len(poly) // 2]))]
        above += [a for a, _ in half]
        below += [b for _, b in half]
    return above + below[::-1]


def joined(polys: list) -> list:
    """The lines of one element, with the pieces a detector left of one row made one. Bent
    lines reach into each other's height, so a piece belongs to a row only where it starts
    beside the row's end."""
    rows: list[list] = []
    for poly in sorted(polys, key=lambda p: min(x for x, _ in p)):
        row = next((r for r in rows if _same_row(r[-1], poly)), None)
        if row is None:
            rows.append([poly])
        else:
            row.append(poly)
    return [_whole(row) for row in rows]
