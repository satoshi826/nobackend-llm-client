"""bmesh as Blender 5.3 has it, for the part this sandbox supports"""
from _bpy_rt import call as _call, unsupported as _unsupported

from . import ops, types  # noqa: F401


def new(use_operators=True):
    bm = _call("bmesh_new")
    return bm


def from_edit_mesh(mesh):
    raise _unsupported("bmesh.from_edit_mesh()", "Stay in object mode: bm = bmesh.new(); bm.from_mesh(obj.data); ...; bm.to_mesh(obj.data).")


def update_edit_mesh(*a, **kw):
    raise _unsupported("bmesh.update_edit_mesh()", "Stay in object mode and write back with bm.to_mesh(obj.data).")


class _Geometry:
    def __getattr__(self, name):
        raise _unsupported(f"bmesh.geometry.{name}", "Use mathutils.geometry or the faces' own methods.")


geometry = _Geometry()


def __getattr__(name):
    if name == "utils":
        from importlib import import_module
        return import_module("bmesh.utils")
    raise AttributeError(f"module 'bmesh' has no attribute '{name}'")


_SIDES = {"top": (2, 1), "bottom": (2, -1), "right": (0, 1), "left": (0, -1), "back": (1, 1), "front": (1, -1)}


def parts(bm, name):
    """Not in Blender: the faces or edges of a part, by name, so a script need not find them by index.

    top, bottom, front, back, left, right: the faces that face that way (within 30 degrees) and lie at that end of
    the mesh (front is -Y, right is +X, top is +Z). <side>_rim, such as top_rim: the edges around those faces.
    """
    side, rim = (name[:-4], True) if name.endswith("_rim") else (name, False)
    if side not in _SIDES:
        raise ValueError(f"bmesh.parts(): unknown part {name!r}; the parts are {', '.join(_SIDES)}, and each with _rim")
    axis, sign = _SIDES[side]
    faces = [f for f in bm.faces if f.normal[axis] * sign >= 0.866]
    if faces:
        far = max(sign * f.calc_center_median()[axis] for f in faces)
        size = max(sign * v.co[axis] for v in bm.verts) - min(sign * v.co[axis] for v in bm.verts)
        faces = [f for f in faces if far - sign * f.calc_center_median()[axis] <= 0.01 * size + 1e-6]
    if not rim:
        return faces
    chosen = set(faces)
    return [e for e in bm.edges if sum(1 for f in e.link_faces if f in chosen) == 1]
