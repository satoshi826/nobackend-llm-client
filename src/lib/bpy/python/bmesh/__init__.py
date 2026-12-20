"""bmesh as Blender 5.3 has it, for the part this sandbox supports"""
import _bpy_rt as _rt
from _bpy_rt import call as _call, unsupported as _unsupported

from . import ops, types  # noqa: F401


def new(use_operators=True):
    bm = _call("bmesh_new")
    return bm


def from_edit_mesh(mesh):
    raise _unsupported("bmesh.from_edit_mesh()", "Stay in object mode: bm = bmesh.new(); bm.from_mesh(obj.data); ...; bm.to_mesh(obj.data).")


def update_edit_mesh(*a, **kw):
    raise _unsupported("bmesh.update_edit_mesh()", "Stay in object mode and write back with bm.to_mesh(obj.data).")


class _Utils:
    def __getattr__(self, name):
        raise _unsupported(f"bmesh.utils.{name}", "Use bmesh.ops or the element sequences (verts.new, faces.new).")


utils = _Utils()
geometry = _Utils()
