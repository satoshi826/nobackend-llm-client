"""bpy as Blender 5.3 has it, for the part this sandbox supports.

What is supported behaves as in Blender 5.3; anything else fails at once with NotImplementedError, naming what is
not supported and what to use instead.
"""
import _bpy_rt as _rt
from _bpy_rt import call as _call, unsupported as _unsupported

from . import app, ops, types, utils, props  # noqa: F401

_BLEND_DATA = ("objects", "meshes", "curves", "materials", "cameras", "lights", "worlds", "collections", "scenes")
_BLEND_DATA_UNSUPPORTED = (
    "images", "textures", "node_groups", "actions", "fonts", "grease_pencils", "armatures", "lattices",
    "metaballs", "texts", "libraries", "particles", "brushes", "palettes", "lightprobes", "speakers", "volumes",
    "pointclouds", "hair_curves", "movieclips", "sounds", "masks", "linestyles", "paint_curves", "workspaces",
    "screens", "window_managers", "cache_files", "shape_keys", "annotations", "grease_pencils_v3",
)


class _BlendData:
    def __getattr__(self, name):
        if name in _BLEND_DATA:
            return _call("data", name)
        if name in _BLEND_DATA_UNSUPPORTED:
            raise _unsupported(f"bpy.data.{name}", "Supported: objects, meshes, curves, materials, cameras, lights, worlds, collections, scenes.")
        if name in ("filepath", "is_dirty", "is_saved"):
            return _call("context", name)
        if name in ("version", "use_autopack", "batch_remove", "orphans_purge", "user_map", "libraries"):
            raise _unsupported(f"bpy.data.{name}", "Work with the data blocks directly.")
        raise AttributeError(f"'BlendData' object has no attribute '{name}'")

    def __repr__(self):
        return "<bpy_struct, BlendData at 0x0>"


class _Context:
    def __getattr__(self, name):
        if name in ("active_object", "object", "selected_objects", "scene", "collection", "view_layer", "mode", "visible_objects"):
            return _call("context", name)
        if name in ("selected_editable_objects",):
            return _call("context", "selected_objects")
        if name in ("window", "screen", "area", "region", "space_data", "region_data", "window_manager", "workspace"):
            return None
        if name == "evaluated_depsgraph_get":
            return lambda: _call("context", "depsgraph")
        if name in ("temp_override", "preferences", "edit_object", "tool_settings", "copy", "blend_data"):
            raise _unsupported(f"bpy.context.{name}", "Pass objects to the data API directly instead of overriding context.")
        raise AttributeError(f"'Context' object has no attribute '{name}'")

    def __setattr__(self, name, value):
        raise AttributeError(f'bpy_struct: attribute "{name}" from "Context" is read-only')


data = _BlendData()
context = _Context()
