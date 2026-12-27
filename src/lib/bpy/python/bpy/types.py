"""bpy.types: the classes of the data this bpy supports, for isinstance checks"""
from _bpy_rt import (  # noqa: F401
    Action, Armature, Bone, Camera, Collection, Curve, EditBone, ID, Image, Key, Light, Material, Mesh,
    Lattice, MetaBall, MeshUVLoopLayer, NodeSocket, NodeTree, Object, Pose, PoseBone, Scene, ShaderNode, ShapeKey, Spline, VertexGroup, ViewLayer, World, bpy_prop_collection, bpy_struct, call as _call, unsupported as _unsupported,
)

ShaderNodeTree = GeometryNodeTree = NodeTree
Node = ShaderNode


def __getattr__(name):
    if name in ("Operator", "Panel", "Menu", "PropertyGroup", "Header", "UIList", "AddonPreferences", "Gizmo", "GizmoGroup", "Macro", "KeyingSetInfo", "RenderEngine"):
        raise _unsupported(f"bpy.types.{name}", "Scripts here run once: write the steps directly instead of registering classes.")
    if name.startswith("__"):
        raise AttributeError(name)
    if name.startswith("Mesh"):
        import _bpy_elements
        if hasattr(_bpy_elements, name):
            return getattr(_bpy_elements, name)
    _call("missing_type", name)
