"""bmesh.ops: each operator call goes to the core; its result is the dict Blender gives"""
from _bpy_rt import bmesh_op


def __getattr__(name):
    if name.startswith("__"):
        raise AttributeError(name)

    def op(bm, **kw):
        return bmesh_op(name, bm=bm, **kw)

    op.__name__ = name
    return op
