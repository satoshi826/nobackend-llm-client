"""bmesh.types: the classes of BMesh data"""
from _bpy_rt import TYPES, _struct, bpy_struct, call, unsupported


class BMesh(bpy_struct):
    __slots__ = ()
    _methods = ("free", "to_mesh", "from_mesh", "normal_update", "clear", "copy", "transform", "calc_volume", "select_flush", "select_flush_mode")

    @property
    def verts(self):
        return BMElemSeq(self, "verts")

    @property
    def edges(self):
        return BMElemSeq(self, "edges")

    @property
    def faces(self):
        return BMElemSeq(self, "faces")

    @property
    def loops(self):
        return BMLoopSeq(self)

    @property
    def select_mode(self):
        return set(call("get", self._r, "select_mode"))

    def __setattr__(self, name, value):
        if name == "select_mode":
            if not isinstance(value, (set, frozenset)):
                raise TypeError(f"bm.select_mode expected a set, not {type(value).__name__}")
            value = list(value)
        bpy_struct.__setattr__(self, name, value)

    def from_object(self, object, depsgraph, cage=False, face_normals=True, vertex_normals=True):
        call("call", self._r, "from_object", [object, depsgraph], {})

    def calc_loop_triangles(self):
        return [tuple(t) for t in call("call", self._r, "calc_loop_triangles", [], {})]


class BMVert(bpy_struct):
    __slots__ = ()
    _method_props = ("link_faces", "link_edges", "link_loops")
    _methods = ("select_set", "calc_edge_angle", "calc_shell_factor", "normal_update", "copy_from")

    def __repr__(self):
        return f"<BMVert(index={call('get', self._r, 'index')})>"


class BMEdge(bpy_struct):
    __slots__ = ()
    _method_props = ("link_faces", "link_loops")
    _methods = ("select_set", "other_vert", "calc_length", "calc_face_angle", "calc_face_angle_signed")


class BMFace(bpy_struct):
    __slots__ = ()
    _method_props = ("edges",)
    _methods = ("select_set", "calc_center_median", "calc_center_median_weighted", "calc_center_bounds", "calc_area", "calc_perimeter", "calc_tangent_edge", "normal_update", "normal_flip", "copy_from")

    @property
    def loops(self):
        n = len(call("get", self._r, "verts"))
        return [_struct(self._r["h"], "BMLoop", i, None, {"h": self._r["h"], "t": "BMLoop", "i": i}) for i in range(n)]


class BMLoop(bpy_struct):
    __slots__ = ()
    _method_props = ("link_loops",)
    _methods = ("calc_angle",)


def _layers(bm, seq):
    from .layers import Layers

    return Layers(bm, seq)


class BMLoopSeq:
    def __init__(self, bm):
        self._bm = bm

    @property
    def layers(self):
        return _layers(self._bm, "loops")


class BMElemSeq:
    __slots__ = ("_bm", "_seq")

    def __init__(self, bm, seq):
        self._bm = bm
        self._seq = seq

    def _c(self, name, *args):
        return call("call", self._bm._r, name, [self._seq, *args], {})

    def new(self, arg=None, example=None):
        if self._seq == "verts":
            return self._c("seq_new", arg, example)
        if arg is None:
            raise TypeError(f"{self._seq}.new(verts): expected a sequence of BMVert")
        return self._c("seq_new", list(arg), example)

    def remove(self, elem):
        self._c("seq_remove", elem)

    def ensure_lookup_table(self):
        self._c("seq_lookup")

    def index_update(self):
        self._c("seq_index_update")

    def get(self, verts, fallback=None):
        return self._c("seq_get", list(verts), fallback)

    def __getitem__(self, i):
        if isinstance(i, slice):
            return self._c("seq_all")[i]
        return self._c("seq_item", i)

    def __len__(self):
        return self._c("seq_len")

    def __iter__(self):
        return iter(self._c("seq_all"))

    def __contains__(self, e):
        return e in self._c("seq_all")

    @property
    def layers(self):
        return _layers(self._bm, self._seq)

    def __getattr__(self, name):
        if name.startswith("__"):
            raise AttributeError(name)
        call("missing", f"BM{self._seq[:-1].capitalize()}Seq", name, ["ensure_lookup_table", "get", "index_update", "new", "remove"])

    def sort(self, *a, **kw):
        raise unsupported("BMElemSeq.sort()", "Build the elements in the order you need.")


BMVertSeq = BMEdgeSeq = BMFaceSeq = BMElemSeq
TYPES.update(BMesh=BMesh, BMVert=BMVert, BMEdge=BMEdge, BMFace=BMFace, BMLoop=BMLoop)
