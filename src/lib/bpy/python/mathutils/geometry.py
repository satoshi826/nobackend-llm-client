"""mathutils.geometry as Blender has it, for the functions scripts use"""
import math

from . import Vector, _unsupported


def _v(p):
    return Vector(p).to_3d()


def normal(*points):
    pts = [_v(p) for p in (points[0] if len(points) == 1 else points)]
    if len(pts) < 3:
        raise ValueError("normal(): expected 3 or more vectors")
    if len(pts) == 3:
        return (pts[0] - pts[1]).cross(pts[1] - pts[2]).normalized()
    if len(pts) == 4:
        return (pts[0] - pts[2]).cross(pts[1] - pts[3]).normalized()
    n = Vector((0.0, 0.0, 0.0))
    for a, b in zip(pts[-1:] + pts, pts):
        n += Vector(((a.y - b.y) * (a.z + b.z), (a.z - b.z) * (a.x + b.x), (a.x - b.x) * (a.y + b.y)))
    return n.normalized()


def area_tri(a, b, c):
    a, b, c = _v(a), _v(b), _v(c)
    return (b - a).cross(c - a).length / 2


def volume_tetrahedron(a, b, c, d):
    a, b, c, d = _v(a), _v(b), _v(c), _v(d)
    return abs((a - b).dot((b - c).cross(c - d))) / 6


def distance_point_to_plane(pt, plane_co, plane_no):
    return (_v(pt) - _v(plane_co)).dot(_v(plane_no).normalized())


# How small the slope of a line against a plane is for the two to count as parallel
_PARALLEL = 1.2e-7


def intersect_line_plane(line_a, line_b, plane_co, plane_no, no_flip=False):
    a, u, n = _v(line_a), _v(line_b) - _v(line_a), _v(plane_no)
    d = n.dot(u)
    if abs(d) < _PARALLEL:
        return None
    return a - u * (n.dot(a - _v(plane_co)) / d)


def intersect_plane_plane(plane_a_co, plane_a_no, plane_b_co, plane_b_no):
    """The point of the planes' line nearest to the origin, and the line's direction"""
    n, m = _v(plane_a_no), _v(plane_b_no)
    along = n.cross(m)
    if not any(along):
        return None, None
    # From the origin straight to the first plane, then within it straight to the second. In 64 bits, which Vector.dot is not:
    # the way is far between nearly parallel planes
    def dot(p, q):
        return sum(x * y for x, y in zip(p, q))
    slant = dot(n, m) / dot(n, n)
    first = dot(n, _v(plane_a_co)) / dot(n, n)
    within = [y - x * slant for x, y in zip(n, m)]
    rest = (dot(m, _v(plane_b_co)) - dot(n, m) * first) / dot(within, within)
    return Vector([x * first + w * rest for x, w in zip(n, within)]), along.normalized()


def intersect_line_line(v1, v2, v3, v4):
    """The nearest points of two lines, on the first and on the second"""
    p1, d1, p3, d2 = _v(v1), _v(v2) - _v(v1), _v(v3), _v(v4) - _v(v3)
    a, b, c = d1.dot(d1), d1.dot(d2), d2.dot(d2)
    w = p1 - p3
    den = a * c - b * b
    if abs(den) < 1e-12:
        return None
    return p1 + d1 * ((b * d2.dot(w) - c * d1.dot(w)) / den), p3 + d2 * ((a * d2.dot(w) - b * d1.dot(w)) / den)


def intersect_line_line_2d(line_a_p1, line_a_p2, line_b_p1, line_b_p2):
    """Where two segments cross"""
    a, b, c, d = (Vector(p).to_2d() for p in (line_a_p1, line_a_p2, line_b_p1, line_b_p2))
    u, v = b - a, d - c
    den = u.x * v.y - u.y * v.x
    if abs(den) < 1e-12:
        return None
    w = c - a
    s, t = (w.x * v.y - w.y * v.x) / den, (w.x * u.y - w.y * u.x) / den
    return a + u * s if -1e-6 <= s <= 1 + 1e-6 and -1e-6 <= t <= 1 + 1e-6 else None


def intersect_point_line(pt, line_p1, line_p2):
    """The point of a line nearest to a point, and how far along it is"""
    size = len(pt)
    a, b, p = _v(line_p1), _v(line_p2), _v(pt)
    d = b - a
    t = (p - a).dot(d) / d.length_squared if d.length_squared else 0.0
    at = a + d * t
    return (at.to_2d() if size == 2 else at), t


def intersect_line_sphere(line_a, line_b, sphere_co, sphere_radius, clip=True):
    a, d, c = _v(line_a), _v(line_b) - _v(line_a), _v(sphere_co)
    k, h, e = d.dot(d), d.dot(a - c), (a - c).length_squared - sphere_radius ** 2
    disc = h * h - k * e
    if disc < 0 or not k:
        return None, None
    r = math.sqrt(disc)
    return tuple(a + d * t if not clip or 0 <= t <= 1 else None for t in ((-h + r) / k, (-h - r) / k))


def intersect_ray_tri(v1, v2, v3, ray, orig, clip=True):
    """Where a ray's line meets a triangle, or with clip off the plane it lies in"""
    a, d, o = _v(v1), _v(ray).normalized(), _v(orig)
    e1, e2 = _v(v2) - a, _v(v3) - a
    p = d.cross(e2)
    det = e1.dot(p)
    if abs(det) < 1e-12:
        return None
    t = o - a
    u = t.dot(p) / det
    q = t.cross(e1)
    v = d.dot(q) / det
    if clip and (u < 0 or v < 0 or u + v > 1):
        return None
    return o + d * (e2.dot(q) / det)


def intersect_point_tri(pt, tri_p1, tri_p2, tri_p3):
    """The point moved onto the triangle's plane, when it is over the triangle"""
    a, b, c = _v(tri_p1), _v(tri_p2), _v(tri_p3)
    n = (b - a).cross(c - a).normalized()
    p = _v(pt)
    p = p - n * (p - a).dot(n)
    return p if all((e - s).cross(p - s).dot(n) >= 0 for s, e in ((a, b), (b, c), (c, a))) else None


def intersect_point_tri_2d(pt, tri_p1, tri_p2, tri_p3):
    """1 or -1 when the point is in the triangle, by the way its corners go round, else 0"""
    p, a, b, c = (Vector(x).to_2d() for x in (pt, tri_p1, tri_p2, tri_p3))
    side = [(e.x - s.x) * (p.y - s.y) - (e.y - s.y) * (p.x - s.x) for s, e in ((a, b), (b, c), (c, a))]
    return 1 if all(x >= 0 for x in side) else -1 if all(x <= 0 for x in side) else 0


def closest_point_on_tri(pt, tri_p1, tri_p2, tri_p3):
    p, a, b, c = _v(pt), _v(tri_p1), _v(tri_p2), _v(tri_p3)
    on = intersect_point_tri(p, a, b, c)
    if on is not None:
        return on
    near = [s + (e - s) * max(0.0, min(1.0, (p - s).dot(e - s) / ((e - s).length_squared or 1.0))) for s, e in ((a, b), (b, c), (c, a))]
    return min(near, key=lambda q: (q - p).length_squared)


def barycentric_transform(point, tri_a1, tri_a2, tri_a3, tri_b1, tri_b2, tri_b3):
    """A point of one triangle moved to where it is in another"""
    from . import Matrix

    def frame(a, b, c):
        a, b, c = _v(a), _v(b), _v(c)
        n = (b - a).cross(c - a)
        h = n.normalized() * math.sqrt(n.length / 2)
        return a, Matrix((b - a, c - a, h)).transposed()
    oa, fa = frame(tri_a1, tri_a2, tri_a3)
    ob, fb = frame(tri_b1, tri_b2, tri_b3)
    return ob + fb @ (fa.inverted() @ (_v(point) - oa))


def interpolate_bezier(knot1, handle1, handle2, knot2, resolution):
    if resolution <= 1:
        raise ValueError("interpolate_bezier(): resolution must be 2 or more")
    size = min(len(knot1), len(handle1), len(handle2), len(knot2))
    out = []
    for i in range(resolution):
        t = i / (resolution - 1)
        u = 1 - t
        w = (u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t)
        out.append(Vector([sum(k * p[c] for k, p in zip(w, (knot1, handle1, handle2, knot2))) for c in range(size)]))
    return out


def convex_hull_2d(points):
    """The indices of the points around the outside, counterclockwise"""
    pts = sorted((float(p[0]), float(p[1]), i) for i, p in enumerate(points))

    def half(seq):
        out = []
        for p in seq:
            while len(out) > 1 and (out[-1][0] - out[-2][0]) * (p[1] - out[-2][1]) - (out[-1][1] - out[-2][1]) * (p[0] - out[-2][0]) <= 0:
                out.pop()
            out.append(p)
        return out[:-1]
    return [p[2] for p in half(pts) + half(reversed(pts))] if len(pts) > 2 else [p[2] for p in pts]


def __getattr__(name):
    if name in ("box_fit_2d", "box_pack_2d", "delaunay_2d_cdt", "intersect_line_sphere_2d", "intersect_point_line_segment", "intersect_point_quad_2d", "intersect_sphere_sphere_2d", "intersect_tri_tri_2d", "points_in_planes", "tessellate_polygon"):
        raise _unsupported(f"mathutils.geometry.{name}()", "Compute it with math and mathutils.Vector.")
    raise AttributeError(f"module 'mathutils.geometry' has no attribute '{name}'")
