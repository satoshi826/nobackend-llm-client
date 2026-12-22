"""mathutils.interpolate as Blender has it"""
import math

from . import Vector


def poly_3d_calc(veclist, pt):
    """The weights of a polygon's corners at a point (mean value coordinates)"""
    p = Vector(pt).to_3d()
    d = [Vector(v).to_3d() - p for v in veclist]
    r = [v.length for v in d]
    n = len(d)
    if not n:
        return []
    for i, x in enumerate(r):
        if x < 1e-9:
            return [1.0 if k == i else 0.0 for k in range(n)]
    half = []
    for i in range(n):
        a, b = d[i], d[(i + 1) % n]
        cross = a.cross(b).length
        dot = a.dot(b)
        if cross < 1e-9 and dot < 0:
            # On the side between the two corners
            j = (i + 1) % n
            return [r[j] / (r[i] + r[j]) if k == i else r[i] / (r[i] + r[j]) if k == j else 0.0 for k in range(n)]
        half.append(math.tan(math.atan2(cross, dot) / 2))
    w = [(half[i - 1] + half[i]) / r[i] for i in range(n)]
    total = sum(w)
    return [x / total for x in w]
