# Refreshes src/lib/bpy/bevel-corners.json from Blender: what shapes a bevel's corner where three or more beveled edges
# meet. Run: Blender -b --factory-startup --python scripts/bpy-diff/bevel-corners.py
#
# A corner has as many sectors as beveled edges, each with a bound vertex and half of the two borders beside it; a point is
# p steps from the bound vertex towards the next one and q towards the one before.
# - box, by the number of segments: a corner like a box's. The points of one sector (the others follow by turning it), row
#   by row for p and q from 1 to half the segments, in the corner's own axes: its center is 0, the bound vertices are at 1.
# - Any other corner is a subdivided surface (`patch` below, as subdivided in bevel-corner.ts does it):
#   - round (profile 0.5) and square (profile 0, borders straight in to a corner and out), by the number of segments: how
#     far from the beveled vertex to the mean of the bound vertices the middle point starts.
#   - middle: 1 over how much less than 1/8 the middle point's weight is, for M beveled edges: a sum of M^2, 1, M^-2, ...
import json
import math
import os
import random

import bmesh
import numpy as np
from mathutils import Vector
from mathutils.geometry import intersect_line_line

BOX = [(-1, -1, -1), (1, -1, -1), (1, 1, -1), (-1, 1, -1), (-1, -1, 1), (1, -1, 1), (1, 1, 1), (-1, 1, 1)]
BOX_FACES = [(0, 3, 2, 1), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)]


def sectors(points, faces, n, corner, offset, profile=0.5):
    """The points of each sector at a corner of the solid after a bevel of its edges there with n segments, by (p, q)"""
    bm = bmesh.new()
    vs = [bm.verts.new(p) for p in points]
    for f in faces:
        bm.faces.new([vs[i] for i in f])
    bm.normal_update()
    edges = list(vs[corner].link_edges)
    bmesh.ops.bevel(bm, geom=edges, offset=offset, segments=n, affect="EDGES", profile=profile)
    # No other vertex is beveled but the edges' other ends, which are far
    near = {v for v in bm.verts if (v.co - Vector(points[corner])).length < 1.2}
    patch = [f for f in bm.faces if all(v in near for v in f.verts)]
    sides = {(f.verts[i - 1], f.verts[i]) for f in patch for i in range(len(f.verts))}
    after = {a: b for a, b in sides if (b, a) not in sides}
    loop = [next(v for v in after if any(sum(x in near for x in f.verts) == 1 for f in v.link_faces))]
    while after[loop[-1]] is not loop[0]:
        loop.append(after[loop[-1]])
    half = n // 2
    out = []
    for k in range(len(edges)):
        grid = {(p, 0): loop[(k * n + p) % len(loop)] for p in range(n + 1)}
        grid.update({(0, q): loop[k * n - q] for q in range(1, half + 1)})
        for p in range(1, half + 1):
            for q in range(1, half + 1):
                three = {grid[p - 1, q - 1], grid[p, q - 1], grid[p - 1, q]}
                face = next(f for f in grid[p, q - 1].link_faces if three < set(f.verts))
                grid[p, q] = next(v for v in face.verts if v not in three)
        out.append({at: np.array(v.co, dtype=float) for at, v in grid.items()})
    return out


def cone(tips):
    """A solid with its beveled corner at 0 and an edge from there to each tip"""
    m = len(tips)
    faces = [(0, 1 + i, 1 + (i + 1) % m) for i in range(m)] + [(1 + (i + 1) % m, 1 + i, m + 1) for i in range(m)]
    return [Vector((0, 0, 0)), *tips, Vector((0, 0, -9))], faces


def skewed(rng, m):
    turns = [(i + rng.uniform(-0.25, 0.25)) * math.tau / m for i in range(m)]
    a, b = rng.uniform(0.8, 2.2), rng.uniform(0.8, 2.2)
    return cone([Vector((a * math.cos(t), b * math.sin(t), -1)) * rng.uniform(2.5, 4) for t in turns])


def flat(m):
    """With three edges, one too flat to be like a box's"""
    return cone([Vector((math.cos(i * math.tau / m), math.sin(i * math.tau / m), -0.3)) * 4 for i in range(m)])


def mean(points):
    return sum(points) / len(points)


def arc(s, m, e, n):
    turns = [math.pi / 2 * j / n for j in range(n + 1)]
    return [m + (1 - math.sin(t)) * (s - m) + (1 - math.cos(t)) * (e - m) for t in turns]


def legs(s, m, e, n):
    at = lambda j: j / (n // 2 + math.sqrt(0.5)) if n % 2 else j / (n / 2)
    return [s + at(j) * (e - m) if 2 * j <= n else e + at(n - j) * (s - m) for j in range(n + 1)]


def place(border, fine, p):
    """Where the pth point of a border falls among the points of the finer one, by length"""
    a, b = (np.cumsum([0] + [np.linalg.norm(y - x) for x, y in zip(line, line[1:])]) for line in (border, fine))
    return float(np.interp(a[p] / a[-1] * b[-1], b, range(len(b))))


def patch(border, center, m, own, n, start):
    """The point (p, q) of sector 0 of the surface inside the borders, by a function"""
    fine = max(4, 2 ** math.ceil(math.log2(n)))
    lines = {size: [border(k, size) for k in range(m)] for size in (2 ** i for i in range(1, 5))}

    def level(size, inside):
        used = [list(line) for line in lines[size]]
        if 2 < size < fine:
            for k in range(m):
                for i in range(size // 2 + 1, size):
                    used[k][i] = used[k][i] + (center(k) - used[k][i]) * math.sin(math.pi / 4 / size) ** 2 / 2

        def point(k, p, q):
            if q == 0:
                return used[k % m][p]
            if p == 0:
                return used[(k - 1) % m][size - q]
            if 2 * p > size:
                return point(k + 1, q, size - p)
            if 2 * q > size or (2 * q == size and 2 * p < size):
                return point(k - 1, size - q, p)
            return inside[k % m, p, q]

        def bend(k, i):
            line = lines[size][k % m]
            return line[i - 1] - 2 * used[k % m][i] + line[i + 1] if 0 < i < size else 0 * line[0]

        return point, bend

    size, (point, bend) = 2, level(2, {(k, 1, 1): start for k in range(m)})
    while True:
        half = size // 2
        at = lambda p, q: mean([point(k, p, q) for k in range(m)])
        middle = 9 * own * at(half, half) + (0.75 - 6 * own) * at(half, half - 1) + (0.25 - 3 * own) * at(half - 1, half - 1)
        if size == 2:
            middle = middle - (0.125 - own) * mean([bend(k, 1) for k in range(m)])
        if size == fine:
            break
        size *= 2
        inside = {}
        for k in range(m):
            for p in range(1, size // 2 + 1):
                for q in range(1, size // 2):
                    # Catmull-Clark: the weights of the points around are a product of those along each side
                    ways = [[(i // 2 + d, w) for d, w in (((0, 1 / 2), (1, 1 / 2)) if i % 2 else ((-1, 1 / 8), (0, 3 / 4), (1, 1 / 8)))] for i in (p, q)]
                    new = sum(point(k, i, j) * w * v for i, w in ways[0] for j, v in ways[1])
                    for border_, x, row in ((k, p, q), (k - 1, size - q, p), (k + 1, q, size - p)):
                        for i in range(1, size // 2):
                            if row <= 2 and abs(x - 2 * i) <= 2:
                                new = new - bend(border_, i) * (6, 4, 1)[abs(x - 2 * i)] / 96 / (1, 4)[row - 1]
                    inside[k, p, q] = new
            inside[k, size // 2, size // 2] = middle
        point, bend = level(size, inside)
    if n == fine:
        return lambda p, q: point(0, p, q)
    places = [[place(border(k, n), lines[fine][k], j) for j in range(n + 1)] for k in (0, m - 1)]

    def between(p, q):
        x, y = (fine / 2, fine / 2) if 2 * p == n == 2 * q else (places[0][p], fine - places[1][n - q])
        i, j = int(x), int(y)
        return sum((1 - abs(x - a)) * (1 - abs(y - b)) * point(0, a, b) for a in (i, i + 1) for b in (j, j + 1) if abs(x - a) < 1 and abs(y - b) < 1)

    return between


table = {"box": {}}
for n in range(2, 13):
    third = next(t for t in sectors(BOX, BOX_FACES, n, 6, 0.4) if t[0, 0][0] > max(t[0, 0][1:]))
    inner = [(p, q) for p in range(1, n // 2 + 1) for q in range(1, n // 2 + 1)]
    table["box"][n] = [round((float(c) - 0.6) / 0.4, 6) for at in inner for c in third[at]]

# The middle point's weight, from the middle point of two segments: with profile 0 its own share, which M = 4 gives as
# 9/16, does not depend on M
weights = {}
rng = random.Random(1)
for m in [4, *range(3, 17), 20, 24, 32, 48, 64]:
    s = sectors(*flat(m), 2, 0, 0.1 if m < 17 else 0.03, 0.0)
    a, b = mean([x[0, 0] for x in s]), mean([x[1, 0] for x in s])
    if not weights:
        start = float((s[0][1, 1] - b / 2 + a / 16) @ a / (a @ a)) * 16 / 9
    d = 9 * start * a - 8 * b - a
    weights[m] = float((s[0][1, 1] - b) @ d / (d @ d))
powers = lambda m: [m ** (2.0 - 2 * i) for i in range(5)]
rows = np.array([[x * (0.125 - w) for x in powers(m)] for m, w in weights.items()])
table["middle"] = [round(float(c), 7) for c in np.linalg.lstsq(rows, np.ones(len(rows)), rcond=None)[0]]

for name, profile, border in (("round", 0.5, arc), ("square", 0.0, legs)):
    table[name] = {}
    for n in range(2, 17):
        rows, want = [], []
        for m in (4, 5, 6, 7) * 3:
            points, faces = skewed(rng, m)
            s = sectors(points, faces, n, 0, 0.1, profile)
            b = [x[0, 0] for x in s]
            # Each border is around the point of its own edge nearest the line between its ends
            near = lambda k, tip: np.array(intersect_line_line(points[0], tip, Vector(b[k]), Vector(b[(k + 1) % m]))[0])
            mids = min(([near(k, points[1 + (k + j) % m]) for k in range(m)] for j in range(m)), key=lambda x: sum(np.linalg.norm(x[k] - b[k]) + np.linalg.norm(x[k] - b[(k + 1) % m]) for k in range(m)))
            of = lambda start: patch(lambda k, count: border(b[k], mids[k], b[(k + 1) % m], count), lambda k: b[k] + b[(k + 1) % m] - mids[k], m, 0.125 - 1 / float(np.dot(powers(m), table["middle"])), n, start)
            at = (n // 2, n // 2)
            zero = of(0 * b[0])(*at)
            rows.extend(of(mean(b))(*at) - zero)
            want.extend(s[0][at] - zero)
        table[name][n] = round(float(np.dot(rows, want) / np.dot(rows, rows)), 6)
path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "src", "lib", "bpy", "bevel-corners.json")
with open(path, "w") as f:
    json.dump(table, f, separators=(",", ":"))
