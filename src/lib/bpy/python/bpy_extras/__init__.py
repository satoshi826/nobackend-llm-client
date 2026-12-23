"""bpy_extras: of Blender's helper modules, the one for actions"""


def __getattr__(name):
    # Python asks for a module here before it looks for its file
    if name.startswith("__") or name == "anim_utils":
        raise AttributeError(name)
    from _bpy_rt import unsupported
    raise unsupported(f"bpy_extras.{name}", "Only bpy_extras.anim_utils is here: do the same with bpy.data and mathutils.")
