"""The runtime of bpy and bmesh: references to what lives in the JavaScript core, and the one call that crosses to it.

Python only maps names and arguments here; the geometry and the data live in the core.
"""
import json
import os
from array import array
from base64 import b64decode, b64encode

import _bpy_core
from mathutils import Color, Euler, Matrix, Quaternion, Vector, _Row

COMPATIBLE = "Blender 5.3 compatible"

_EXC = {
    "TypeError": TypeError,
    "ValueError": ValueError,
    "RuntimeError": RuntimeError,
    "AttributeError": AttributeError,
    "KeyError": KeyError,
    "ReferenceError": ReferenceError,
    "IndexError": IndexError,
    "NotImplementedError": NotImplementedError,
}


def unsupported(what, instead):
    return NotImplementedError(f"{what} is not supported by this bpy ({COMPATIBLE}). {instead}")


def _plain(v):
    """What crosses for a value JSON has no form for"""
    if isinstance(v, bpy_struct):
        return {"$r": v._r}
    if isinstance(v, (Vector, Euler, Quaternion, Color)):
        return list(v._v)
    if isinstance(v, Matrix):
        return [r.tolist() for r in v._m]
    if hasattr(v, "tolist"):
        return v.tolist()
    if hasattr(v, "__iter__"):
        return list(v)
    if hasattr(v, "__float__"):
        return float(v)
    raise TypeError(f"bpy: a value of type {type(v).__name__} cannot be passed")


_cache = {}


def _object(v):
    """What a JSON object from the core stands for: a reference, a value bound to its property, or itself"""
    if "$r" in v:
        r = v["$r"]
        t = r["t"]
        if t == "BlendData":
            return bpy_prop_collection(r, v["kind"])
        return _struct(r["h"], t, r.get("i"), r.get("j"), r)
    if "$m" in v:
        return _math(v)
    return v


def _struct(h, t, i, j, r):
    key = (h, t, i, j)
    s = _cache.get(key)
    if s is None:
        cls = TYPES.get(t, bpy_struct)
        s = _cache[key] = cls.__new__(cls)
        object.__setattr__(s, "_r", r)
    return s


def _math(v):
    kind = v["$m"]
    owner = None
    if "o" in v:
        ref, name = v["o"]

        def owner(val, ref=ref, name=name):
            call("set", ref, name, val)

    if kind == "Vector":
        return Vector._new(v["v"], owner)
    if kind == "Euler":
        return Euler._new(v["v"], v.get("order", "XYZ"), owner)
    if kind == "Quaternion":
        return Quaternion._new(v["v"], owner)
    if kind == "Color":
        return Color._new(v["v"], owner)
    if kind == "Matrix":
        return Matrix._new(v["v"], owner)
    return bpy_prop_array(v["v"], owner)


_encode = json.JSONEncoder(default=_plain).encode
_decode = json.JSONDecoder(object_hook=_object).decode


def call(name, *args):
    r = _decode(_bpy_core.call(name, _encode(args)))
    if "err" in r:
        t, msg = r["err"]
        raise _EXC.get(t, RuntimeError)(msg)
    return r["ok"]


def flush():
    """Writes the files the last operator made (export, save) where it was asked to"""
    files = _bpy_core.take_files()
    messages = call("take_messages")
    for f in files:
        with open(f.path, "wb") as out:
            out.write(f.bytes.to_bytes())
    for m in messages:
        print(m)


class bpy_prop_array:
    """An array property (a color with alpha, a socket's value): changes write back"""

    __slots__ = ("_v", "_owner")

    def __init__(self, vals, owner=None):
        self._v = list(vals)
        self._owner = owner

    def __len__(self):
        return len(self._v)

    def __iter__(self):
        return iter(self._v)

    def __getitem__(self, i):
        if isinstance(i, slice):
            return tuple(self._v[i])
        return self._v[i]

    def __setitem__(self, i, val):
        if isinstance(i, slice):
            vals = list(self._v)
            vals[i] = list(val)
            self._v = vals
        else:
            self._v[i] = val
        if self._owner:
            self._owner(self._v)

    def __eq__(self, o):
        try:
            return list(self) == list(o)
        except TypeError:
            return False

    __hash__ = None

    def __repr__(self):
        return f"bpy_prop_array({self._v})"

    def to_list(self):
        return list(self._v)

    def __add__(self, o):
        return tuple(self._v) + tuple(o)


class bpy_struct:
    __slots__ = ("_r",)
    _colls = ()
    _methods = ()
    _method_props = ()

    def __getattr__(self, name):
        if name.startswith("__"):
            raise AttributeError(name)
        cls = type(self)
        if name in cls._colls:
            return COLLS.get((self._r["t"], name), bpy_prop_collection)(self._r, name)
        if name in cls._methods:
            return _Method(self._r, name)
        if name in cls._method_props:
            return call("call", self._r, name, [], {})
        return call("get", self._r, name)

    def __setattr__(self, name, value):
        if name in type(self)._colls:
            raise AttributeError(f'bpy_struct: attribute "{name}" from "{self._r["t"]}" is read-only')
        call("set", self._r, name, value, type(value) is float)

    def _key(self):
        r = self._r
        return (r["h"], r.get("i"), r.get("j"))

    def __eq__(self, o):
        return isinstance(o, bpy_struct) and self._key() == o._key()

    def __hash__(self):
        return hash(self._key())

    def __repr__(self):
        t = self._r["t"]
        try:
            name = call("get", self._r, "name")
            kind = KINDS.get(t)
            if kind:
                return f"bpy.data.{kind}['{name}']"
            return f"<bpy_struct, {t}(\"{name}\")>"
        except Exception:
            return f"<bpy_struct, {t}>"

    @property
    def bl_rna(self):
        raise unsupported("bl_rna", "Read the properties directly.")

    def path_from_id(self, *a):
        raise unsupported("path_from_id()", "Keep the reference to the data instead.")


class _Method:
    __slots__ = ("_r", "_name")

    def __init__(self, r, name):
        self._r = r
        self._name = name

    def __call__(self, *args, **kw):
        return call("call", self._r, self._name, list(args), kw)


def _check_keys(v):
    """Custom properties have only strings for keys, in the dicts they hold too"""
    if isinstance(v, dict):
        for k, x in v.items():
            if not isinstance(k, str):
                raise KeyError(f"invalid id-property key, expected a string, not a {type(k).__name__}")
            _check_keys(x)
    elif isinstance(v, (list, tuple)):
        for x in v:
            _check_keys(x)


class ID(bpy_struct):
    __slots__ = ()
    _methods = ("copy",)

    def __getitem__(self, key):
        return call("call", self._r, "prop_get", [key], {})

    def __setitem__(self, key, value):
        _check_keys({key: value})
        call("call", self._r, "prop_set", [key, value], {})

    def __delitem__(self, key):
        call("call", self._r, "prop_del", [key], {})

    def __contains__(self, key):
        return key in call("call", self._r, "prop_keys", [], {})

    def get(self, key, default=None):
        return self[key] if key in self else default

    def keys(self):
        return call("call", self._r, "prop_keys", [], {})

    def values(self):
        return [self[k] for k in self.keys()]

    def items(self):
        return [(k, self[k]) for k in self.keys()]

    def user_clear(self):
        raise unsupported("ID.user_clear()", "Remove it with bpy.data.<kind>.remove().")

    def update_tag(self, *a, **kw):
        return None

    @property
    def is_evaluated(self):
        return False

    @property
    def original(self):
        return self


class Object(ID):
    __slots__ = ()
    _colls = ("modifiers", "material_slots")
    _methods = ("select_set", "select_get", "hide_set", "hide_get", "visible_get", "copy", "evaluated_get", "to_mesh", "to_mesh_clear", "animation_data_create", "animation_data_clear", "keyframe_insert", "keyframe_delete")

    @property
    def is_evaluated(self):
        return call("get", self._r, "is_evaluated")

    @property
    def original(self):
        return call("get", self._r, "original")

    def update_from_editmode(self):
        return False


class Mesh(ID):
    __slots__ = ()
    _colls = ("vertices", "edges", "polygons", "loops", "materials", "uv_layers", "color_attributes")
    _methods = ("update", "validate", "transform", "shade_smooth", "shade_flat", "set_sharp_from_angle", "clear_geometry", "copy", "calc_loop_triangles")

    def from_pydata(self, vertices, edges, faces, shade_flat=True):
        call("call", self._r, "from_pydata", [vertices, edges, faces, shade_flat], {})

    @property
    def edge_keys(self):
        return [tuple(e.key) for e in self.edges]


class _Pixels:
    """An image's pixels: numbers from 0 to 1, four a pixel, kept with 8 bits each"""

    __slots__ = ("_r",)

    def __init__(self, r):
        self._r = r

    def _get(self):
        out = array("f")
        out.frombytes(b64decode(call("call", self._r, "pixels_get", [], {})))
        return out

    def _set(self, values):
        """As many numbers as the image has: a numpy array, or any sequence"""
        call("call", self._r, "pixels_set", [b64encode(_float_bytes(values)).decode()], {})

    def __len__(self):
        w, h = call("get", self._r, "size")
        return w * h * 4

    def __iter__(self):
        return iter(self._get())

    def __getitem__(self, i):
        v = self._get()[i]
        return tuple(v) if isinstance(i, slice) else v

    def __setitem__(self, i, value):
        v = self._get()
        if isinstance(i, slice):
            value = array("f", value)
            if len(value) != len(v[i]):
                raise TypeError("bpy_prop_array[slice] = value: re-sizing bpy_struct arrays isn't supported")
        v[i] = value
        self._set(v)

    def foreach_get(self, seq):
        v = self._get()
        if len(seq) != len(v):
            raise TypeError(f"expected sequence size {len(v)}, got {len(seq)}")
        seq[:] = v

    def foreach_set(self, seq):
        if len(seq) != len(self):
            raise TypeError(f"expected sequence size {len(self)}, got {len(seq)}")
        self._set(seq)


def _float_bytes(values):
    if hasattr(values, "astype"):
        return values.astype("float32").tobytes()
    return (values if isinstance(values, array) and values.typecode == "f" else array("f", values)).tobytes()


class Image(ID):
    __slots__ = ()
    _methods = ("copy", "pack", "update", "save", "save_render", "reload", "scale")

    def __getattr__(self, name):
        if name == "pixels":
            return _Pixels(self._r)
        return ID.__getattr__(self, name)

    def __setattr__(self, name, value):
        if name != "pixels":
            return ID.__setattr__(self, name, value)
        pixels = _Pixels(self._r)
        if len(value) != len(pixels):
            raise ValueError(f"bpy_struct: item.attr = val: Image.pixels: array length cannot be changed to {len(value)} (expected {len(pixels)})")
        pixels._set(value)


class ColorAttribute(bpy_struct):
    __slots__ = ()
    _colls = ("data",)


class Action(ID):
    __slots__ = ()
    _colls = ("slots", "layers")
    _methods = ("copy", "fcurve_ensure_for_datablock")


class ActionLayer(bpy_struct):
    __slots__ = ()
    _colls = ("strips",)


class ActionKeyframeStrip(bpy_struct):
    __slots__ = ()
    _colls = ("channelbags",)
    _methods = ("channelbag",)


class ActionChannelbag(bpy_struct):
    __slots__ = ()
    _colls = ("fcurves",)


class FCurve(bpy_struct):
    __slots__ = ()
    _colls = ("keyframe_points", "modifiers")
    _methods = ("range", "update")

    def evaluate(self, frame):
        return float(call("call", self._r, "evaluate", [frame], {}))


class Curve(ID):
    __slots__ = ()
    _colls = ("splines", "materials")


class Spline(bpy_struct):
    __slots__ = ()
    _colls = ("bezier_points", "points")


class Material(ID):
    __slots__ = ()


class Camera(ID):
    __slots__ = ()


class Light(ID):
    __slots__ = ()


class World(ID):
    __slots__ = ()


class Collection(ID):
    __slots__ = ()
    _colls = ("objects", "children")


class Scene(ID):
    __slots__ = ()
    _colls = ("objects",)
    _methods = ("copy", "frame_set")

    @property
    def view_layers(self):
        return [call("context", "view_layer")]


class ViewLayer(bpy_struct):
    __slots__ = ()
    _colls = ("objects",)
    _methods = ("update",)


class NodeTree(bpy_struct):
    __slots__ = ()
    _colls = ("nodes", "links")


class ShaderNode(bpy_struct):
    __slots__ = ()
    _colls = ("inputs", "outputs")


class ColorRamp(bpy_struct):
    __slots__ = ()
    _colls = ("elements",)


class MeshUVLoopLayer(bpy_struct):
    __slots__ = ()
    _colls = ("data",)

    def __getattr__(self, name):
        if name == "data":
            return bpy_prop_collection(self._r, "data")
        return bpy_struct.__getattr__(self, name)


class MeshPolygon(bpy_struct):
    __slots__ = ()


class BMesh(bpy_struct):
    __slots__ = ()
    _methods = ("free", "to_mesh", "from_mesh", "normal_update", "clear", "copy", "calc_volume")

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

    def __setattr__(self, name, value):
        if name == "select_mode":
            return
        bpy_struct.__setattr__(self, name, value)

    def from_object(self, object, depsgraph, cage=False, face_normals=True, vertex_normals=True):
        call("call", self._r, "from_object", [object, depsgraph], {})

    def select_flush(self, *a):
        return None

    def select_flush_mode(self):
        return None

    def transform(self, matrix, filter=None):
        bmesh_op("transform", bm=self, matrix=matrix, verts=list(self.verts))


class BMVert(bpy_struct):
    __slots__ = ()
    _method_props = ("link_faces", "link_edges")
    _methods = ("copy_from",)

    def __repr__(self):
        return f"<BMVert(index={call('get', self._r, 'index')})>"


class BMEdge(bpy_struct):
    __slots__ = ()
    _method_props = ("link_faces",)
    _methods = ("other_vert", "calc_length")


class BMFace(bpy_struct):
    __slots__ = ()
    _method_props = ("edges",)
    _methods = ("calc_center_median", "calc_center_bounds", "calc_area", "normal_update", "normal_flip", "copy_from")

    @property
    def loops(self):
        n = len(call("get", self._r, "verts"))
        return [_struct(self._r["h"], "BMLoop", i, None, {"h": self._r["h"], "t": "BMLoop", "i": i}) for i in range(n)]

    def calc_center_median_weighted(self):
        return self.calc_center_median()


class BMLoop(bpy_struct):
    __slots__ = ()

    def __getitem__(self, layer):
        if not isinstance(layer, BMLayerItem):
            raise TypeError("BMLoop[key]: invalid key, must be a BMLayerItem")
        return _struct(self._r["h"], "BMLoopUV", self._r["i"], layer._i, {"h": self._r["h"], "t": "BMLoopUV", "i": self._r["i"], "j": layer._i})


class BMLayerItem:
    __slots__ = ("_bm", "_i", "name")

    def __init__(self, bm, i, name):
        self._bm = bm
        self._i = i
        self.name = name


class _UVLayers:
    def __init__(self, bm):
        self._bm = bm

    def _names(self):
        return call("call", self._bm._r, "uv_layers", [], {})

    def new(self, name="UVMap"):
        i = call("call", self._bm._r, "uv_layer_new", [name], {})
        return BMLayerItem(self._bm, i, self._names()[i])

    def verify(self):
        names = self._names()
        return BMLayerItem(self._bm, 0, names[0]) if names else self.new()

    @property
    def active(self):
        names = self._names()
        return BMLayerItem(self._bm, 0, names[0]) if names else None

    def __getitem__(self, k):
        names = self._names()
        if isinstance(k, str):
            if k not in names:
                raise KeyError(f'BMLayerCollection[key]: key "{k}" not found')
            return BMLayerItem(self._bm, names.index(k), k)
        return BMLayerItem(self._bm, k, names[k])

    def get(self, k, default=None):
        names = self._names()
        return BMLayerItem(self._bm, names.index(k), k) if k in names else default

    def __len__(self):
        return len(self._names())

    def __iter__(self):
        return iter([BMLayerItem(self._bm, i, n) for i, n in enumerate(self._names())])


class _LoopLayers:
    def __init__(self, bm):
        self.uv = _UVLayers(bm)

    def __getattr__(self, name):
        raise unsupported(f"bm.loops.layers.{name}", "Only UV layers are supported (bm.loops.layers.uv).")


class BMLoopSeq:
    def __init__(self, bm):
        self._bm = bm
        self.layers = _LoopLayers(bm)


class _Layers:
    def __getattr__(self, name):
        raise unsupported(f"layers.{name} on verts, edges or faces", "Only UV layers on loops are supported (bm.loops.layers.uv).")


class BMElemSeq:
    __slots__ = ("_bm", "_seq")

    def __init__(self, bm, seq):
        self._bm = bm
        self._seq = seq

    def _c(self, name, *args):
        return call("call", self._bm._r, name, [self._seq, *args], {})

    def new(self, arg=None, example=None):
        if self._seq == "verts":
            return self._c("seq_new", arg)
        if arg is None:
            raise TypeError(f"{self._seq}.new(verts): expected a sequence of BMVert")
        return self._c("seq_new", list(arg))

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
        return _Layers()

    def __getattr__(self, name):
        if name.startswith("__"):
            raise AttributeError(name)
        call("missing", f"BM{self._seq[:-1].capitalize()}Seq", name, ["ensure_lookup_table", "get", "index_update", "new", "remove"])

    def sort(self, *a, **kw):
        raise unsupported("BMElemSeq.sort()", "Build the elements in the order you need.")


def _floats(kw):
    """The arguments that are whole floats, which JSON would make ints"""
    names = [k for k, v in kw.items() if type(v) is float and v.is_integer()]
    return {**kw, "_floats": names} if names else kw


def bmesh_op(name, **kw):
    return call("bmesh_op", name, _floats(kw))


# Collections ---------------------------------------------------------------------------------------------------------

# The arguments of collection operations by name, for calls with keywords
_ARGS = {
    "new": {
        "objects": ("name", "object_data"),
        "lights": ("name", "type"),
        "modifiers": ("name", "type"),
        "uv_layers": ("name", "do_init"),
        "curves": ("name", "type"),
        "images": ("name", "width", "height", "alpha", "float_buffer", "stereo3d", "is_data", "tiled"),
        "color_attributes": ("name", "type", "domain"),
        "splines": ("type",),
        "fcurves": ("data_path", "index", "group_name"),
        "slots": ("id_type", "name"),
        "strips": ("type",),
    },
    "insert": ("frame", "value", "options", "keyframe_type"),
    "ensure": ("data_path", "index", "group_name"),
    "add": ("count",),
    "remove": ("object", "do_unlink", "do_id_user", "do_ui_user"),
    "new_from_object": ("object", "preserve_all_data_layers", "depsgraph"),
    "move": ("from_index", "to_index"),
    "link": ("object",),
    "unlink": ("object",),
    "append": ("value",),
}


# The operations found on the collections so far
_OPS = set()


class bpy_prop_collection:
    __slots__ = ("_r", "_name")

    def __init__(self, r, name):
        self._r = r
        self._name = name

    def _op(self, op, *args):
        return call("coll", self._r, self._name, op, list(args))

    def __len__(self):
        return self._op("len")

    def __iter__(self):
        return iter(self._op("all"))

    def __getitem__(self, k):
        if isinstance(k, slice):
            return self._op("all")[k]
        return self._op("item", k)

    def __setitem__(self, k, v):
        self._op("setitem", k, v)

    def __contains__(self, k):
        if not isinstance(k, (str, tuple)):
            raise TypeError("bpy_prop_collection.__contains__: expected a string or a tuple of strings")
        return self._op("contains", k)

    def __bool__(self):
        return len(self) > 0

    def get(self, key, default=None):
        return self._op("get", key, default)

    def find(self, key):
        return self._op("find", key)

    def keys(self):
        return self._op("keys")

    def values(self):
        return self._op("all")

    def items(self):
        return list(zip(self.keys(), self.values()))

    def foreach_get(self, attr, seq):
        vals = self._op("foreach_get", attr)
        if len(seq) != len(vals):
            raise RuntimeError(f"internal error setting the array, size mismatch: {len(seq)} != {len(vals)}")
        seq[:] = vals

    def foreach_set(self, attr, seq):
        self._op("foreach_set", attr, seq)

    def __getattr__(self, op):
        if op.startswith("__"):
            raise AttributeError(op)
        if op == "active":
            return self._op("active")
        known = (self._r["t"], self._name, op)
        if known not in _OPS:
            call("coll_has", self._r, self._name, op)
            _OPS.add(known)
        spec = _ARGS.get(op)
        if isinstance(spec, dict):
            spec = spec.get(self._name, ("name",))

        def f(*args, **kw):
            args = list(args)
            if kw:
                names = list(spec or ())
                for n in names[len(args):]:
                    if n in kw:
                        args.append(kw.pop(n))
                    elif kw:
                        args.append(None)
                while args and args[-1] is None and len(args) > 1:
                    args.pop()
                if kw:
                    raise TypeError(f"{self._name}.{op}(): unexpected keyword argument '{next(iter(kw))}'")
            return self._op(op, *args)

        return f

    def __repr__(self):
        return f"bpy_prop_collection({self._name})"


class _LayerObjects(bpy_prop_collection):
    __slots__ = ()

    @property
    def active(self):
        return call("context", "active")

    @active.setter
    def active(self, obj):
        call("context_set", "active", obj)

    @property
    def selected(self):
        return call("context", "selected_objects")

    def __setattr__(self, name, value):
        if name == "active":
            call("context_set", "active", value)
        else:
            object.__setattr__(self, name, value)


class _ColorAttributes(bpy_prop_collection):
    """The color attributes, with the active one and the one renders show"""

    __slots__ = ()
    _OWN = ("active_color", "active_color_index", "active_color_name", "render_color_index", "default_color_name")

    def __getattr__(self, name):
        return self._op(name) if name in self._OWN else bpy_prop_collection.__getattr__(self, name)

    def __setattr__(self, name, value):
        if name in self._OWN:
            self._op("set", name, value)
        else:
            object.__setattr__(self, name, value)


class _FCurves(bpy_prop_collection):
    __slots__ = ()

    def find(self, data_path, *, index=0):
        return self._op("find_curve", data_path, index)


class Depsgraph(bpy_struct):
    __slots__ = ()
    _methods = ("update",)


TYPES = {
    "Depsgraph": Depsgraph,
    "Object": Object,
    "Mesh": Mesh,
    "Curve": Curve,
    "Action": Action,
    "ActionLayer": ActionLayer,
    "ActionKeyframeStrip": ActionKeyframeStrip,
    "ActionChannelbag": ActionChannelbag,
    "FCurve": FCurve,
    "Image": Image,
    "ColorAttribute": ColorAttribute,
    "Spline": Spline,
    "Material": Material,
    "Camera": Camera,
    "Light": Light,
    "World": World,
    "Collection": Collection,
    "Scene": Scene,
    "ViewLayer": ViewLayer,
    "NodeTree": NodeTree,
    "ShaderNode": ShaderNode,
    "ColorRamp": ColorRamp,
    "MeshUVLoopLayer": MeshUVLoopLayer,
    "MeshPolygon": MeshPolygon,
    "BMesh": BMesh,
    "BMVert": BMVert,
    "BMEdge": BMEdge,
    "BMFace": BMFace,
    "BMLoop": BMLoop,
}
COLLS = {("ViewLayer", "objects"): _LayerObjects, ("Mesh", "color_attributes"): _ColorAttributes, ("ActionChannelbag", "fcurves"): _FCurves}
KINDS = {"Object": "objects", "Mesh": "meshes", "Curve": "curves", "Action": "actions", "Image": "images", "Material": "materials", "Camera": "cameras", "Light": "lights", "World": "worlds", "Collection": "collections", "Scene": "scenes"}


def ensure_dir_of(path):
    d = os.path.dirname(path)
    return d == "" or os.path.isdir(d)
