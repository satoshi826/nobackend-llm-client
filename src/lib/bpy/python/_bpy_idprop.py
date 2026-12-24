"""Custom properties with more than one value: arrays and groups. Each is the property itself: what is set in it is set there"""
from functools import partial
from operator import index

from _bpy_rt import _custom, call
from mathutils import _hold, _Live


def shown(ref, path, v):
    """What a script gets for a value: path leads there, from the name of the custom property on"""
    if isinstance(v, dict):
        return IDPropertyGroup(ref, path)
    if isinstance(v, list):
        if all(isinstance(x, (int, float)) for x in v):
            return IDPropertyArray(ref, path, v)
        return [shown(ref, (*path, i), x) for i, x in enumerate(v)]
    return v


def _read(ref, path):
    v = call("call", ref, "prop_get", [path[0]], {})
    for k in path[1:]:
        v = v[k]
    return v


def _change(ref, path, change):
    """Changes what lies at the path: change gets the dict or the list"""
    whole = _read(ref, path[:1])
    v = whole
    for k in path[1:]:
        v = v[k]
    done = change(v)
    call("call", ref, "prop_set", [path[0], _custom(whole)], {})
    return done


def _place(ref, path, value=None):
    if value is None:
        try:
            now = _read(ref, path)
        except LookupError:
            now = None
        if not isinstance(now, list):
            raise ReferenceError
        return now
    new = value._v

    def change(v):
        v[:] = new

    _change(ref, path, change)


class IDPropertyArray(_Live):
    __slots__ = ("_v", "_owner", "_was")

    def __init__(self, ref, path, v):
        self._v = v
        self._owner = partial(_place, ref, path)
        _hold(self)

    def __getattr__(self, name):
        if name == "_v":
            return self._again()
        raise AttributeError(f"'IDPropertyArray' object has no attribute '{name}'")

    @property
    def typecode(self):
        v = self._v
        return "d" if any(type(x) is float for x in v) else "b" if v and type(v[0]) is bool else "i"

    def __len__(self):
        return len(self._v)

    def __iter__(self):
        return iter(list(self._v))

    def __getitem__(self, i):
        if isinstance(i, slice):
            return tuple(self._v[i])
        if not -len(self) <= index(i) < len(self):
            raise IndexError("index out of range!")
        return self._v[i]

    def __setitem__(self, i, value):
        take = {"d": float, "b": bool, "i": index}[self.typecode]
        if isinstance(i, slice):
            value = [take(x) for x in value]
            n = len(self._v[i])
            if len(value) != n:
                raise TypeError(f"slice assignment: : invalid sequence length. expected {n}, got {len(value)}")
        else:
            value = take(value)
            if not -len(self) <= index(i) < len(self):
                raise RuntimeError("index out of range!")
        self._v[i] = value
        self._owner(self)

    def __repr__(self):
        return f"<bpy id property array [{len(self)}]>"

    def to_list(self):
        return list(self._v)


class IDPropertyGroup:
    __slots__ = ("_ref", "_path")

    def __init__(self, ref, path):
        self._ref = ref
        self._path = path

    def to_dict(self):
        return _read(self._ref, self._path)

    def _shown(self, k, v):
        return shown(self._ref, (*self._path, k), v)

    def __getitem__(self, key):
        d = self.to_dict()
        if key not in d:
            raise KeyError("key not in subgroup dict")
        return self._shown(key, d[key])

    def __setitem__(self, key, value):
        def change(d):
            d[key] = value

        _change(self._ref, self._path, change)

    def __delitem__(self, key):
        if key not in self:
            raise KeyError("property not found in group")
        _change(self._ref, self._path, lambda d: d.pop(key))

    def __contains__(self, key):
        return key in self.to_dict()

    def __len__(self):
        return len(self.to_dict())

    def __iter__(self):
        return iter(self.to_dict())

    def get(self, key, default=None):
        return self[key] if key in self else default

    def keys(self):
        return self.to_dict().keys()

    def values(self):
        return [v for _, v in self.items()]

    def items(self):
        return [(k, self._shown(k, v)) for k, v in self.to_dict().items()]

    def pop(self, key, *default):
        if key not in self:
            if default:
                return default[0]
            raise KeyError("item not in group")
        return _change(self._ref, self._path, lambda d: d.pop(key))

    def update(self, other):
        new = {k: other[k] for k in other}
        _change(self._ref, self._path, lambda d: d.update(new))

    def clear(self):
        _change(self._ref, self._path, lambda d: d.clear())

    @property
    def name(self):
        return str(self._path[-1])

    def __repr__(self):
        return f'<bpy id prop: owner="{call("get", self._ref, "name")}", name="{self.name}">'
