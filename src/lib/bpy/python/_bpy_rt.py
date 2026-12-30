"""The runtime of bpy and bmesh: references to what lives in the JavaScript core, and the one call that crosses to it.

Python only maps names and arguments here; the geometry and the data live in the core (_bpy_core). In a Python that was
started ahead (scripts/python-ahead.ts) these modules are imported before the core is there: begin() then gives it to them.
"""
import json
import os
import signal
import sys
from array import array
from base64 import b64decode, b64encode
from errno import EISDIR
from functools import partial
from importlib.util import find_spec
from itertools import chain

from mathutils import Color, Euler, Matrix, Quaternion, Vector, _held, _hold, _let_go, _Live

COMPATIBLE = "Blender 5.3 compatible"
_HERE = os.path.dirname(os.path.abspath(__file__)) + "/"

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
            return COLLS.get((t, v["kind"]), bpy_prop_collection)(r, v["kind"])
        return _struct(r["h"], t, r.get("i"), r.get("j"), r)
    if "$m" in v:
        return _math(v)
    if "$f" in v:
        f = v["$f"]
        return list(map(float, f)) if type(f) is list else float(f)
    if "$d" in v:
        return dict(v["$d"])
    return v


def _struct(h, t, i, j, r):
    return TYPES.get(t, bpy_struct)._of(h, t, i, j, r)


def _math(v):
    kind = v["$m"]
    owner = partial(_place, *v["o"]) if "o" in v else None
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
    if kind == "Rows":
        return bpy_prop_array((tuple(map(float, r)) for r in v["v"]), owner)
    return bpy_prop_array(map(float, v["v"]) if kind == "Floats" else v["v"], owner)


def _place(ref, name, value=None):
    """The owner of a value read from a property"""
    if value is None:
        now = call("get", ref, name)
        if not isinstance(now, _Live):
            raise ReferenceError
        return getattr(now, now._slot)
    call("set", ref, name, value)


# What json.dumps and json.loads run on, without what they do around it: a script makes tens of thousands of calls
_encode = json.encoder.c_make_encoder(None, _plain, json.encoder.encode_basestring_ascii, None, ":", ",", False, False, True)
_decode = json.scanner.c_make_scanner(json.JSONDecoder(object_hook=_object))


# What the core is asked without a change in it, and what of a collection
_READS = {"get", "node_type", "context", "coll_has", "take_messages", "bvh_new", "bvh_drop"}
_READS_OF = {"len", "all", "item", "get", "keys", "find", "contains", "active", "foreach_get"}


_core = None
_waiting = []


def with_core(f):
    """Calls f with the core, once it is there"""
    if _core is None:
        _waiting.append(f)
    else:
        f(_core)


def begin():
    """The core is there"""
    global _core, _core_call
    import _bpy_core
    _core = _bpy_core
    # Taken once: finding it on the module costs as much as the call
    _core_call = _core.call
    _core.where(_where)
    for f in _waiting:
        f(_core)
    _waiting.clear()


def call(name, *args):
    answer = _core_call(name, "".join(_encode(args, 0)))
    if _held and name not in _READS and not (name == "coll" and args[2] in _READS_OF):
        _let_go()
    r, _ = _decode(answer, 0)
    if "err" in r:
        t, msg = r["err"]
        raise _EXC.get(t, RuntimeError)(msg)
    return r["ok"]


def _where():
    """The script's own line that called this package, for the host to say where a run was stopped"""
    f = sys._getframe(1)
    while f and f.f_code.co_filename.startswith(_HERE):
        f = f.f_back
    return f', called at line {f.f_lineno} of {f.f_code.co_filename}' if f else ""


def _put(files):
    """Puts files in their places all together or not at all: each is written beside its place first"""
    beside = [(f"{f.path}.{i}.part", f) for i, f in enumerate(files)]
    try:
        for temp, f in beside:
            try:
                if os.path.isdir(f.path):
                    raise IsADirectoryError(EISDIR, os.strerror(EISDIR))
                with open(temp, "wb") as out:
                    out.write(f.bytes.to_bytes())
            except OSError as e:
                raise type(e)(e.errno, e.strerror, f.path) from None
        # The first names the others: it comes last
        for temp, f in reversed(beside):
            os.replace(temp, f.path)
    finally:
        for temp, _ in beside:
            if os.path.exists(temp):
                os.remove(temp)


def flush():
    """Writes the files the last operator made (export, save) where it was asked to"""
    messages = call("take_messages")
    files = _core.take_files()
    if len(files):
        # The end of the line's time interrupts a script anywhere: here it waits until the files are in their places
        late = []
        was = signal.signal(signal.SIGINT, lambda *_: late.append(True))
        written = False
        try:
            _put(files)
            written = True
        finally:
            _core.settle_files(written)
            signal.signal(signal.SIGINT, was)
        if late:
            raise KeyboardInterrupt
    for m in messages:
        print(m)


class bpy_prop_array(_Live):
    """An array property (a color with alpha, a socket's value): changes write back"""

    __slots__ = ("_v", "_owner", "_was")

    def __init__(self, vals, owner=None):
        self._v = list(vals)
        self._owner = owner
        if owner is not None:
            _hold(self)

    def __getattr__(self, name):
        if name == "_v":
            return self._again()
        raise AttributeError(f"'bpy_prop_array' object has no attribute '{name}'")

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
            # A view of a mesh's own numbers takes them where they are
            self._v[:] = array(self._v.format, vals) if isinstance(self._v, memoryview) else vals
        else:
            self._v[i] = val
        if self._owner is not None:
            self._owner(self)

    def __eq__(self, o):
        try:
            return list(self) == list(o)
        except TypeError:
            return False

    __hash__ = None

    def __repr__(self):
        return f"bpy_prop_array({list(self._v)})"

    def to_list(self):
        return list(self._v)

    def __add__(self, o):
        return tuple(self._v) + tuple(o)


# What any type has that an action may move
_ANYWHERE = ("keyframe_insert", "keyframe_delete", "path_from_id", "driver_add", "driver_remove", "animation_data_create", "animation_data_clear")


class bpy_struct:
    __slots__ = ("_r",)
    _colls = ()
    _methods = ()
    _method_props = ()

    @classmethod
    def _of(cls, h, t, i, j, r):
        """The one a reference names: the same object each time"""
        key = (h, t, i, j)
        s = _cache.get(key)
        if s is None:
            s = _cache[key] = cls.__new__(cls)
            object.__setattr__(s, "_r", r)
        return s

    def __getattr__(self, name):
        if name.startswith("__"):
            raise AttributeError(name)
        cls = type(self)
        if name in cls._colls:
            return self._coll(name)
        if name in cls._methods:
            return _Method(self._r, name)
        if name in _ANYWHERE:
            return _Method(self._r, name)
        if name in cls._method_props:
            return call("call", self._r, name, [], {})
        return call("get", self._r, name)

    def _coll(self, name):
        t = self._r["t"]
        if t in _WITH_ELEMENTS:
            import _bpy_elements  # noqa: F401
        kind = COLLS.get((t, name), bpy_prop_collection)
        # From now on the class has it as a property: this object stays the one of its reference, and so may its collection
        made = {}

        def get(s):
            c = made.get(id(s))
            if c is None:
                c = made[id(s)] = kind(s._r, name)
            return c

        setattr(type(self), name, property(get))
        return get(self)

    def __setattr__(self, name, value):
        if name in type(self)._colls:
            raise AttributeError(f'bpy_struct: attribute "{name}" from "{self._r["t"]}" is read-only')
        call("set", self._r, name, value, type(value) is float)

    def _no_props(self, key, said):
        # Blender 5.3 keeps a Geometry Nodes modifier's inputs elsewhere than 4.x did, which scripts still write
        to = f": the inputs of a Geometry Nodes modifier are modifier.properties.inputs.{key}.value" if self._r["t"] == "NodesModifier" else ""
        return TypeError(said + to)

    def __getitem__(self, key):
        raise self._no_props(key, "this type doesn't support IDProperties")

    def __setitem__(self, key, value):
        raise self._no_props(key, "bpy_struct[key] = val: id properties not supported for this type")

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


class _Method:
    __slots__ = ("_r", "_name")

    def __init__(self, r, name):
        self._r = r
        self._name = name

    def __call__(self, *args, **kw):
        return call("call", self._r, self._name, list(args), kw)


def _custom(v):
    """A custom property for the core, its floats marked: only strings are keys, and a list with a float has only floats"""
    if hasattr(v, "to_dict"):
        v = v.to_dict()
    elif isinstance(v, Matrix):
        v = [list(r) for r in v]
    elif hasattr(v, "__iter__") and not isinstance(v, (str, dict)):
        v = list(v)
    if isinstance(v, dict):
        for k in v:
            if not isinstance(k, str):
                raise KeyError(f"invalid id-property key, expected a string, not a {type(k).__name__}")
        return {k: _custom(x) for k, x in v.items()}
    if isinstance(v, list):
        return {"$f": v} if any(type(x) is float for x in v) else [_custom(x) for x in v]
    return {"$f": v} if type(v) is float else v


class ID(bpy_struct):
    __slots__ = ()
    _methods = ("copy", "user_remap")

    def __getitem__(self, key):
        v = call("call", self._r, "prop_get", [key], {})
        if type(v) is dict or type(v) is list:
            from _bpy_idprop import shown
            return shown(self._r, (key,), v)
        return v

    def __setitem__(self, key, value):
        call("call", self._r, "prop_set", [key, _custom({key: value})[key]], {})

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
    _colls = ("modifiers", "constraints", "material_slots", "vertex_groups")
    _methods = ("select_set", "select_get", "hide_set", "hide_get", "visible_get", "copy", "evaluated_get", "to_mesh", "to_mesh_clear", "ray_cast", "shape_key_add", "shape_key_remove", "shape_key_clear")

    @property
    def is_evaluated(self):
        return call("get", self._r, "is_evaluated")

    @property
    def original(self):
        return call("get", self._r, "original")

    @property
    def children(self):
        return tuple(call("get", self._r, "children"))

    @property
    def users_collection(self):
        return tuple(call("get", self._r, "users_collection"))

    @property
    def users_scene(self):
        return tuple(call("get", self._r, "users_scene"))

    def update_from_editmode(self):
        return call("call", self._r, "update_from_editmode", [], {})


def edge_key(a, b):
    """The two vertices of an edge, the lower first"""
    return (a, b) if a < b else (b, a)


def _all_of(code, rows):
    """The numbers of rows one after the other, as an array of a type takes them"""
    numbers = list(chain.from_iterable(rows.tolist() if hasattr(rows, "tolist") else rows))
    try:
        return array(code, numbers)
    except (TypeError, OverflowError):
        raise TypeError("couldn't access the py sequence") from None


class Mesh(ID):
    __slots__ = ()
    _colls = ("vertices", "edges", "polygons", "loops", "materials", "uv_layers", "attributes", "color_attributes", "skin_vertices", "loop_triangles", "vertex_normals", "polygon_normals", "corner_normals")
    _methods = ("update", "validate", "transform", "shade_smooth", "shade_flat", "set_sharp_from_angle", "clear_geometry", "copy", "user_remap", "calc_loop_triangles", "flip_normals", "normals_split_custom_set", "normals_split_custom_set_from_vertices", "edge_creases_ensure", "edge_creases_remove", "vertex_creases_ensure", "vertex_creases_remove")

    def from_pydata(self, vertices, edges, faces, shade_flat=True):
        """An index with no vertex and a face of fewer than 3 are not supported. Unlike Blender, a call that fails leaves the mesh as it was"""
        points, lines, sizes = len(vertices), len(edges), array("i", [len(f) for f in faces])
        rows = (array("i", (points, lines, len(faces))), _all_of("f", vertices), _all_of("i", edges), sizes, _all_of("i", faces))
        call("call", self._r, "from_pydata", [bool(shade_flat), *(b64encode(r).decode() for r in rows)], {})

    @property
    def edge_keys(self):
        ends = [0] * (2 * len(self.edges))
        self.edges.foreach_get("vertices", ends)
        return list(map(edge_key, ends[::2], ends[1::2]))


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
    _methods = ("copy", "user_remap", "pack", "update", "save_render", "reload", "scale")

    def __getattr__(self, name):
        if name == "pixels":
            return _Pixels(self._r)
        return ID.__getattr__(self, name)

    def save(self, *, filepath="", quality=0, save_copy=False):
        call("call", self._r, "save", [], {**({"filepath": filepath} if filepath else {}), "quality": quality, "save_copy": save_copy})
        flush()

    def __setattr__(self, name, value):
        if name != "pixels":
            return ID.__setattr__(self, name, value)
        pixels = _Pixels(self._r)
        if len(value) != len(pixels):
            raise ValueError(f"bpy_struct: item.attr = val: Image.pixels: array length cannot be changed to {len(value)} (expected {len(pixels)})")
        pixels._set(value)


class Attribute(bpy_struct):
    __slots__ = ()
    _colls = ("data",)


class ColorAttribute(Attribute):
    __slots__ = ()


class AnimData(bpy_struct):
    __slots__ = ()
    _colls = ("nla_tracks", "drivers")


class Driver(bpy_struct):
    __slots__ = ()
    _colls = ("variables",)


class DriverVariable(bpy_struct):
    __slots__ = ()
    _colls = ("targets",)


class NlaTrack(bpy_struct):
    __slots__ = ()
    _colls = ("strips",)


class NlaStrip(bpy_struct):
    __slots__ = ()
    _colls = ("fcurves",)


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


class FModifierEnvelope(bpy_struct):
    __slots__ = ()
    _colls = ("control_points",)


class FCurve(bpy_struct):
    __slots__ = ()
    _colls = ("keyframe_points", "modifiers")
    _methods = ("range", "update")

    def evaluate(self, frame):
        return float(call("call", self._r, "evaluate", [frame], {}))


class Curve(ID):
    __slots__ = ()
    _colls = ("splines", "materials", "text_boxes", "body_format")
    _methods = ("copy", "user_remap")


class VectorFont(ID):
    __slots__ = ()
    _methods = ("copy", "user_remap", "pack")


class MetaBall(ID):
    __slots__ = ()
    _colls = ("elements", "materials")
    _methods = ("copy", "user_remap", "transform")


class Lattice(ID):
    __slots__ = ()
    _colls = ("points",)
    _methods = ("copy", "user_remap", "transform")


class LatticePoint(bpy_struct):
    __slots__ = ()
    _colls = ("groups",)


class Spline(bpy_struct):
    __slots__ = ()
    _colls = ("bezier_points", "points")


class Armature(ID):
    __slots__ = ()
    _colls = ("bones", "edit_bones")
    _methods = ("copy", "user_remap", "transform")


class Bone(bpy_struct):
    __slots__ = ()


class EditBone(bpy_struct):
    __slots__ = ()
    _methods = ("align_roll", "align_orientation", "transform", "translate")


class Pose(bpy_struct):
    __slots__ = ()
    _colls = ("bones",)


class PoseBone(bpy_struct):
    __slots__ = ()
    _colls = ("constraints",)


class Constraint(bpy_struct):
    __slots__ = ()


class ArmatureConstraint(Constraint):
    __slots__ = ()
    _colls = ("targets",)


class HookModifier(bpy_struct):
    __slots__ = ()
    _methods = ("vertex_indices_set",)


class VertexGroup(bpy_struct):
    __slots__ = ()
    _methods = ("add", "remove", "weight")


class Key(bpy_struct):
    """The shape keys of a mesh"""

    __slots__ = ()
    _colls = ("key_blocks",)


class ShapeKey(bpy_struct):
    __slots__ = ()
    _colls = ("data", "points")


class Material(ID):
    __slots__ = ()


class Camera(ID):
    __slots__ = ()


class Light(ID):
    __slots__ = ()


class World(ID):
    __slots__ = ()


class Texture(ID):
    __slots__ = ()
    _methods = ("evaluate", "copy", "user_remap")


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


class LayerCollection(bpy_struct):
    __slots__ = ()
    _colls = ("children",)


class NodeTree(bpy_struct):
    __slots__ = ()
    _colls = ("nodes", "links")


class NodeGroup(ID, NodeTree):
    __slots__ = ()


class NodeTreeInterface(bpy_struct):
    __slots__ = ()
    _colls = ("items_tree",)
    _methods = ("new_socket", "new_panel", "copy", "remove", "move", "move_to_parent", "clear")


class NodeTreeInterfacePanel(bpy_struct):
    __slots__ = ()
    _colls = ("interface_items",)


class ShaderNode(bpy_struct):
    __slots__ = ()
    _colls = ("inputs", "outputs")
    _methods = ("pair_with_output",)

    @property
    def bl_rna(self):
        import bpy
        return getattr(bpy.types, self.bl_idname).bl_rna

    def __getattr__(self, name):
        if name.endswith("_items"):
            items = bpy_prop_collection(self._r, name)
            # Fails for a node that has none
            items._op("len")
            return items
        return bpy_struct.__getattr__(self, name)


class NodeSocket(bpy_struct):
    __slots__ = ()


class ColorRamp(bpy_struct):
    __slots__ = ()
    _colls = ("elements",)


class CurveMapping(bpy_struct):
    __slots__ = ()
    _colls = ("curves",)
    _methods = ("update", "initialize", "reset_view")

    def evaluate(self, *args, **kw):
        if "curve" in kw:
            args = (kw.pop("curve"), *args)
        return call("call", self._r, "evaluate", list(args), kw)


class CurveMap(bpy_struct):
    __slots__ = ()
    _colls = ("points",)


class MeshUVLoopLayer(bpy_struct):
    __slots__ = ()
    _colls = ("data", "uv")


class MeshSkinVertexLayer(bpy_struct):
    __slots__ = ()
    _colls = ("data",)


def _floats(kw):
    """The arguments that are whole floats, which JSON would make ints"""
    names = [k for k, v in kw.items() if type(v) is float and v.is_integer()]
    return {**kw, "_floats": names} if names else kw


# Collections ---------------------------------------------------------------------------------------------------------

# The arguments of collection operations by name, for calls with keywords
_ARGS = {
    "new": {
        "objects": ("name", "object_data"),
        "lights": ("name", "type"),
        "textures": ("name", "type"),
        "node_groups": ("name", "type"),
        "modifiers": ("name", "type"),
        "uv_layers": ("name", "do_init"),
        "curves": ("name", "type"),
        "images": ("name", "width", "height", "alpha", "float_buffer", "stereo3d", "is_data", "tiled"),
        "color_attributes": ("name", "type", "domain"),
        "attributes": ("name", "type", "domain"),
        "splines": ("type",),
        "MetaBall.elements": ("type",),
        "fcurves": ("data_path", "index", "group_name"),
        "slots": ("id_type", "name"),
        "enum_items": ("name",),
        "rasterize_items": ("name",),
        "strips": ("type",),
        "NlaTrack.strips": ("name", "start", "action"),
        "nla_tracks": ("prev",),
        "constraints": ("type",),
        "links": ("input", "output", "verify_limits", "handle_dynamic_sockets"),
        "CurveMap.points": ("position", "value"),
    },
    "insert": ("frame", "value", "options", "keyframe_type"),
    "ensure": ("data_path", "index", "group_name"),
    "add": ("count",),
    "remove": {"": ("object", "do_unlink", "do_id_user", "do_ui_user"), "edit_bones": ("bone",), "vertex_groups": ("group",), "nla_tracks": ("track",), "strips": ("strip",), "MetaBall.elements": ("element",), "constraints": ("constraint",), "CurveMap.points": ("point",)},
    "new_from_object": ("object", "preserve_all_data_layers", "depsgraph"),
    "move": ("from_index", "to_index"),
    "link": ("object",),
    "unlink": ("object",),
    "append": ("value",),
}

# Those of the items a node holds, where the list has no others above
_ITEM_ARGS = {"new": ("socket_type", "name"), "remove": ("item",)}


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
        seq[:] = vals if isinstance(seq, list) else type(seq)(seq.typecode, vals) if hasattr(seq, "typecode") else tuple(vals)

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
            spec = spec.get(f"{self._r['t']}.{self._name}") or spec.get(self._name) or (self._name.endswith("_items") and _ITEM_ARGS.get(op)) or spec.get("", ("name",))

        def f(*args, **kw):
            if args and (self._name, op) == ("vertex_groups", "new"):
                raise TypeError('VertexGroups.new(): required parameter "name" to be a keyword argument!')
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


class _WithActive(bpy_prop_collection):
    """Bones, vertex groups or nodes, with the active one"""

    __slots__ = ()
    _OWN = ("active", "active_index")

    def __getattr__(self, name):
        return self._op(name) if name in self._OWN else bpy_prop_collection.__getattr__(self, name)

    def __setattr__(self, name, value):
        if name in self._OWN:
            self._op("set", name, value)
        else:
            object.__setattr__(self, name, value)


class _Nodes(_WithActive):
    __slots__ = ()
    _OWN = ("active",)


class _ColorAttributes(_WithActive):
    """The color attributes, with the active one and the one renders show"""

    __slots__ = ()
    _OWN = ("active_color", "active_color_index", "active_color_name", "render_color_index", "default_color_name")


class _Attributes(_ColorAttributes):
    __slots__ = ()
    _OWN = (*_ColorAttributes._OWN, "active", "active_index")


class _Images(bpy_prop_collection):
    __slots__ = ()
    _type = "BlendDataImages"

    def load(self, filepath=None, *, check_existing=False):
        if filepath is None:
            raise TypeError(f'{self._type}.load(): required parameter "filepath" not specified')
        if not isinstance(filepath, str):
            raise TypeError(f'{self._type}.load(): error with argument 1, "filepath" -  Function.filepath expected a string type, not {type(filepath).__name__}')
        path = filepath
        if path.startswith("//"):
            path = os.path.join(os.path.dirname(call("context", "filepath")), path[2:])
        try:
            with open(path, "rb") as f:
                data = f.read()
        except OSError as e:
            raise RuntimeError(f"Error: Cannot read '{filepath}': {e.strerror}") from None
        return self._op("load", filepath, b64encode(data).decode(), bool(check_existing))


class _Fonts(_Images):
    __slots__ = ()
    _type = "BlendDataFonts"


class _FCurves(bpy_prop_collection):
    __slots__ = ()

    def find(self, data_path, *, index=0):
        return self._op("find_curve", data_path, index)


class _Drivers(_FCurves):
    __slots__ = ()

    def new(self, data_path, *, index=0):
        return self._op("new", data_path, index)

    def from_existing(self, *, src_driver=None):
        return self._op("from_existing", src_driver)


class Depsgraph(bpy_struct):
    __slots__ = ()
    _methods = ("update",)


TYPES = {
    "Depsgraph": Depsgraph,
    "Object": Object,
    "Mesh": Mesh,
    "Curve": Curve,
    "MetaBall": MetaBall,
    "Lattice": Lattice,
    "LatticePoint": LatticePoint,
    "Armature": Armature,
    "Bone": Bone,
    "EditBone": EditBone,
    "Pose": Pose,
    "PoseBone": PoseBone,
    "HookModifier": HookModifier,
    "VertexGroup": VertexGroup,
    "Key": Key,
    "ShapeKey": ShapeKey,
    "Action": Action,
    "ActionLayer": ActionLayer,
    "ActionKeyframeStrip": ActionKeyframeStrip,
    "ActionChannelbag": ActionChannelbag,
    "AnimData": AnimData,
    "NlaTrack": NlaTrack,
    "FCurve": FCurve,
    "FModifierEnvelope": FModifierEnvelope,
    "NlaStrip": NlaStrip,
    "Image": Image,
    "Attribute": Attribute,
    "ColorAttribute": ColorAttribute,
    "Spline": Spline,
    "Material": Material,
    "Camera": Camera,
    "Light": Light,
    "World": World,
    "Texture": Texture,
    "Collection": Collection,
    "Scene": Scene,
    "ViewLayer": ViewLayer,
    "LayerCollection": LayerCollection,
    "NodeTree": NodeTree,
    "Driver": Driver,
    "DriverVariable": DriverVariable,
    "NodeGroup": NodeGroup,
    "NodeTreeInterface": NodeTreeInterface,
    "NodeTreeInterfacePanel": NodeTreeInterfacePanel,
    "ShaderNode": ShaderNode,
    "NodeSocket": NodeSocket,
    "ColorRamp": ColorRamp,
    "CurveMapping": CurveMapping,
    "CurveMap": CurveMap,
    "MeshUVLoopLayer": MeshUVLoopLayer,
    "MeshSkinVertexLayer": MeshSkinVertexLayer,
}
for _t in ("Kinematic", "CopyLocation", "CopyRotation", "CopyScale", "CopyTransforms", "LimitLocation", "LimitRotation", "LimitScale", "DampedTrack", "TrackTo", "LockedTrack", "StretchTo", "ChildOf", "FollowPath", "LimitDistance", "Floor", "Transform", "MaintainVolume", "ClampTo", "Pivot", "Shrinkwrap", "Action", "SplineIK"):
    TYPES[_t + "Constraint"] = Constraint
TYPES["ArmatureConstraint"] = ArmatureConstraint
# What has lists of elements: the first one brings in their classes (_bpy_elements.py)
_WITH_ELEMENTS = ("Mesh", "MeshUVLoopLayer", "ColorAttribute", "ShapeKey")
COLLS = {("ViewLayer", "objects"): _LayerObjects, ("Mesh", "color_attributes"): _ColorAttributes, ("Mesh", "attributes"): _Attributes, ("Mesh", "uv_layers"): _WithActive, ("BlendData", "images"): _Images, ("BlendData", "fonts"): _Fonts, ("ActionChannelbag", "fcurves"): _FCurves, ("AnimData", "drivers"): _Drivers, ("NodeTree", "nodes"): _Nodes, ("NodeGroup", "nodes"): _Nodes, ("Object", "vertex_groups"): _WithActive, ("Armature", "bones"): _WithActive, ("Armature", "edit_bones"): _WithActive}
KINDS = {"Object": "objects", "Mesh": "meshes", "Curve": "curves", "MetaBall": "metaballs", "Lattice": "lattices", "Armature": "armatures", "VectorFont": "fonts", "Action": "actions", "Image": "images", "Material": "materials", "Camera": "cameras", "Light": "lights", "World": "worlds", "Texture": "textures", "NodeGroup": "node_groups", "Collection": "collections", "Scene": "scenes"}


def ensure_dir_of(path):
    d = os.path.dirname(path)
    return d == "" or os.path.isdir(d)


if find_spec("_bpy_core"):
    begin()
