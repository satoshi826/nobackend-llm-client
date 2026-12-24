"""bpy.ops: each operator call goes to the core with its keyword arguments, and returns Blender's result set"""
from _bpy_rt import _floats, call, flush

_EXEC = ("EXEC_DEFAULT", "INVOKE_DEFAULT", "EXEC_REGION_WIN", "INVOKE_REGION_WIN", "EXEC_AREA", "INVOKE_AREA", "EXEC_SCREEN", "INVOKE_SCREEN")


_READS = ("wm.open_mainfile", "import_scene.gltf")


def _read_files(path):
    """The file an operator opens, and the buffers and images it names beside it, for the core (which has no file access)"""
    import base64
    import json
    import os
    from urllib.parse import unquote

    out = {}
    if not isinstance(path, str) or not os.path.isfile(path):
        return out
    with open(path, "rb") as f:
        data = f.read()
    out[path] = base64.b64encode(data).decode()
    try:
        text = json.loads(data[20:20 + int.from_bytes(data[12:16], "little")] if data[:4] == b"glTF" else data)
        uris = [x.get("uri") for k in ("buffers", "images") for x in text.get(k, [])]
    except (ValueError, AttributeError, TypeError):
        uris = []
    for uri in uris:
        if isinstance(uri, str) and not uri.startswith("data:"):
            p = os.path.join(os.path.dirname(path), unquote(uri))
            if os.path.isfile(p):
                with open(p, "rb") as f:
                    out[p] = base64.b64encode(f.read()).decode()
    return out


class _Op:
    __slots__ = ("_id",)

    def __init__(self, idname):
        self._id = idname

    def __call__(self, *args, **kw):
        for a in args:
            if not (isinstance(a, str) and a in _EXEC) and not isinstance(a, bool):
                raise ValueError(f"bpy.ops.{self._id}(): expected an execution context string or keyword arguments")
        if self._id in _READS:
            kw = dict(kw, _files=_read_files(kw.get("filepath", "")))
        result = call("op", self._id, _floats(kw))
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
