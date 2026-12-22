# Refreshes src/lib/bpy/bevel-corners.json from Blender: where a bevel's points lie at a right-angled corner of three
# beveled edges. Run: Blender -b --factory-startup --python scripts/bpy-diff/bevel-corners.py
#
# For each number of segments, the points of one third of the corner, whose other two follow by turning it: row by row
# from the third's own bound vertex, p steps towards the next bound vertex and q towards the one before, both from 1 to
# half the segments. In the corner's own axes: its center is 0 and the bound vertices are at 1 on each.
import json
import os

import bmesh

table = {}
for n in range(2, 13):
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=4)
    bmesh.ops.bevel(bm, geom=bm.edges[:], offset=1, segments=n, affect="EDGES", profile=0.5)
    corner = [v for v in bm.verts if min(v.co) > 1 - 1e-5]
    border = lambda axis: sorted((v for v in corner if abs(v.co[axis] - 1) < 1e-5), key=lambda v: -v.co.x)
    half = n // 2
    grid = {(p, 0): v for p, v in enumerate(border(2)[: half + 1])}
    grid.update({(0, q): v for q, v in enumerate(border(1)[: half + 1])})
    for p in range(1, half + 1):
        for q in range(1, half + 1):
            three = {grid[p - 1, q - 1], grid[p, q - 1], grid[p - 1, q]}
            face = next(f for f in grid[p, q - 1].link_faces if three < set(f.verts))
            grid[p, q] = next(v for v in face.verts if v not in three)
    table[n] = [round(c - 1, 6) for p in range(1, half + 1) for q in range(1, half + 1) for c in grid[p, q].co]
path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "src", "lib", "bpy", "bevel-corners.json")
with open(path, "w") as f:
    json.dump(table, f, separators=(",", ":"))
