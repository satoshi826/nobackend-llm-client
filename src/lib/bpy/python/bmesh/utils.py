"""bmesh.utils: single cuts of a face or an edge"""
from _bpy_rt import call, unsupported


def edge_split(edge, vert, fac, /):
    return tuple(call("bmesh_util", "edge_split", [edge, vert, float(fac)]))


def face_split(face, vert_a, vert_b, /, *, coords=(), use_exist=True, source=None):
    return tuple(call("bmesh_util", "face_split", [face, vert_a, vert_b, [list(p) for p in coords], bool(use_exist), source]))


def face_flip(face, /):
    face.normal_flip()


def __getattr__(name):
    if name.startswith("__"):
        raise AttributeError(name)
    raise unsupported(f"bmesh.utils.{name}", "Here are edge_split, face_split and face_flip. Use bmesh.ops or the element sequences (verts.new, faces.new).")
