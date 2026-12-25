"""bmesh.ops: each operator call goes to the core; its result is the dict Blender gives, or None from one that gives nothing"""
from _bpy_rt import _floats, call


def __getattr__(name):
    if name.startswith("__"):
        raise AttributeError(name)

    def op(bm, **kw):
        # JSON has no dictionary of elements and no set
        kw = {k: [list(x) for x in v.items()] if type(v) is dict else sorted(v, key=str) if type(v) in (set, frozenset) else v for k, v in kw.items()}
        return call("bmesh_op", name, _floats({"bm": bm, **kw})) or None

    op.__name__ = name
    return op
