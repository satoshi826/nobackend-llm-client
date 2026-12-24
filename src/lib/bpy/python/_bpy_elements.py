"""The elements of meshes, bmeshes and lists as long, and the short way they are read and set.

A script goes through tens of thousands of them, so what each access does is as little as can be.
"""
from array import array

from _bpy_core import quick
from _bpy_rt import COLLS, TYPES, bpy_prop_array, bpy_prop_collection, bpy_struct, call
from mathutils import Vector

# The short way over the boundary (quick.ts), for what scripts do once for every vertex, face or corner: bare numbers are
# arguments and results, vectors and lists of elements lie in these two arrays
_shared_floats = array("f", bytes(4 * 64))
_shared_ints = array("i", bytes(4 * 1024))
_quick = quick(_shared_floats, _shared_ints)


def _ints_of(get, *args):
    """The whole numbers a call leaves in the array, which is made longer when they are more; None: it has no answer"""
    global _shared_ints
    n = get(*args)
    if n is None:
        return None
    if n < 0:
        _shared_ints = array("i", bytes(-8 * n))
        _quick.use(_shared_ints)
        n = get(*args)
    return _shared_ints[:n].tolist()


def _lay_floats(value):
    """Puts a vector's numbers in the array and says how many; -1 for what is none"""
    try:
        v = value._v if type(value) is Vector else array("f", value)
        n = len(v)
        if n > 4:
            return -1
        _shared_floats[:n] = v
        return n
    except TypeError:
        return -1


class _Quick:
    """A property of an element that goes the short way. The first use makes the property proper, for the element's class

    kind: "vector", "floats" (an array of them), "ints", float, int or bool; or the name of the class of the element or,
    with a * after it, of the elements it gives. sets: whether it can be set. call: it is a function in the core.
    """

    def __init__(self, kind, sets=False, call=False):
        self.kind = kind
        self.sets = sets
        self.call = call

    def __set_name__(self, cls, name):
        self.name = name

    def __get__(self, e, cls=None):
        return self if e is None else self._made(type(e)).__get__(e)

    def __set__(self, e, value):
        self._made(type(e)).__set__(e, value)

    def _made(self, cls):
        name = self.name
        set = _setter(cls.__name__, name, self.kind)
        made = property(_getter(cls.__name__, name, self.kind, set if self.sets else None, self.call), set)
        setattr(cls, name, made)
        return made


class _QuickMethod(_Quick):
    """A function without arguments that goes the short way"""

    def __init__(self, kind):
        _Quick.__init__(self, kind, call=True)

    def _made(self, cls):
        run = _getter(cls.__name__, self.name, self.kind, None, True)
        setattr(cls, self.name, lambda e: run(e))
        return self

    def __get__(self, e, cls=None):
        if e is None:
            return self
        self._made(type(e))
        return getattr(e, self.name)


def _setter(t, name, kind):
    vector = kind in ("vector", "floats")
    put = _quick.setter(t, name, vector)
    takes = (int, bool, float) if kind is float else (int, bool)

    def set(e, value):
        if vector:
            n = _lay_floats(value)
            done = n >= 0 and put(n, *e._at)
        else:
            done = type(value) in takes and put(value, *e._at)
        if not done:
            call("set", e._r, name, value, type(value) is float)

    return set


def _getter(t, name, kind, set, is_call):
    if is_call:
        run = _quick.caller(t, name, "")

        def get(*at):
            return run(0, *at)

        def ask(e):
            return call("call", e._r, name, [], {})
    else:
        get = _quick.getter(t, name)

        def ask(e):
            return call("get", e._r, name)

    if kind == "vector":
        new = Vector.__new__

        def read(e):
            n = get(*e._at)
            if n is None:
                return ask(e)
            v = new(Vector)
            v._v = _shared_floats[:n]
            v._owner = set and (lambda value: set(e, value))
            return v
    elif kind == "floats":
        def read(e):
            n = get(*e._at)
            return ask(e) if n is None else bpy_prop_array(_shared_floats[:n].tolist(), set and (lambda value: set(e, value)))
    elif kind == "ints":
        def read(e):
            v = _ints_of(get, *e._at)
            return ask(e) if v is None else bpy_prop_array(v, lambda value: call("set", e._r, name, value, False))
    elif kind in (float, int, bool):
        def read(e):
            v = get(*e._at)
            return ask(e) if v is None else kind(v)
    elif kind[-1] == "*":
        cls = TYPES[kind[:-1]]

        def read(e):
            v = _ints_of(get, *e._at)
            return ask(e) if v is None else cls._all_of(v)
    else:
        cls = TYPES[kind]

        def read(e):
            v = _ints_of(get, *e._at)
            return ask(e) if v is None else cls._at_place(tuple(v))
    return read


class _Element(bpy_struct):
    """An element of a mesh, a bmesh or another list as long: the handle of what it is in, and which one there"""

    __slots__ = ("_at",)

    def __init_subclass__(cls):
        cls._quick = {n for c in cls.__mro__ for n, v in vars(c).items() if isinstance(v, _Quick)}

    @classmethod
    def _at_place(cls, at):
        e = _new(cls)
        _put_at(e, at)
        return e

    @classmethod
    def _of(cls, h, t, i, j, r):
        return cls._at_place((h,) if i is None else (h, i) if j is None else (h, i, j))

    def _coll(self, name):
        return COLLS.get((type(self).__name__, name), bpy_prop_collection)(self._r, name)

    @property
    def _r(self):
        return {"t": type(self).__name__, **dict(zip("hij", self._at))}

    def __setattr__(self, name, value):
        if name in self._quick:
            object.__setattr__(self, name, value)
        else:
            bpy_struct.__setattr__(self, name, value)

    def __eq__(self, o):
        return type(self) is type(o) and self._at == o._at

    def __hash__(self):
        return hash(self._at)


_new = object.__new__
_put_at = vars(_Element)["_at"].__set__


# Which of its mesh or list an element is
_number = property(lambda e: e._at[1])


class MeshVertex(_Element):
    __slots__ = ()
    _colls = ("groups",)
    index = _number
    co = _Quick("vector", sets=True)
    normal = _Quick("vector")
    select = _Quick(bool, sets=True)


class MeshLoop(_Element):
    __slots__ = ()
    index = _number
    vertex_index = _Quick(int, sets=True)
    edge_index = _Quick(int)
    normal = _Quick("vector")


class MeshUVLoop(_Element):
    __slots__ = ()
    uv = _Quick("vector", sets=True)


class Float2AttributeValue(_Element):
    __slots__ = ()
    vector = _Quick("vector", sets=True)


class ColorAttributeValue(_Element):
    __slots__ = ()
    color = _Quick("floats", sets=True)
    color_srgb = _Quick("floats", sets=True)


class ShapeKeyPoint(_Element):
    __slots__ = ()
    co = _Quick("vector", sets=True)


class VertexGroupElement(_Element):
    __slots__ = ()
    group = _Quick(int)
    weight = _Quick(float, sets=True)


class MeshLoopTriangle(_Element):
    __slots__ = ()
    index = _number
    vertices = _Quick("ints")
    loops = _Quick("ints")
    polygon_index = _Quick(int)
    material_index = _Quick(int)
    normal = _Quick("vector")
    center = _Quick("vector")
    area = _Quick(float)


class MeshPolygon(_Element):
    __slots__ = ()
    index = _number
    vertices = _Quick("ints", sets=True)
    loop_start = _Quick(int)
    loop_total = _Quick(int)
    use_smooth = _Quick(bool, sets=True)
    material_index = _Quick(int, sets=True)
    normal = _Quick("vector")
    center = _Quick("vector")
    area = _Quick(float)
    select = _Quick(bool, sets=True)

    @property
    def loop_indices(self):
        start = self.loop_start
        return range(start, start + self.loop_total)

    @property
    def edge_keys(self):
        return [tuple(k) for k in call("get", self._r, "edge_keys")]


class MeshEdge(_Element):
    __slots__ = ()
    index = _number
    vertices = _Quick("ints", sets=True)
    use_edge_sharp = _Quick(bool, sets=True)
    select = _Quick(bool, sets=True)

    @property
    def key(self):
        return tuple(call("get", self._r, "key"))


class _Elements(bpy_prop_collection):
    """The elements of a mesh or of a list as long as one: they are made here, by their number"""

    __slots__ = ("_class", "_size", "_own", "_more")
    _sizers = {}

    def __init__(self, r, name):
        bpy_prop_collection.__init__(self, r, name)
        known = (r["t"], name)
        self._class = TYPES[_ITEMS[known]]
        self._size = self._sizers.get(known) or self._sizers.setdefault(known, _quick.sizer(*known))
        self._own = r["h"]
        self._more = tuple(r[k] for k in "ij" if k in r)

    def __len__(self):
        n = self._size(self._own, *self._more)
        return self._op("len") if n is None else n

    def __bool__(self):
        return len(self) > 0

    def __iter__(self):
        cls, own, more = self._class, self._own, self._more
        for i in range(len(self)):
            e = _new(cls)
            _put_at(e, (own, i, *more))
            yield e

    def __getitem__(self, k):
        if isinstance(k, slice):
            if k.step is not None:
                raise TypeError("bpy_prop_collection[slice]: slice steps not supported")
            return list(self)[k]
        if not isinstance(k, int):
            raise TypeError(f"bpy_prop_collection[key]: {self._r['t']}.{self._name} does not support string lookups" if isinstance(k, str) else f"bpy_prop_collection[key]: invalid key, must be a string or an int, not {type(k).__name__}")
        n = self._size(self._own, *self._more)
        if n is None:
            n = self._op("len")
        i = k + n if k < 0 else int(k)
        if not 0 <= i < n:
            raise IndexError(f"bpy_prop_collection[{k}]: out of range." if k < 0 else f"bpy_prop_collection[index]: index {k} out of range, size {n}")
        e = _new(self._class)
        _put_at(e, (self._own, i, *self._more))
        return e


_ITEMS = {
    ("Mesh", "vertices"): "MeshVertex",
    ("Mesh", "edges"): "MeshEdge",
    ("Mesh", "polygons"): "MeshPolygon",
    ("Mesh", "loops"): "MeshLoop",
    ("Mesh", "loop_triangles"): "MeshLoopTriangle",
    ("MeshUVLoopLayer", "data"): "MeshUVLoop",
    ("MeshUVLoopLayer", "uv"): "Float2AttributeValue",
    ("ColorAttribute", "data"): "ColorAttributeValue",
    ("ShapeKey", "data"): "ShapeKeyPoint",
    ("ShapeKey", "points"): "ShapeKeyPoint",
}
TYPES.update({c.__name__: c for c in (MeshVertex, MeshEdge, MeshPolygon, MeshLoop, MeshLoopTriangle, MeshUVLoop, Float2AttributeValue, ColorAttributeValue, ShapeKeyPoint, VertexGroupElement)})
COLLS.update(dict.fromkeys(_ITEMS, _Elements))
