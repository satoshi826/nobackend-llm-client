"""The elements of meshes, bmeshes and lists as long, and the short ways they are read and set.

A script goes through tens of thousands of them, so what each access does is as little as can be. The columns a mesh is
made of (loans.ts) are read and written where they are; what is worked out, or of a bmesh, goes over with bare numbers.
"""
from array import array
from functools import partial
from operator import index

from _bpy_rt import COLLS, TYPES, bpy_prop_array, bpy_prop_collection, bpy_struct, call, edge_key, with_core
from mathutils import Vector, _held, _hold, _let_go

# The columns of meshes the core has lent, as views by the mesh's handle, for a UV map with its number. The core takes one
# back when the mesh gets more or fewer elements, or others in their place
_rows = {name: {} for name in ("co", "edges", "loopStart", "loopTotal", "loopVert", "materialIndex", "sharpFace", "sharpEdge", "uv")}
# What was written here since the core last looked: the first for places of vertices, the second for anything else
_wrote = array("i", (0, 0))


def _forget(name, h, layer=None):
    _rows[name].pop(h if layer is None else (h, layer), None)


def _borrow(name, h, layer=None):
    """A column where it is, or nothing for one without numbers or of a mesh that is gone"""
    key = h if layer is None else (h, layer)
    a = _rows[name].get(key)
    if a is None:
        a = _lend(h, name, layer)
        if a is not None:
            a = _rows[name][key] = memoryview(a)
    return a


def _moved(_):
    _wrote[0] = 1
    if _held:
        _let_go()


def _changed(_):
    _wrote[1] = 1
    if _held:
        _let_go()


# The short way over the boundary (quick.ts), for what scripts do once for every vertex, face or corner: bare numbers are
# arguments and results, vectors and lists of elements lie in these two arrays
_shared_floats = array("f", bytes(4 * 64))
_shared_ints = array("i", bytes(4 * 1024))


@with_core
def _begin(core):
    global _lend, _give, _quick
    loans = core.lending(_wrote, lambda code, n: array(code, bytes(n if code == "B" else 4 * n)), _forget)
    _lend, _give = loans.lend, loans.give
    _quick = core.quick(_shared_floats, _shared_ints)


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
        elif _held:
            _let_go()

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

    if kind in ("vector", "floats", "ints") and not is_call:
        new = Vector.__new__

        if kind == "ints":
            def numbers(e):
                v = _ints_of(get, *e._at)
                return ask(e)._v if v is None else v
        else:
            def numbers(e):
                n = get(*e._at)
                return ask(e)._v if n is None else _shared_floats[:n]

        def place(e, value=None):
            if value is None:
                return numbers(e)
            if set is None:
                call("set", e._r, name, value, False)
            mine = value._v
            set(e, value)
            # What it was set to is what it has: no need to ask
            value._v = mine
            _hold(value)

        if kind == "vector":
            def read(e):
                v = new(Vector)
                v._v = numbers(e)
                v._owner = partial(place, e)
                _hold(v)
                return v
        else:
            def read(e):
                return bpy_prop_array(numbers(e), partial(place, e))
    elif kind == "vector":
        def read(e):
            n = get(*e._at)
            return ask(e) if n is None else Vector._new(_shared_floats[:n])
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


class _Placed:
    """A property of an element whose numbers lie in a column of its mesh. read(row, i) gives the value from the column,
    write(row, i, value) puts it there and fails with a TypeError or a ValueError for one that Blender does not take"""

    def __init__(self, column, read, write=None, wrote=_changed):
        self.how = column, read, write, wrote

    def __set_name__(self, cls, name):
        self.name = name
        column, read, write, wrote = self.how
        setattr(cls, name, property(_reader(name, column, read), _writer(name, column, write, wrote)))


def _reader(name, column, read):
    rows = _rows[column]

    def slow(e, i, *key):
        """The column has to be lent first; or the element is no longer there, which the core says"""
        try:
            return read(_borrow(column, *key), i)
        except (IndexError, TypeError):
            return call("get", e._r, name)

    if column == "uv":
        def get(e):
            h, i, layer = e._at
            try:
                return read(rows[h, layer], i)
            except LookupError:
                return slow(e, i, h, layer)
    else:
        def get(e):
            h, i = e._at
            try:
                return read(rows[h], i)
            except LookupError:
                return slow(e, i, h)
    return get


def _writer(name, column, write, wrote):
    def set(e, value):
        h, i, *layer = e._at
        row = write and _borrow(column, h, *layer)
        if row:
            try:
                write(row, i, value)
                wrote(None)
                return
            except (TypeError, ValueError, OverflowError):
                pass
        call("set", e._r, name, value, type(value) is float)

    return set


def _vectors(n, wrote):
    """Reads and writes n numbers of each element as a Vector, which is the place itself: what is set in it is set there"""
    new = Vector.__new__

    def read(row, i):
        v = new(Vector)
        i *= n
        v._v = at = row[i:i + n]
        if not at:
            raise IndexError
        v._owner = wrote
        return v

    def write(row, i, value):
        i *= n
        row[i:i + n] = value._v if type(value) is Vector else array("f", value)

    return read, write, wrote


def _numbers(row, i):
    return row[i]


def _put_number(row, i, value):
    row[i] = value


def _several(row, start, n):
    a = _new(bpy_prop_array)
    a._v = at = row[start:start + n]
    if not at:
        raise IndexError
    a._owner = _changed
    return a


def _flag(value):
    if value is True or value is False or (type(value) is int and value in (0, 1)):
        return value
    raise TypeError


def _put_not(row, i, value):
    row[i] = not _flag(value)


def _put_flag(row, i, value):
    row[i] = _flag(value)


def _put_ends(row, i, value):
    row[i * 2:i * 2 + 2] = array("i", value)


def _put_slot(row, i, value):
    row[i] = max(0, index(value))


class _Element(bpy_struct):
    """An element of a mesh, a bmesh or another list as long: the handle of what it is in, and which one there"""

    __slots__ = ("_at",)

    def __init_subclass__(cls):
        cls._quick = {n for c in cls.__mro__ for n, v in vars(c).items() if isinstance(v, _Quick) or isinstance(v, property) and v.fset}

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
    co = _Placed("co", *_vectors(3, _moved))
    normal = _Quick("vector")
    select = _Quick(bool, sets=True)


class MeshLoop(_Element):
    __slots__ = ()
    index = _number
    vertex_index = _Placed("loopVert", _numbers, _put_number)
    edge_index = _Quick(int)
    normal = _Quick("vector")


class MeshUVLoop(_Element):
    __slots__ = ()
    uv = _Placed("uv", *_vectors(2, _changed))


class Float2AttributeValue(_Element):
    __slots__ = ()
    vector = _Placed("uv", *_vectors(2, _changed))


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

    @property
    def edge_keys(self):
        a, b, c = self.vertices
        return edge_key(a, b), edge_key(b, c), edge_key(c, a)


class MeshPolygon(_Element):
    __slots__ = ()
    index = _number
    loop_start = _Placed("loopStart", _numbers)
    loop_total = _Placed("loopTotal", _numbers)
    use_smooth = _Placed("sharpFace", lambda row, i: not row[i], _put_not)
    material_index = _Placed("materialIndex", _numbers, _put_slot)
    normal = _Quick("vector")
    center = _Quick("vector")
    area = _Quick(float)
    select = _Quick(bool, sets=True)

    @property
    def vertices(self):
        start, n = self.loop_start, self.loop_total
        return _several(_borrow("loopVert", self._at[0]), start, n)

    @vertices.setter
    def vertices(self, value):
        call("set", self._r, "vertices", value, False)

    @property
    def loop_indices(self):
        start = self.loop_start
        return range(start, start + self.loop_total)

    @property
    def edge_keys(self):
        ends = list(self.vertices)
        return list(map(edge_key, ends, ends[1:] + ends[:1]))


class MeshEdge(_Element):
    __slots__ = ()
    index = _number
    vertices = _Placed("edges", lambda row, i: _several(row, i * 2, 2), _put_ends)
    use_edge_sharp = _Placed("sharpEdge", lambda row, i: row[i] == 1, _put_flag)
    select = _Quick(bool, sets=True)

    @property
    def key(self):
        return edge_key(*self.vertices)


class _All(bpy_prop_collection):
    """A collection of a mesh whose elements' attributes are read and set all at once from memory to memory"""

    __slots__ = ()

    def foreach_get(self, attr, seq):
        r = self._r
        column = _LAID.get((self._name, attr), (None,))[0]
        row = _borrow(column, r["h"], r.get("i")) if column else _give(r["h"], self._name, attr)
        if not row:
            return bpy_prop_collection.foreach_get(self, attr, seq)
        if len(seq) != len(row):
            raise RuntimeError(f"internal error setting the array, size mismatch: {len(seq)} != {len(row)}")
        row = memoryview(row)
        flags = row.format == "B"
        if column == "sharpFace":
            row = _flipped(row)
        if isinstance(seq, list):
            seq[:] = [x == 1 for x in row] if flags else row.tolist()
        elif hasattr(seq, "typecode"):
            try:
                seq[:] = array(seq.typecode, row if row.format == seq.typecode else row.tolist())
            except TypeError:
                raise TypeError(_NOT_READ) from None
        elif hasattr(seq, "ndim"):
            seq[:] = row
        else:
            raise TypeError(_NOT_READ)

    def foreach_set(self, attr, seq):
        r = self._r
        column, wrote = _LAID.get((self._name, attr), (None, None))
        row = wrote and _borrow(column, r["h"], r.get("i"))
        if not row:
            return bpy_prop_collection.foreach_set(self, attr, seq)
        try:
            n = len(seq)
            values = _row_of(row.format, seq)
        except (TypeError, ValueError, OverflowError):
            raise TypeError(_NOT_READ) from None
        if n != len(row):
            raise RuntimeError(f"internal error setting the array, size mismatch: {n} != {len(row)}")
        if column == "sharpFace":
            values = _flipped(values)
        elif column == "materialIndex" and min(values) < 0:
            values = array("i", [max(0, x) for x in values])
        row[:] = values
        wrote(None)


class _Elements(_All):
    """The elements of a mesh or of a list as long as one: they are made here, by their number"""

    __slots__ = ("_class", "_size", "_own", "_more", "_row", "_each")
    _sizers = {}

    def __init__(self, r, name):
        bpy_prop_collection.__init__(self, r, name)
        known = (r["t"], name)
        self._class = TYPES[_ITEMS[known]]
        self._size = self._sizers.get(known) or self._sizers.setdefault(known, _quick.sizer(*known))
        self._own = r["h"]
        self._more = tuple(r[k] for k in "ij" if k in r)
        self._row, self._each = _COUNTED.get(known, (None, 1))

    def __len__(self):
        row = self._row and _rows[self._row].get((self._own, *self._more) if self._more else self._own)
        if row:
            return len(row) // self._each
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
        if self._row:
            _borrow(self._row, self._own, *self._more)
        n = len(self)
        i = k + n if k < 0 else int(k)
        if not 0 <= i < n:
            raise IndexError(f"bpy_prop_collection[{k}]: out of range." if k < 0 else f"bpy_prop_collection[index]: index {k} out of range, size {n}")
        e = _new(self._class)
        _put_at(e, (self._own, i, *self._more))
        return e


class _Polygons(_Elements):
    __slots__ = ()

    @property
    def active(self):
        return self._op("active")

    @active.setter
    def active(self, i):
        self._op("set", "active", i)


_NOT_READ = "couldn't access the py sequence"


def _flipped(flags):
    return memoryview(bytes(flags).translate(bytes((1, 0)) + bytes(254)))


def _row_of(code, seq):
    """A sequence's numbers as a column has them: those of an array of the same type where they are"""
    if hasattr(seq, "tolist"):
        there = memoryview(seq)
        seq = there if there.format == code and there.ndim == 1 else seq.tolist()
    row = seq if isinstance(seq, memoryview) else array(code, seq)
    if code == "B" and max(row) > 1:
        raise ValueError
    return row


# The column an attribute of all elements lies in, and what says that it was written, for one that a script can write
_LAID = {
    ("vertices", "co"): ("co", _moved),
    ("edges", "vertices"): ("edges", _changed),
    ("edges", "use_edge_sharp"): ("sharpEdge", _changed),
    ("polygons", "loop_start"): ("loopStart", None),
    ("polygons", "loop_total"): ("loopTotal", None),
    ("polygons", "use_smooth"): ("sharpFace", _changed),
    ("polygons", "material_index"): ("materialIndex", _changed),
    ("loops", "vertex_index"): ("loopVert", _changed),
    ("data", "uv"): ("uv", _changed),
    ("uv", "vector"): ("uv", _changed),
}
# The column that tells how many elements there are, and its numbers for each
_COUNTED = {
    ("Mesh", "vertices"): ("co", 3),
    ("Mesh", "edges"): ("edges", 2),
    ("Mesh", "polygons"): ("loopTotal", 1),
    ("Mesh", "loops"): ("loopVert", 1),
    ("MeshUVLoopLayer", "data"): ("uv", 2),
    ("MeshUVLoopLayer", "uv"): ("uv", 2),
}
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
COLLS.update({**dict.fromkeys(_ITEMS, _Elements), ("Mesh", "polygons"): _Polygons})
COLLS.update(dict.fromkeys([("Mesh", n) for n in ("vertex_normals", "corner_normals", "polygon_normals")], _All))
