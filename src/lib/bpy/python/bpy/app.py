"""bpy.app: this bpy reports the Blender version it is compatible with"""
version = (5, 3, 0)
version_string = "5.3.0"
version_file = (5, 3, 0)
version_cycle = "release"
background = True
factory_startup = True
binary_path = "/usr/bin/blender"
build_platform = b"Emscripten"
debug = False
tempdir = "/tmp/"


class _Handlers:
    def __getattr__(self, name):
        from _bpy_rt import unsupported
        raise unsupported(f"bpy.app.handlers.{name}", "Run the code directly in the script.")


handlers = _Handlers()
