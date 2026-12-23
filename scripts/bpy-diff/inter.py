"""Writes the outlines bpy's text objects are made of (src/lib/sandbox/bpy-letters.json), from the Inter the app ships
(@fontsource-variable/inter, SIL OFL 1.1; its license goes out as licenses-fonts.txt), and the same outlines as a
font for Blender (inter.otf here), so that npm run bpy-diff compares text letter for letter.

    python3 scripts/bpy-diff/inter.py     needs fonttools and brotli

Each character: how far it moves the next, and its closed outlines, as "L" or "C" and the way from the point before,
in units of 1/2048 em, for a point of the outline or a control point of a cubic curve. Inter draws a letter as strokes
that overlap: here they are joined, so that a bevel runs around the letter only. And it draws a curve in many short
pieces: here in as few as follow it, since text is as many faces as it has pieces.
"""
import json
import math
from pathlib import Path

from fontTools.fontBuilder import FontBuilder
from fontTools.pens.t2CharStringPen import T2CharStringPen
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont

ROOT = Path(__file__).resolve().parents[2]
FILES = ROOT / "node_modules/@fontsource-variable/inter/files"
# Latin (ASCII, Latin-1, Latin Extended-A) and the punctuation and signs written with it
CHARS = [*range(0x20, 0x7F), *range(0xA0, 0x180), *map(ord, "–—‘’‚“”„•…′″‹›€™↑↓−")]
# Blender scales a font by its box; ours is scaled so that a capital is as tall as in Blender's own font (text.ts)
ASCENT, DESCENT = 1748, -437
# How far a joined curve may be from the font's, in units, and how much of a turn it may take
OFF = 1
TURN = math.radians(95)


def pieces(glyph, glyphs):
    """The glyph's outlines as (start, control, end); the control of a straight one is halfway"""
    points, ends, on = glyph.getCoordinates(glyphs)
    first = 0
    for end in ends:
        ring = []
        loop = [(x, y, f & 1) for (x, y), f in zip(points, on)][first : end + 1]
        for i, p in enumerate(loop):
            ring.append(p)
            q = loop[(i + 1) % len(loop)]
            if not p[2] and not q[2]:
                ring.append(((p[0] + q[0]) / 2, (p[1] + q[1]) / 2, 1))
        while not ring[0][2]:
            ring.append(ring.pop(0))
        first = end + 1
        i = 0
        while i < len(ring):
            a, b = ring[i], ring[(i + 1) % len(ring)]
            if b[2]:
                yield (a[:2], None, b[:2])
                i += 1
            else:
                yield (a[:2], b[:2], ring[(i + 2) % len(ring)][:2])
                i += 2


def point(s, t):
    a, c, b = s
    if c is None:
        return (a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t)
    u = 1 - t
    return tuple(u * u * a[k] + 2 * u * t * c[k] + t * t * b[k] for k in (0, 1))


def cut(s, t0, t1):
    a, c, b = s
    p, q = point(s, t0) if t0 else a, point(s, t1) if t1 < 1 else b
    if c is None:
        return (p, None, q)
    return (p, tuple((1 - t0) * (1 - t1) * a[k] + (t0 * (1 - t1) + t1 * (1 - t0)) * c[k] + t0 * t1 * b[k] for k in (0, 1)), q)


def beside(s, r):
    """Whether the boxes around two pieces meet"""
    return all(min(p[k] for p in s if p) <= max(p[k] for p in r if p) and min(p[k] for p in r if p) <= max(p[k] for p in s if p) for k in (0, 1))


def crossings(s, r):
    """Where one piece meets another, as parameters of the first"""
    if s[1] is None and r[1] is None:
        d = [s[2][k] - s[0][k] for k in (0, 1)]
        e = [r[2][k] - r[0][k] for k in (0, 1)]
        f = [r[0][k] - s[0][k] for k in (0, 1)]
        across = d[0] * e[1] - d[1] * e[0]
        l = math.hypot(*d)
        if abs(across) > 1e-6 * l * math.hypot(*e):
            t, u = (f[0] * e[1] - f[1] * e[0]) / across, (f[0] * d[1] - f[1] * d[0]) / across
            return [t] if -1e-6 <= u <= 1 + 1e-6 else []
        # Pieces along one line meet at each other's ends only
        return [sum((p[k] - s[0][k]) * d[k] for k in (0, 1)) / (l * l) for p in (r[0], r[2])] if abs(f[0] * d[1] - f[1] * d[0]) < 0.01 * l else []
    if r[1] is None:
        # A curve and a line: where the curve's distance from the line is 0
        d = [r[2][k] - r[0][k] for k in (0, 1)]
        away = [(p[0] - r[0][0]) * d[1] - (p[1] - r[0][1]) * d[0] for p in s]
        ts = roots(away[0] - 2 * away[1] + away[2], 2 * (away[1] - away[0]), away[0])
        along = lambda p: sum((p[k] - r[0][k]) * d[k] for k in (0, 1)) / (d[0] ** 2 + d[1] ** 2)
        return [t for t in ts if -1e-6 <= along(point(s, t)) <= 1 + 1e-6]
    if s[1] is None:
        d = [s[2][k] - s[0][k] for k in (0, 1)]
        return [sum((point(r, u)[k] - s[0][k]) * d[k] for k in (0, 1)) / (d[0] ** 2 + d[1] ** 2) for u in crossings(r, s) if -1e-6 <= u <= 1 + 1e-6]
    # Two curves: as many short lines, then nearer
    found = []
    n = 24
    for i in range(n):
        for j in range(n):
            t, u = i / n, j / n
            p, q = (point(s, t), None, point(s, t + 1 / n)), (point(r, u), None, point(r, u + 1 / n))
            if any(max(p[0][k], p[2][k]) < min(q[0][k], q[2][k]) or max(q[0][k], q[2][k]) < min(p[0][k], p[2][k]) for k in (0, 1)):
                continue
            for v in crossings(p, q):
                if -1e-6 <= v <= 1 + 1e-6:
                    found.append(t + v / n)
    return found


def roots(a, b, c):
    if abs(a) < 1e-9 * (abs(b) + abs(c)):
        return [-c / b] if b else []
    d = b * b - 4 * a * c
    return [(-b + s * math.sqrt(d)) / (2 * a) for s in (1, -1)] if d > 0 else []


def winding(p, all_pieces):
    """How many times the outlines run around a point: what crosses the line from it to the right"""
    n = 0
    for a, c, b in all_pieces:
        if c is None:
            ts = [(p[1] - a[1]) / (b[1] - a[1])] if (a[1] > p[1]) != (b[1] > p[1]) else []
        else:
            ts = [t for t in roots(a[1] - 2 * c[1] + b[1], 2 * (c[1] - a[1]), a[1] - p[1]) if 0 <= t < 1]
        for t in ts:
            if point((a, c, b), t)[0] > p[0]:
                up = b[1] - a[1] if c is None else 2 * (1 - t) * (c[1] - a[1]) + 2 * t * (b[1] - c[1])
                n += 1 if up > 0 else -1
    return n


def outlines(glyph, glyphs):
    """The outlines of the joined shape: the parts of the pieces with the shape on one side only"""
    all_pieces = list(pieces(glyph, glyphs))
    kept = {}
    for i, s in enumerate(all_pieces):
        cuts = {0.0, 1.0}
        for j, r in enumerate(all_pieces):
            if i != j and beside(s, r):
                cuts |= {t for t in crossings(s, r) if 1e-3 < t < 1 - 1e-3}
        ts = sorted(cuts)
        for t0, t1 in zip(ts, ts[1:]):
            part = cut(s, t0, t1)
            m, d = point(part, 0.5), (point(part, 0.51)[0] - point(part, 0.49)[0], point(part, 0.51)[1] - point(part, 0.49)[1])
            l = math.hypot(*d)
            if l < 1e-9:
                continue
            n = (-d[1] / l * 1e-4, d[0] / l * 1e-4)
            if bool(winding((m[0] + n[0], m[1] + n[1]), all_pieces)) != bool(winding((m[0] - n[0], m[1] - n[1]), all_pieces)):
                whole = lambda p: p and (round(p[0]), round(p[1]))
                a, c, b = map(whole, part)
                if a != b:
                    kept[a, c, b] = True
    loops = []
    left = list(kept)
    while left:
        loop = [left.pop(0)]
        while loop[-1][2] != loop[0][0]:
            here = loop[-1][2]
            i = min(range(len(left)), key=lambda k: math.dist(left[k][0], here), default=None)
            if i is None or math.dist(left[i][0], here) > 3:
                raise ValueError(f"open outline at {here}")
            loop.append((here, *left.pop(i)[1:]))
        loops.append(loop)
    return [fewer(l) for l in loops]


def unit(a, b):
    l = math.dist(a, b)
    return ((b[0] - a[0]) / l, (b[1] - a[1]) / l)


def turn(u, v):
    return abs(math.atan2(u[0] * v[1] - u[1] * v[0], u[0] * v[0] + u[1] * v[1]))


def into(s):
    return unit(s[0], s[1] or s[2])


def out_of(s):
    return unit(s[1] or s[0], s[2])


def fewer(loop):
    """The outline as (start, controls, end), straight ones in one line joined, and its curves in the fewest cubics near enough"""
    corner = [loop[i - 1][1] is None or s[1] is None or turn(out_of(loop[i - 1]), into(s)) > 0.02 for i, s in enumerate(loop)]
    # A round outline starts where it is level or upright, as a designer's curve would
    start = corner.index(True) if True in corner else min(range(len(loop)), key=lambda i: min(map(abs, into(loop[i]))))
    loop, corner = loop[start:] + loop[:start], corner[start:] + corner[:start]
    # Per piece: how many cubics reach its end at best, how far off they are, and the last of them
    best = [(0, 0, None, None)]
    for j in range(1, len(loop) + 1):
        ways = []
        for i in reversed(range(j)):
            run = loop[i:j]
            if any(corner[i + 1 : j]) or (len(run) > 1 and sum(turn(into(s), out_of(s)) for s in run) > TURN):
                break
            off, piece = cubic(run)
            if len(run) == 1 or off <= OFF:
                ways.append((best[i][0] + 1, best[i][1] + off, i, piece))
        best.append(min(ways, key=lambda w: w[:2]))
    found = []
    j = len(loop)
    while j:
        _, _, j, piece = best[j]
        found.insert(0, piece)
    return straightened(found)


def cubic(run):
    """The cubic that leaves and arrives as a run of quadratics does and is nearest to it, and how far off it is"""
    a, c, b = run[0]
    if len(run) == 1:
        return 0, (a, c and [tuple(p[k] + (c[k] - p[k]) * 2 / 3 for k in (0, 1)) for p in (a, b)], b)
    b = run[-1][2]
    points = [point(s, i / 8) for s in run for i in range(8)] + [b]
    far = [0]
    for p, q in zip(points, points[1:]):
        far.append(far[-1] + math.dist(p, q))
    ts = [f / far[-1] for f in far]
    u, v = into(run[0]), tuple(-x for x in out_of(run[-1]))
    off, controls = math.inf, None
    for _ in range(12):
        # The two lengths of the handles with the least squares, then the places on the curve nearest to the points
        uu = uv = vv = pu = pv = 0
        for p, t in zip(points, ts):
            w = 1 - t
            m, n = 3 * w * w * t, 3 * w * t * t
            rest = [p[k] - a[k] * (w**3 + m) - b[k] * (n + t**3) for k in (0, 1)]
            uu, uv, vv = uu + m * m, uv + m * n * (u[0] * v[0] + u[1] * v[1]), vv + n * n
            pu, pv = pu + m * (u[0] * rest[0] + u[1] * rest[1]), pv + n * (v[0] * rest[0] + v[1] * rest[1])
        d = uu * vv - uv * uv
        if d < 1e-9:
            break
        l, m = (pu * vv - pv * uv) / d, (pv * uu - pu * uv) / d
        if l <= 0 or m <= 0:
            break
        c = [tuple(a[k] + u[k] * l for k in (0, 1)), tuple(b[k] + v[k] * m for k in (0, 1))]
        curve = (a, *c, b)
        worst = max(math.dist(p, on_cubic(curve, t)[0]) for p, t in zip(points, ts))
        if worst < off:
            off, controls = worst, c
        for i, p in enumerate(points[1:-1], 1):
            q, along = on_cubic(curve, ts[i])
            ts[i] = min(1, max(0, ts[i] - sum((q[k] - p[k]) * along[k] for k in (0, 1)) / sum(x * x for x in along)))
    return off, (a, controls, b)


def on_cubic(p, t):
    """The point there and the way the curve goes"""
    u = 1 - t
    return (
        tuple(u**3 * p[0][k] + 3 * u * u * t * p[1][k] + 3 * u * t * t * p[2][k] + t**3 * p[3][k] for k in (0, 1)),
        tuple(3 * u * u * (p[1][k] - p[0][k]) + 6 * u * t * (p[2][k] - p[1][k]) + 3 * t * t * (p[3][k] - p[2][k]) for k in (0, 1)),
    )


def straightened(loop):
    """In whole units, without the points a straight line passes through"""
    whole = lambda p: (round(p[0]), round(p[1]))
    loop = [(whole(a), c and [whole(p) for p in c], whole(b)) for a, c, b in loop]
    for i in reversed(range(len(loop))):
        (a, c, p), (_, d, b) = loop[i - 1], loop[i]
        if len(loop) > 2 and not c and not d and abs((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])) < 1e-6 * math.dist(a, b) and math.dist(a, p) + math.dist(p, b) < math.dist(a, b) + 1e-6:
            loop[i - 1] = (a, None, b)
            loop.pop(i)
    return loop


def text(loop):
    out, x, y = "", 0, 0
    for a, controls, _ in loop:
        for kind, (px, py) in [("L", a), *(("C", c) for c in controls or [])]:
            out += f"{kind}{px - x},{py - y}".replace(",-", "-")
            x, y = px, py
    return out


def main():
    fonts = [instantiateVariableFont(TTFont(FILES / f"inter-{part}-wght-normal.woff2"), {"wght": 400}) for part in ("latin", "latin-ext")]
    table, drawn, widths = {}, {}, {}
    for code in CHARS:
        font = next((f for f in fonts if code in f.getBestCmap()), None)
        if font is None:
            continue
        name = font.getBestCmap()[code]
        glyph = font["glyf"][name]
        loops = outlines(glyph, font["glyf"]) if glyph.numberOfContours else []
        own = f"u{code:04X}"
        widths[own] = (font["hmtx"][name][0], min((s[0][0] for loop in loops for s in loop), default=0))
        table[chr(code)] = [widths[own][0], *map(text, loops)]
        pen = T2CharStringPen(widths[own][0], None)
        for loop in loops:
            pen.moveTo(loop[0][0])
            for _, controls, end in loop:
                pen.curveTo(*controls, end) if controls else pen.lineTo(end)
            pen.closePath()
        drawn[own] = pen.getCharString()
    (ROOT / "src/lib/sandbox/bpy-letters.json").write_text(json.dumps(table, ensure_ascii=False, separators=(",", ":")) + "\n")

    empty = T2CharStringPen(1024, None)
    build = FontBuilder(2048, isTTF=False)
    build.setupGlyphOrder([".notdef", *drawn])
    build.setupCharacterMap({int(n[1:], 16): n for n in drawn})
    build.setupCFF("InterOutlines", {}, {".notdef": empty.getCharString(), **drawn}, {})
    build.setupHorizontalMetrics({".notdef": (1024, 0), **widths})
    build.setupHorizontalHeader(ascent=ASCENT, descent=DESCENT)
    build.setupNameTable({
        "familyName": "Inter outlines",
        "styleName": "Regular",
        "copyright": "Copyright 2016 The Inter Project Authors (https://github.com/rsms/inter)",
        "licenseDescription": "This Font Software is licensed under the SIL Open Font License, Version 1.1.",
        "licenseInfoURL": "https://openfontlicense.org",
    })
    build.setupPost(keepGlyphNames=False)
    build.font.recalcBBoxes = False
    build.font.recalcTimestamp = False
    build.font["head"].created = build.font["head"].modified = 3500000000
    build.font["head"].xMin, build.font["head"].xMax = 0, 2048
    build.font["head"].yMin, build.font["head"].yMax = DESCENT, ASCENT
    build.font.save(Path(__file__).with_name("inter.otf"))
    print(f"{len(table)} characters")


main()
