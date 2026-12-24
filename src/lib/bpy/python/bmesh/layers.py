"""bmesh.types: the layers of a bmesh, bm.verts.layers and so on, and what an element has in them"""
from array import array
from operator import index

from _bpy_elements import _Element, _Quick
from _bpy_rt import TYPES, call, unsupported
from mathutils import Vector

from .types import BMEdge, BMFace, BMLoop, BMVert


def _kind(elem, layer):
    if not isinstance(layer, BMLayerItem):
        raise AttributeError("BMElem[key]: invalid key, must be a BMLayerItem")
    t = type(elem).__name__
    if _ELEMENTS[layer._seq] != t:
        raise ValueError(f"Layer/Element type mismatch, expected ({t}) got layer type ({_ELEMENTS[layer._seq]})")
    return layer._kind


def read(elem, layer):
    """elem[layer]"""
    kind = _kind(elem, layer)
    if kind == "uv":
        return BMLoopUV._at_place((*elem._at, layer._i))
    if kind == "deform":
        return BMDeformVert(elem)
    if kind == "skin":
        return BMVertSkin(elem)
    got = call("call", elem._r, "layer_get", [kind, layer.name], {})
    if kind in ("float", "int", "bool"):
        return {"float": float, "int": int, "bool": bool}[kind](got[0])

    def place(v=None):
        if v is None:
            return array("f", call("call", elem._r, "layer_get", [kind, layer.name], {}))
        write(elem, layer, v)

    return Vector._new(got, place)


def write(elem, layer, value):
    """elem[layer] = value"""
    kind = _kind(elem, layer)
    if kind in ("uv", "deform", "skin"):
        read(elem, layer)._assign(value)
    else:
        call("call", elem._r, "layer_set", [kind, layer.name, _VALUES[kind](value)], {})


class BMLoopUV(_Element):
    __slots__ = ()
    uv = _Quick("vector", sets=True)

    def _assign(self, value):
        if not isinstance(value, BMLoopUV):
            raise TypeError(f"expected BMLoopUV, not a {type(value).__name__}")
        self.uv = value.uv


class BMDeformVert:
    """The weights of a vertex, by the index of its vertex group"""

    __slots__ = ("_v",)

    def __init__(self, v):
        self._v = v

    def _call(self, name, *args):
        return call("call", self._v._r, name, list(args), {})

    def _assign(self, value):
        if not isinstance(value, BMDeformVert):
            raise TypeError(f"expected BMDeformVert, not a {type(value).__name__}")
        given = value.items()
        self.clear()
        for i, w in given:
            self[i] = w

    def items(self):
        return [tuple(x) for x in self._call("weights")]

    def keys(self):
        return [i for i, _ in self.items()]

    def values(self):
        return [w for _, w in self.items()]

    def get(self, key, default=None):
        return dict(self.items()).get(_key(key), default)

    def clear(self):
        for i in self.keys():
            self._call("weight_del", i)

    def __len__(self):
        return len(self.items())

    def __contains__(self, key):
        return _key(key) in self.keys()

    def __getitem__(self, key):
        w = self.get(key)
        if w is None:
            raise KeyError("BMDeformVert[key] = x: key not found")
        return w

    def __setitem__(self, key, weight):
        if not hasattr(weight, "__float__"):
            raise TypeError("BMDeformVert[key] = x: assigned value not a number")
        self._call("weight_set", _key(key), float(weight))

    def __delitem__(self, key):
        if key not in self:
            raise KeyError("del BMDeformVert[key]: key not found")
        self._call("weight_del", _key(key))

    __iter__ = None


def _key(key):
    if not hasattr(key, "__index__"):
        raise TypeError(f"BMDeformVert keys must be integers, not {type(key).__name__}")
    return index(key)


class BMVertSkin:
    """How wide the Skin modifier makes a vertex, and whether it is a root"""

    __slots__ = ("_v",)

    def __init__(self, v):
        self._v = v

    def _get(self):
        return call("call", self._v._r, "skin_get", [], {})

    def _set(self, radius, root):
        call("call", self._v._r, "skin_set", [radius, root], {})

    def _assign(self, value):
        if not isinstance(value, BMVertSkin):
            raise TypeError(f"expected BMVertSkin, not a {type(value).__name__}")
        self._set(*value._get())

    @property
    def radius(self):
        def place(v=None):
            if v is None:
                return array("f", self._get()[0])
            self._set([*v], self._get()[1])

        return Vector._new(place(), place)

    @radius.setter
    def radius(self, value):
        self._set(_numbers("BMVertSkin.radius", 2)(value), self._get()[1])

    @property
    def use_root(self):
        return self._get()[1]

    @use_root.setter
    def use_root(self, value):
        self._set(self._get()[0], _flag(value))

    @property
    def use_loose(self):
        return False

    @use_loose.setter
    def use_loose(self, value):
        if value:
            raise unsupported("BMVertSkin.use_loose", "Leave it off.")


def _numbers(what, n):
    def take(value):
        if not hasattr(value, "__iter__"):
            raise TypeError(what)
        out = [float(x) for x in value]
        if len(out) != n:
            raise ValueError(f"{what}: sequence length is {len(out)}, expected {n}")
        return out

    return take


def _number(value):
    if not hasattr(value, "__float__"):
        raise TypeError(f"expected a float, not a {type(value).__name__}")
    return [float(value)]


def _flag(value):
    if index(value) not in (0, 1):
        raise TypeError("Python number not a bool (0/1)")
    return bool(value)


_VALUES = {
    "float": _number,
    "int": lambda v: [index(v)],
    "bool": lambda v: [int(_flag(v))],
    "float_vector": _numbers("BMElem Float Vector", 3),
    "float_color": _numbers("BMElem Float Color", 4),
    "color": _numbers("BMLoopCol", 4),
}
_ELEMENTS = {"verts": "BMVert", "edges": "BMEdge", "faces": "BMFace", "loops": "BMLoop"}
_LAYERS = {
    "verts": ("float", "int", "bool", "float_vector", "float_color", "color", "deform", "skin"),
    "edges": (),
    "faces": ("float", "int", "bool", "float_vector"),
    "loops": ("float", "int", "bool", "float_vector", "float_color", "color", "uv"),
}


class BMLayerItem:
    __slots__ = ("_seq", "_kind", "_i", "name")

    def __init__(self, seq, kind, i, name):
        self._seq = seq
        self._kind = kind
        self._i = i
        self.name = name


class BMLayerCollection:
    """The layers of one kind that the vertices, faces or loops have"""

    __slots__ = ("_bm", "_seq", "_kind")

    def __init__(self, bm, seq, kind):
        self._bm = bm
        self._seq = seq
        self._kind = kind

    def _call(self, name, *args):
        return call("call", self._bm._r, name, [self._seq, self._kind, *args], {})

    def new(self, name=""):
        if self._kind == "deform" and len(self):
            raise ValueError("layers.new(): is a singleton, use verify() instead")
        return self[self._call("layer_new", name)]

    def verify(self):
        return self.active or self.new()

    def remove(self, layer):
        self._call("layer_remove", self[layer.name].name)

    @property
    def is_singleton(self):
        return self._kind in ("deform", "skin")

    @property
    def active(self):
        return next(iter(self), None)

    def __getitem__(self, k):
        names = self.keys()
        if isinstance(k, str):
            if k not in names:
                raise KeyError(f'BMLayerCollection[key]: key "{k}" not found')
            k = names.index(k)
        elif not -len(names) <= k < len(names):
            raise IndexError(f"BMLayerCollection[index]: index {k} out of range")
        return self.values()[k]

    def get(self, k, default=None):
        return self[k] if k in self else default

    def keys(self):
        return self._call("layer_names")

    def values(self):
        return [BMLayerItem(self._seq, self._kind, i, n) for i, n in enumerate(self.keys())]

    def items(self):
        return list(zip(self.keys(), self.values()))

    def __contains__(self, k):
        return k in self.keys()

    def __len__(self):
        return len(self.keys())

    def __iter__(self):
        return iter(self.values())


class Layers:
    __slots__ = ("_bm", "_seq")

    def __init__(self, bm, seq):
        self._bm = bm
        self._seq = seq

    def __getattr__(self, name):
        if name in _LAYERS[self._seq]:
            return BMLayerCollection(self._bm, self._seq, name)
        if name == "shape" and self._seq == "verts":
            raise unsupported("bm.verts.layers.shape", "Shape keys go through bmesh as they are: write a key's places into mesh.shape_keys.key_blocks[name].data[i].co after bm.to_mesh(mesh).")
        if name in ("float", "int", "bool", "string", "float_vector", "float_color", "color"):
            has = ", ".join(_LAYERS[self._seq])
            raise unsupported(f"bm.{self._seq}.layers.{name}", f"Supported on {self._seq}: {has}." if has else "Edges have no layers here: write a mesh attribute after bm.to_mesh(mesh) (mesh.attributes.new(name, type, 'EDGE')).")
        raise AttributeError(f"'BMLayerAccess{_ELEMENTS[self._seq][2:]}' object has no attribute '{name}'")


TYPES.update(BMLoopUV=BMLoopUV)
# An element is asked for what it has in a layer only once there are layers, so once this module is read
for _t in (BMVert, BMEdge, BMFace, BMLoop):
    _t.__getitem__ = read
    _t.__setitem__ = write
