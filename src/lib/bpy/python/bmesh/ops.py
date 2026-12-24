"""bmesh.ops: each operator call goes to the core; its result is the dict Blender gives"""
from _bpy_rt import _floats, call


def __getattr__(name):
    if name.startswith("__"):
        raise AttributeError(name)

    def op(bm, **kw):
        # JSON has no dictionary of elements
        kw = {k: [list(x) for x in v.items()] if type(v) is dict else v for k, v in kw.items()}
        return call("bmesh_op", name, _floats({"bm": bm, **kw}))

    op.__name__ = name
    return op
