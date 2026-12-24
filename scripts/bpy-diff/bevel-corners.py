# Refreshes src/lib/bpy/bevel-corners.json from Blender: where a bevel's points lie at a corner of three beveled edges.
# Run: Blender -b --factory-startup --python scripts/bpy-diff/bevel-corners.py
#
# A corner's points are given for one third, whose other two follow by turning it: row by row from the third's own
# bound vertex, p steps towards the next bound vertex and q towards the one before, both from 1 to half the segments.
# - box, by the number of segments: a corner like a box's. In its own axes: its center is 0 and the bound vertices are
#   at 1 on each.
# - round (profile 0.5) and square (profile 0, whose borders run straight in to a corner and out again): any other corner.
#   - points, for 4 and 8 segments: a point is a sum of the three bound vertices and the three points the borders are
#     around, from the beveled vertex: the six weights of each.
#   - pull, for the other numbers up to 8, whose points are read off the next of those: how much more the beveled vertex
#     weighs.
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


def thirds(points, faces, n, corner, profile=0.5):
    """The points of each third at a corner of the solid after a bevel of n segments, by (p, q)"""
    bm = bmesh.new()
    vs = [bm.verts.new(p) for p in points]
    for f in faces:
        bm.faces.new([vs[i] for i in f])
    bm.normal_update()
    bmesh.ops.bevel(bm, geom=bm.edges[:], offset=0.4, segments=n, affect="EDGES", profile=profile)
    near = {v: min(range(len(points)), key=lambda i: (v.co - Vector(points[i])).length) for v in bm.verts}
    patch = [f for f in bm.faces if all(near[v] == corner for v in f.verts)]
    sides = {(f.verts[i - 1], f.verts[i]) for f in patch for i in range(len(f.verts))}
    after = {a: b for a, b in sides if (b, a) not in sides}
    bounds = [v for v in after if any(len({near[x] for x in f.verts}) == len(f.verts) for f in v.link_faces)]
    loop = [bounds[0]]
    while after[loop[-1]] is not bounds[0]:
        loop.append(after[loop[-1]])
    half = n // 2
    out = []
    for k in range(3):
        grid = {(p, 0): loop[(k * n + p) % len(loop)] for p in range(n + 1)}
        grid.update({(0, q): loop[k * n - q] for q in range(1, half + 1)})
        for p in range(1, half + 1):
            for q in range(1, half + 1):
                three = {grid[p - 1, q - 1], grid[p, q - 1], grid[p - 1, q]}
                face = next(f for f in grid[p, q - 1].link_faces if three < set(f.verts))
                grid[p, q] = next(v for v in face.verts if v not in three)
        out.append({at: np.array(v.co) for at, v in grid.items()})
    return out


def inner(n):
    return [(p, q) for p in range(1, n // 2 + 1) for q in range(1, n // 2 + 1)]


def skewed(rng):
    """A tetrahedron with no corner like a box's, and none too flat or too sharp"""
    while True:
        ps = [Vector([rng.uniform(-6, 6) for _ in range(3)]) for _ in range(4)]
        if (ps[1] - ps[0]).cross(ps[2] - ps[0]).dot(ps[3] - ps[0]) > -60:
            continue
        rays = [[(b - a).normalized() for b in ps if b is not a] for a in ps]
        angles = [math.degrees(r[i].angle(r[i - 1])) for r in rays for i in range(3)]
        sums = [sum(r[i].cross(r[i - 1]).angle(r[i].cross(r[i - 2])) for i in range(3)) for r in rays]
        if 30 < min(angles) and max(angles) < 120 and all(math.degrees(x) < 220 for x in sums):
            return ps


def controls(ps, third):
    """The bound vertices, and the points on the solid's edges that the borders are arcs around"""
    a = ps[0]
    b = [t[0, 0] for t in third]
    mids = []
    for k in range(3):
        s, e = Vector(b[k]), Vector(b[(k + 1) % 3])
        near = [intersect_line_line(a, x, s, e)[0] for x in ps[1:]]
        mids.append(np.array(min(near, key=lambda m: abs((s - m).length - (e - m).length))))
    return b, mids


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


FACES = [(0, 1, 2), (0, 2, 3), (0, 3, 1), (3, 2, 1)]
rng = random.Random(1)
solids = [skewed(rng) for _ in range(40)]
table = {"box": {}}
for n in range(2, 13):
    third = next(t for t in thirds(BOX, BOX_FACES, n, 6) if t[0, 0][0] > max(t[0, 0][1:]))
    table["box"][n] = [round((float(c) - 0.6) / 0.4, 6) for at in inner(n) for c in third[at]]
for name, profile, border in (("round", 0.5, arc), ("square", 0.0, legs)):
    points, pull = {}, {}
    for n in (4, 8):
        rows, want = [], {at: [] for at in inner(n)}
        for ps in solids:
            third = thirds(ps, FACES, n, 0, profile)
            b, mids = controls(ps, third)
            for k in range(3):
                rows.extend(np.array([x - ps[0] for x in b[k:] + b[:k] + mids[k:] + mids[:k]]).T)
                for at in want:
                    want[at].extend(third[k][at] - ps[0])
        points[n] = [round(float(c), 6) + 0.0 for at in want for c in np.linalg.lstsq(np.array(rows), np.array(want[at]), rcond=None)[0]]
    # The pulls: read from the point nearest the middle
    for n in (2, 3, 5, 6, 7):
        fine, half, pulls = 4 if n < 4 else 8, n // 2, []
        for ps in solids:
            third, whole = thirds(ps, FACES, n, 0, profile), thirds(ps, FACES, fine, 0, profile)
            b, mids = controls(ps, third)
            k = next(k for k in range(3) if np.linalg.norm(whole[k][0, 0] - b[0]) < 1e-4)
            x = place(border(b[0], mids[0], b[1], n), border(b[0], mids[0], b[1], fine), half)
            y = place(border(b[0], mids[2], b[2], n), border(b[0], mids[2], b[2], fine), half)
            i, j = min(int(x), fine // 2 - 1), min(int(y), fine // 2 - 1)
            weigh = lambda of: sum((1 - abs(x - p)) * (1 - abs(y - q)) * of(p, q) for p in (i, i + 1) for q in (j, j + 1))
            at0 = lambda p, q: ((p - 1) * (fine // 2) + q - 1) * 6
            own = weigh(lambda p, q: 1 - sum(points[fine][at0(p, q):at0(p, q) + 6]) if p and q else 0)
            lift = np.array(ps[0]) - sum(b) / 3
            pulls.append(float((third[0][half, half] - weigh(lambda p, q: whole[k][p, q])) @ lift / (lift @ lift) / own))
        pull[n] = round(sorted(pulls)[len(pulls) // 2], 6) + 0.0
    table[name] = {"points": points, "pull": pull}
path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "src", "lib", "bpy", "bevel-corners.json")
with open(path, "w") as f:
    json.dump(table, f, separators=(",", ":"))
