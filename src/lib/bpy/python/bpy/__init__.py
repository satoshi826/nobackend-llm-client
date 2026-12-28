"""bpy as Blender 5.3 has it, for the part this sandbox supports.

What is supported behaves as in Blender 5.3; anything else fails at once with NotImplementedError, naming what is
not supported and what to use instead.
"""
from importlib import import_module as _import

from _bpy_rt import call as _call

from . import ops  # noqa: F401

_BLEND_DATA = ("objects", "meshes", "curves", "metaballs", "lattices", "armatures", "fonts", "images", "actions", "materials", "cameras", "lights", "worlds", "textures", "node_groups", "collections", "scenes", "shape_keys")


_CONTEXT = ("active_object", "object", "selected_objects", "scene", "collection", "view_layer", "mode", "visible_objects", "preferences", "edit_object", "objects_in_mode", "pose_object", "active_bone", "active_pose_bone", "selected_pose_bones", "tool_settings")


class _BlendData:
    def __getattr__(self, name):
        if name in _BLEND_DATA:
            return _call("data", name)
        if name in ("filepath", "is_dirty", "is_saved"):
            return _call("context", name)
        if name.startswith("__"):
            raise AttributeError(name)
        _call("missing", "BlendData", name, _BLEND_DATA)

    def __repr__(self):
        return "<bpy_struct, BlendData at 0x0>"


class _Context:
    def __getattr__(self, name):
        if name in _CONTEXT:
            return _call("context", name)
        if name in ("selected_editable_objects",):
            return _call("context", "selected_objects")
        if name in ("window", "screen", "area", "region", "space_data", "region_data", "workspace"):
            return None
        if name == "window_manager":
            return _import("bpy.types").WindowManager()
        if name == "evaluated_depsgraph_get":
            return lambda: _call("context", "depsgraph")
        if name.startswith("__"):
            raise AttributeError(name)
        _call("missing", "Context", name, _CONTEXT)

    def __setattr__(self, name, value):
        raise AttributeError(f'bpy_struct: attribute "{name}" from "Context" is read-only')


data = _BlendData()
context = _Context()


def __getattr__(name):
    # Most scripts use none of these: each is read when one does
    if name in ("app", "props", "types", "utils"):
        return _import(f"bpy.{name}")
    raise AttributeError(f"module 'bpy' has no attribute '{name}'")
