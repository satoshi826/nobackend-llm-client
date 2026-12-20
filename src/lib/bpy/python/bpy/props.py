"""bpy.props: properties of registered classes, which this has not"""
from _bpy_rt import unsupported


def __getattr__(name):
    raise unsupported(f"bpy.props.{name}", "Store values as custom properties instead: obj['key'] = value.")
