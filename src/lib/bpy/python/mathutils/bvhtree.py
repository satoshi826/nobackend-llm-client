"""mathutils.bvhtree as Blender has it, over polygons"""
import math

from . import Vector, _unsupported
from .geometry import closest_point_on_tri, normal


class BVHTree:
    """A mesh's faces to cast rays at and to find the nearest point of"""

    __slots__ = ("_tris", "_root")

    @classmethod
    def FromPolygons(cls, vertices, polygons, all_triangles=False, epsilon=0.0):
        self = cls.__new__(cls)
        co = [tuple(Vector(v)) for v in vertices]
        self._tris = []
        for f, poly in enumerate(polygons):
            n = normal([co[i] for i in poly])
            for k in range(1, len(poly) - 1):
                self._tris.append((co[poly[0]], co[poly[k]], co[poly[k + 1]], n, f))
        self._root = self._build(list(range(len(self._tris))))
        return self

    @classmethod
    def FromBMesh(cls, bmesh, epsilon=0.0):
        at = {v: i for i, v in enumerate(bmesh.verts)}
        return cls.FromPolygons([v.co for v in bmesh.verts], [[at[v] for v in f.verts] for f in bmesh.faces])

    @classmethod
    def FromObject(cls, object, depsgraph, deform=True, render=False, cage=False, epsilon=0.0):
        me = object.evaluated_get(depsgraph).data
        return cls.FromPolygons([v.co for v in me.vertices], [tuple(p.vertices) for p in me.polygons])

    def _build(self, ids):
        if not ids:
            return None
        pts = [p for i in ids for p in self._tris[i][:3]]
        lo = tuple(min(p[k] for p in pts) for k in range(3))
        hi = tuple(max(p[k] for p in pts) for k in range(3))
        if len(ids) <= 4:
            return lo, hi, ids, None, None
        axis = max(range(3), key=lambda k: hi[k] - lo[k])
        ids.sort(key=lambda i: sum(p[axis] for p in self._tris[i][:3]))
        m = len(ids) // 2
        return lo, hi, None, self._build(ids[:m]), self._build(ids[m:])

    def ray_cast(self, origin, direction, distance=math.inf):
        o, d = tuple(Vector(origin)), tuple(Vector(direction).normalized())
        best, hit = distance, None
        stack = [self._root]
        while stack:
            node = stack.pop()
            if node is None:
                continue
            lo, hi, ids, a, b = node
            near, far = 0.0, best
            for k in range(3):
                if abs(d[k]) < 1e-12:
                    if o[k] < lo[k] - 1e-6 or o[k] > hi[k] + 1e-6:
                        far = -1.0
                    continue
                s, e = (lo[k] - o[k]) / d[k], (hi[k] - o[k]) / d[k]
                near, far = max(near, min(s, e) - 1e-6), min(far, max(s, e) + 1e-6)
            if near > far:
                continue
            if ids is None:
                stack += (a, b)
                continue
            for i in ids:
                p, q, r, _, _ = self._tris[i]
                e1 = (q[0] - p[0], q[1] - p[1], q[2] - p[2])
                e2 = (r[0] - p[0], r[1] - p[1], r[2] - p[2])
                h = (d[1] * e2[2] - d[2] * e2[1], d[2] * e2[0] - d[0] * e2[2], d[0] * e2[1] - d[1] * e2[0])
                det = e1[0] * h[0] + e1[1] * h[1] + e1[2] * h[2]
                if abs(det) < 1e-14:
                    continue
                s = (o[0] - p[0], o[1] - p[1], o[2] - p[2])
                u = (s[0] * h[0] + s[1] * h[1] + s[2] * h[2]) / det
                if u < -1e-6 or u > 1 + 1e-6:
                    continue
                c = (s[1] * e1[2] - s[2] * e1[1], s[2] * e1[0] - s[0] * e1[2], s[0] * e1[1] - s[1] * e1[0])
                v = (d[0] * c[0] + d[1] * c[1] + d[2] * c[2]) / det
                if v < -1e-6 or u + v > 1 + 1e-6:
                    continue
                t = (e2[0] * c[0] + e2[1] * c[1] + e2[2] * c[2]) / det
                if 0 <= t < best:
                    best, hit = t, i
        if hit is None:
            return None, None, None, None
        n, f = self._tris[hit][3:]
        return Vector([o[k] + d[k] * best for k in range(3)]), n.copy(), f, best

    def find_nearest(self, origin, distance=1.84467e19):
        o = Vector(origin)
        best, hit = distance, None
        stack = [self._root]
        while stack:
            node = stack.pop()
            if node is None:
                continue
            lo, hi, ids, a, b = node
            if math.sqrt(sum(max(lo[k] - o[k], 0.0, o[k] - hi[k]) ** 2 for k in range(3))) > best:
                continue
            if ids is None:
                stack += (a, b)
                continue
            for i in ids:
                p = closest_point_on_tri(o, *self._tris[i][:3])
                d = (p - o).length
                if d < best:
                    best, hit = d, (p, i)
        if hit is None:
            return None, None, None, None
        n, f = self._tris[hit[1]][3:]
        return hit[0], n.copy(), f, best

    def find_nearest_range(self, origin, distance=1.84467e19):
        raise _unsupported("BVHTree.find_nearest_range()", "Use find_nearest, or a KDTree of the vertices.")

    def overlap(self, other_tree):
        raise _unsupported("BVHTree.overlap()", "Compare the objects' bounds instead.")
