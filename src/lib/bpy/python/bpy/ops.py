"""bpy.ops: each operator call goes to the core with its keyword arguments, and returns Blender's result set"""
from _bpy_rt import call, flush

_EXEC = ("EXEC_DEFAULT", "INVOKE_DEFAULT", "EXEC_REGION_WIN", "INVOKE_REGION_WIN", "EXEC_AREA", "INVOKE_AREA", "EXEC_SCREEN", "INVOKE_SCREEN")


class _Op:
    __slots__ = ("_id",)

    def __init__(self, idname):
        self._id = idname

    def __call__(self, *args, **kw):
        for a in args:
            if not (isinstance(a, str) and a in _EXEC) and not isinstance(a, bool):
                raise ValueError(f"bpy.ops.{self._id}(): expected an execution context string or keyword arguments")
        result = call("op", self._id, kw)
        flush()
        return set(result)

    def poll(self, *a):
        return True

    def idname(self):
        m, n = self._id.split(".")
        return f"{m.upper()}_OT_{n}"

    def idname_py(self):
        return self._id

    def __repr__(self):
        return f"bpy.ops.{self._id}()"


class _Module:
    __slots__ = ("_m",)

    def __init__(self, m):
        self._m = m

    def __getattr__(self, name):
        if name.startswith("__"):
            raise AttributeError(name)
        return _Op(f"{self._m}.{name}")


def __getattr__(name):
    if name.startswith("__"):
        raise AttributeError(name)
    return _Module(name)
