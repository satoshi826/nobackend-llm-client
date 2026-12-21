"""bpy.utils: registering classes is for Blender's interface, which this has not"""
from _bpy_rt import unsupported


def __getattr__(name):
    raise unsupported(f"bpy.utils.{name}", "Scripts here run once: write the steps directly instead of registering classes.")
