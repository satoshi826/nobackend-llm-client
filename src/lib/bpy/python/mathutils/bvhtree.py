"""mathutils.bvhtree as Blender has it, over polygons. The trees are in the core"""
import math

import _bpy_elements
from _bpy_elements import _shared_floats
from _bpy_rt import call, with_core

from . import Vector, _unsupported


@with_core
def _begin(_):
    global _find_nearest, _ray_cast
    _find_nearest = _bpy_elements._quick.caller("BVHTree", "find_nearest", "floats")
    _ray_cast = _bpy_elements._quick.caller("BVHTree", "ray_cast", "floats")


def _answer(n):
    if not n:
        return None, None, None, None
    v = _shared_floats[:8].tolist()
    return Vector._new(v[:3]), Vector._new(v[3:6]), int(v[6]), v[7]


class BVHTree:
    """A mesh's faces to cast rays at and to find the nearest point of"""

    __slots__ = ("_h",)

    @classmethod
    def _of(cls, *given):
        self = cls.__new__(cls)
        self._h = call("bvh_new", *given)
        return self

    def __del__(self):
        if hasattr(self, "_h"):
            call("bvh_drop", self._h)

    @classmethod
    def FromPolygons(cls, vertices, polygons, all_triangles=False, epsilon=0.0):
        return cls._of([list(v) for v in vertices], [list(p) for p in polygons])

    @classmethod
    def FromBMesh(cls, bmesh, epsilon=0.0):
        return cls._of(bmesh)

    @classmethod
    def FromObject(cls, object, depsgraph, deform=True, render=False, cage=False, epsilon=0.0):
        if not deform or cage:
            raise _unsupported("BVHTree.FromObject(deform=False or cage=True)", "Leave both out, or use FromPolygons with obj.data.")
        return cls._of(object.evaluated_get(depsgraph).data)

    def ray_cast(self, origin, direction, distance=math.inf, /):
        _shared_floats[:3] = Vector(origin).to_3d()._v
        _shared_floats[3:6] = Vector(direction).to_3d().normalized()._v
        _shared_floats[6] = distance
        return _answer(_ray_cast(7, self._h))

    def find_nearest(self, origin, distance=1.84467e19, /):
        _shared_floats[:3] = Vector(origin).to_3d()._v
        _shared_floats[3] = distance
        return _answer(_find_nearest(4, self._h))

    def find_nearest_range(self, origin, distance=1.84467e19):
        raise _unsupported("BVHTree.find_nearest_range()", "Use find_nearest, or a KDTree of the vertices.")

    def overlap(self, other_tree):
        raise _unsupported("BVHTree.overlap()", "Compare the objects' bounds instead.")
