"""bmesh.types: the classes of BMesh data"""
import _bpy_elements
from _bpy_elements import _Element, _ints_of, _lay_floats, _new, _put_at, _Quick, _QuickMethod
from _bpy_rt import TYPES, bpy_struct, call, unsupported, with_core


class BMesh(bpy_struct):
    __slots__ = ()
    _methods = ("free", "to_mesh", "from_mesh", "normal_update", "clear", "copy", "transform", "calc_volume", "select_flush", "select_flush_mode")

    @property
    def verts(self):
        return BMVertSeq(self, "verts")

    @property
    def edges(self):
        return BMEdgeSeq(self, "edges")

    @property
    def faces(self):
        return BMFaceSeq(self, "faces")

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


class _BMElem(_Element):
    """A vertex, edge, face or corner: the same object each time, so that it is equal to itself alone"""

    __slots__ = ()
    _made = {}

    @classmethod
    def _at_place(cls, at):
        e = _BMElem._made.get(at)
        if e is None:
            e = _BMElem._made[at] = _new(cls)
            _put_at(e, at)
        return e

    @classmethod
    def _all_of(cls, handles):
        made = _BMElem._made
        return [made.get((h,)) or cls._at_place((h,)) for h in handles]

    __eq__ = object.__eq__
    __hash__ = object.__hash__

    @property
    def is_valid(self):
        return _alive(*self._at) is not None


class BMVert(_BMElem):
    __slots__ = ()
    _methods = ("select_set", "hide_set", "calc_edge_angle", "calc_shell_factor", "copy_from")
    index = _Quick(int, sets=True)
    co = _Quick("vector", sets=True)
    normal = _Quick("vector", sets=True)
    select = _Quick(bool, sets=True)
    hide = _Quick(bool, sets=True)
    link_edges = _Quick("BMEdge*", call=True)
    link_faces = _Quick("BMFace*", call=True)
    link_loops = _Quick("BMLoop*", call=True)

    def normal_update(self):
        call("call", self._r, "normal_update", [], {})

    def __repr__(self):
        return f"<BMVert(index={call('get', self._r, 'index')})>"


class BMEdge(_BMElem):
    __slots__ = ()
    _methods = ("select_set", "hide_set", "calc_face_angle", "calc_face_angle_signed")
    index = _Quick(int, sets=True)
    verts = _Quick("BMVert*")
    select = _Quick(bool, sets=True)
    hide = _Quick(bool, sets=True)
    smooth = _Quick(bool, sets=True)
    seam = _Quick(bool, sets=True)
    is_boundary = _Quick(bool)
    is_manifold = _Quick(bool)
    is_wire = _Quick(bool)
    link_faces = _Quick("BMFace*", call=True)
    link_loops = _Quick("BMLoop*", call=True)
    calc_length = _QuickMethod(float)

    def other_vert(self, vert):
        if type(vert) is BMVert:
            v = _ints_of(_other_vert, vert._at[0], *self._at)
            if v is not None:
                return BMVert._at_place((v[0],))
            return call("call", self._r, "other_vert", [vert], {})
        raise TypeError(f"BMEdge.other_vert(...): BMVert expected, not '{type(vert).__name__}'")


class BMFace(_BMElem):
    __slots__ = ()
    _methods = ("select_set", "hide_set", "calc_tangent_edge", "normal_update", "normal_flip", "copy_from")
    index = _Quick(int, sets=True)
    verts = _Quick("BMVert*")
    edges = _Quick("BMEdge*", call=True)
    normal = _Quick("vector", sets=True)
    select = _Quick(bool, sets=True)
    hide = _Quick(bool, sets=True)
    smooth = _Quick(bool, sets=True)
    material_index = _Quick(int, sets=True)
    calc_center_median = _QuickMethod("vector")
    calc_center_median_weighted = _QuickMethod("vector")
    calc_center_bounds = _QuickMethod("vector")
    calc_area = _QuickMethod(float)
    calc_perimeter = _QuickMethod(float)

    @property
    def loops(self):
        h = self._at[0]
        n = _corners(h)
        return [BMLoop._at_place((h, i)) for i in range(len(self.verts) if n is None else n)]


class BMLoop(_BMElem):
    __slots__ = ()
    index = _Quick(int)
    vert = _Quick("BMVert")
    edge = _Quick("BMEdge")
    face = _Quick("BMFace")
    link_loop_next = _Quick("BMLoop")
    link_loop_prev = _Quick("BMLoop")
    link_loop_radial_next = _Quick("BMLoop")
    link_loop_radial_prev = _Quick("BMLoop")
    link_loops = _Quick("BMLoop*", call=True)
    is_convex = _Quick(bool)
    calc_angle = _QuickMethod(float)

    @classmethod
    def _all_of(cls, places):
        return [cls._at_place(at) for at in zip(places[::2], places[1::2])]


@with_core
def _begin(_):
    global _alive, _corners, _other_vert
    quick = _bpy_elements._quick
    # Any of the core's answers: it has none for an element that was removed, or whose bmesh was freed
    _alive = quick.getter("BMFace", "select")
    _corners = quick.getter("BMFace", "verts")
    _other_vert = quick.caller("BMEdge", "other_vert", "elem")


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

    def _short(self, name, takes, n):
        """What a function of the sequence gives when it goes the short way: whole numbers"""
        known = (name, takes, self._seq)
        run = _CALLERS.get(known) or _CALLERS.setdefault(known, _bpy_elements._quick.caller("BMesh", name, takes, self._seq))
        return _ints_of(run, n, self._bm._r["h"])

    def _new(self, takes, n):
        made = self._short("seq_new", takes, n)
        return made and _ELEMS[self._seq]._at_place((made[0],))

    def new(self, arg=None, example=None):
        if self._seq == "verts":
            n = -1 if arg is None or example is not None else _lay_floats(arg)
            return (n >= 0 and self._new("floats", n)) or self._c("seq_new", arg, example)
        if arg is None:
            raise TypeError(f"{self._seq}.new(verts): expected a sequence of BMVert")
        arg = list(arg)
        if example is None and len(arg) <= 1024 and all(type(v) is BMVert for v in arg):
            for i, v in enumerate(arg):
                _bpy_elements._shared_ints[i] = v._at[0]
            made = self._new("elems", len(arg))
            if made:
                return made
        return self._c("seq_new", arg, example)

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
            if i.step not in (None, 1):
                raise TypeError("BMElemSeq[slice]: slice steps not supported")
            return self._all()[i]
        if not isinstance(i, int):
            raise AttributeError("BMElemSeq[key]: invalid key, key must be an int")
        at = self._short("seq_item", "int", int(i))
        return _ELEMS[self._seq]._at_place((at[0],)) if at else self._c("seq_item", i)

    def __len__(self):
        return self._c("seq_len")

    def _all(self):
        all = self._short("seq_all", "", 0)
        return self._c("seq_all") if all is None else _ELEMS[self._seq]._all_of(all)

    def __iter__(self):
        return iter(self._all())

    def __contains__(self, e):
        return e in self._all()

    @property
    def layers(self):
        return _layers(self._bm, self._seq)

    def __getattr__(self, name):
        if name.startswith("__"):
            raise AttributeError(name)
        call("missing", f"BM{self._seq[:-1].capitalize()}Seq", name, ["ensure_lookup_table", "get", "index_update", "new", "remove"])

    def sort(self, *a, **kw):
        raise unsupported("BMElemSeq.sort()", "Build the elements in the order you need.")


class BMVertSeq(BMElemSeq):
    __slots__ = ()


class BMEdgeSeq(BMElemSeq):
    __slots__ = ()


class BMFaceSeq(BMElemSeq):
    __slots__ = ()

    @property
    def active(self):
        return call("call", self._bm._r, "active_face", [], {})

    @active.setter
    def active(self, face):
        call("call", self._bm._r, "set_active_face", [face], {})


_ELEMS = {"verts": BMVert, "edges": BMEdge, "faces": BMFace}
_CALLERS = {}
TYPES.update(BMesh=BMesh, BMVert=BMVert, BMEdge=BMEdge, BMFace=BMFace, BMLoop=BMLoop)
