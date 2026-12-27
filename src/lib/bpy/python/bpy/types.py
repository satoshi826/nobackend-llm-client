"""bpy.types: the classes of the data this bpy supports, for isinstance checks"""
from _bpy_rt import (  # noqa: F401
    Action, Armature, Bone, Camera, Collection, Curve, EditBone, ID, Image, Key, Light, Material, Mesh,
    Lattice, MetaBall, MeshUVLoopLayer, NodeSocket, NodeTree, Object, Pose, PoseBone, Scene, ShaderNode, ShapeKey, Spline, VertexGroup, ViewLayer, World, bpy_prop_collection, bpy_struct, call as _call, unsupported as _unsupported,
)

ShaderNodeTree = GeometryNodeTree = NodeTree
Node = ShaderNode


class WindowManager:
    """What scripts look for windows and areas in: there are none here"""

    name = "WinMan"
    windows = ()

    def progress_begin(self, min, max):
        pass

    def progress_update(self, value):
        pass

    def progress_end(self):
        pass


class _Rna:
    """What a type of node says of itself, or one of its settings"""

    def __init__(self, **said):
        self.__dict__.update(said)

    def __getattr__(self, name):
        if name.startswith("__"):
            raise AttributeError(name)
        raise _unsupported(f"bl_rna {name}", f"It says here: {', '.join(self.__dict__)}.")


class _Said(list):
    """The settings, or the choices of one: found by number or by identifier"""

    def __getitem__(self, k):
        if not isinstance(k, str):
            return list.__getitem__(self, k)
        found = self.get(k)
        if found is None:
            raise KeyError(f'bpy_prop_collection[key]: key "{k}" not found')
        return found

    def __contains__(self, k):
        return self.get(k) is not None

    def get(self, k, default=None):
        return next((x for x in self if x.identifier == k), default)

    def keys(self):
        return [x.identifier for x in self]


class _NodeType(type):
    """The class of one type of node: every node here is a ShaderNode, which says its own type"""

    def __instancecheck__(cls, o):
        return isinstance(o, ShaderNode) and o.bl_idname == cls.__name__

    @property
    def bl_rna(cls):
        settings = (_Rna(identifier=k, type={"float": "FLOAT", "int": "INT", "boolean": "BOOLEAN", "enum": "ENUM", "string": "STRING"}.get(p["t"], "POINTER"), default=p["d"], enum_items=_Said(_Rna(identifier=x) for x in p.get("items", ()))) for k, p in _call("node_type", cls.__name__).items())
        return _Rna(identifier=cls.__name__, properties=_Said(settings))


def __getattr__(name):
    if name in ("Operator", "Panel", "Menu", "PropertyGroup", "Header", "UIList", "AddonPreferences", "Gizmo", "GizmoGroup", "Macro", "KeyingSetInfo", "RenderEngine"):
        raise _unsupported(f"bpy.types.{name}", "Scripts here run once: write the steps directly instead of registering classes.")
    if name.startswith("__"):
        raise AttributeError(name)
    if _call("node_type", name) is not None:
        made = globals()[name] = _NodeType(name, (), {})
        return made
    if name.startswith("Mesh"):
        import _bpy_elements
        if hasattr(_bpy_elements, name):
            return getattr(_bpy_elements, name)
    _call("missing_type", name)
