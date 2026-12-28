"""mathutils as Blender 5.3 has it: values are 32-bit floats, as Blender stores them.

A value read from a bpy property (obj.location, vert.co) is the property itself, as in Blender: changing the value changes
the property, and a value read before the property changed has what is there now.
"""
import math
from array import array
from itertools import permutations
from operator import add, sub
from sys import getrefcount

__all__ = ["Vector", "Matrix", "Euler", "Quaternion", "Color"]

_COMPATIBLE = "Blender 5.3 compatible"


def _unsupported(what, instead):
    return NotImplementedError(f"{what} is not supported by this bpy ({_COMPATIBLE}). {instead}")


def _seq(v, what="Vector"):
    if isinstance(v, (int, float)):
        raise TypeError(f"{what}(): expected a sequence of numbers, not {type(v).__name__}")
    try:
        out = [float(x) for x in v]
    except TypeError:
        raise TypeError(f"{what}(): expected a sequence of numbers")
    return out


def _f32(x):
    """A number as Blender keeps it between two steps"""
    return array("f", (x,))[0]


def _dot(a, b):
    """Products in 32 bits, added in 64, as Blender's vectors and matrices do"""
    t = 0.0
    for x in array("f", [x * y for x, y in zip(a, b)]):
        t += x
    return t


def _sum32(terms):
    t = 0.0
    for x in array("f", terms):
        t = _f32(t + x)
    return t


def _unit(v, least=1e-35):
    """An axis or a matrix's column at length 1, or zeros where the square of its length is no more than that; a Vector's own normalized() rounds its length once"""
    square = _sum32([x * x for x in v])
    if square <= least:
        return [0.0] * len(v)
    k = _f32(1 / _f32(math.sqrt(square)))
    return array("f", [x * k for x in v]).tolist()


def _turn(angle):
    """An angle within half a turn of zero"""
    pi, turn = _f32(math.pi), _f32(2 * math.pi)
    x = _f32(_f32(angle) + pi)
    return _f32(x - turn * math.floor(x / turn) - pi)


_PI = _f32(3.1415925)


def _angle(a):
    """An angle in 32 bits, no further from zero than pi, which itself rounds up"""
    return max(-_PI, min(_PI, _f32(a)))


def _acos(x):
    return _angle(math.acos(max(-1.0, min(1.0, x))))


def _about(axis, angle):
    """The parts of a quaternion that turns by a 32-bit angle about an axis"""
    n = _unit(axis)
    if not any(n):
        return [1.0, 0.0, 0.0, 0.0]
    half = 0.5 * angle
    s = _f32(math.sin(half))
    return [math.cos(half), *(x * s for x in n)]


class _Later:
    """A method that lies in a module of its own (_vector.py for Vector's): the first one used brings in them all"""

    def __init__(self, cls, name):
        self.cls = cls
        self.name = name

    def __get__(self, value, cls=None):
        from importlib import import_module
        for name, method in vars(import_module(f"mathutils._{self.cls.__name__.lower()}").Methods).items():
            if not name.startswith("__"):
                setattr(self.cls, name, method)
        return getattr(self.cls if value is None else value, self.name)


# The values read from properties that have their numbers here
_held = []
_room = 8192
# The references to a value that is in _held and nowhere else, as a loop over _held counts them
_ALONE = [getrefcount(v) for v in [object()]][0]


def _hold(value):
    global _room
    _held.append(value)
    if len(_held) > _room:
        _held[:] = [v for v in _held if getrefcount(v) > _ALONE]
        _room = 2 * len(_held) + 8192


def _let_go():
    """Something changed: the values read from properties ask for their numbers again when they are next used"""
    for v in _held:
        if getrefcount(v) > _ALONE:
            slot = v._slot
            object.__setattr__(v, "_was", getattr(v, slot))
            object.__delattr__(v, slot)
    _held.clear()


class _Live:
    """A value that may be a property's. Its _owner, called with the value, sets the property to it, and called without
    one gives the numbers the property has now"""
    __slots__ = ()
    _slot = "_v"

    def _again(self):
        """The numbers, after _let_go took them; those it had where the property is gone with what it was of"""
        try:
            numbers = self._owner()
        except ReferenceError:
            numbers = self._was
        object.__setattr__(self, self._slot, numbers)
        _hold(self)
        return numbers


class _Bound(_Live):
    """What all the types share"""
    __slots__ = ()
    is_valid = True

    @property
    def is_wrapped(self):
        return self._owner is not None

    @property
    def is_frozen(self):
        return False

    @property
    def owner(self):
        return None

    def __copy__(self):
        return self.copy()

    def __deepcopy__(self, memo):
        return self.copy()

    def _set(self, vals):
        self._v[:] = array("f", vals)
        self._write()

    def _write(self):
        owner = self._owner
        if owner is not None:
            owner(self)


def _named(names, numbers):
    return ", ".join(f"{k}={x:.4f}" for k, x in zip(names, numbers))


def _vec(vals):
    v = Vector.__new__(Vector)
    v._v = array("f", vals)
    v._owner = None
    return v


def _component(i):
    """x, y, z or w: where a vector has none, __getattr__ says so"""

    def get(self):
        try:
            return self._v[i]
        except IndexError:
            raise AttributeError from None

    def set(self, value):
        if i >= len(self._v):
            raise AttributeError(f"Vector.{'xyzw'[i]} = x: unavailable on {len(self._v)}d vector")
        self._v[i] = value
        owner = self._owner
        if owner is not None:
            owner(self)

    return property(get, set)


def _components(ks):
    """Several components that can be set, each named once: v.xy = v.yx"""

    def get(self):
        if max(ks) >= len(self._v):
            raise AttributeError("Vector swizzle: specified axis not present")
        return Vector._new([self._v[k] for k in ks])

    def set(self, value):
        vals = [float(value)] * len(ks) if isinstance(value, (int, float)) else _seq(value)
        if max(ks) >= len(self._v):
            raise AttributeError("Vector swizzle: specified axis not present")
        if len(vals) != len(ks):
            raise AttributeError("Vector swizzle: size does not match swizzle")
        for k, x in zip(ks, vals):
            self._v[k] = x
        self._write()

    return property(get, set)


class Vector(_Bound):
    __slots__ = ("_v", "_owner", "_was")

    def __init__(self, seq=(0.0, 0.0, 0.0)):
        self._owner = None
        if type(seq) is tuple:
            # The most made: what the array takes at once needs no other look
            try:
                self._v = array("f", seq)
                return
            except TypeError:
                pass
        self._v = array("f", _seq(seq))

    @classmethod
    def _new(cls, vals, owner=None):
        v = cls.__new__(cls)
        v._v = array("f", vals)
        v._owner = owner
        if owner is not None:
            _hold(v)
        return v

    def __len__(self):
        return len(self._v)

    def __iter__(self):
        return iter(self._v.tolist())

    def __getitem__(self, i):
        if isinstance(i, slice):
            return tuple(self._v.tolist()[i])
        if i < -len(self._v) or i >= len(self._v):
            raise IndexError("vector[index]: out of range")
        return self._v[i]

    def __setitem__(self, i, value):
        if isinstance(i, slice):
            vals = self._v.tolist()
            vals[i] = _seq(value)
            if len(vals) != len(self._v):
                raise ValueError("vector[a:b] = value: size mismatch in slice assignment")
            self._v[:] = array("f", vals)
        else:
            if i < -len(self._v) or i >= len(self._v):
                raise IndexError("vector[index] = x: assignment index out of range")
            self._v[i] = float(value)
        self._write()

    x = _component(0)
    y = _component(1)
    z = _component(2)
    w = _component(3)

    def __getattr__(self, name):
        """What is no name of the class: several components (xy, zyx)"""
        if name == "_v":
            return self._again()
        ks = ["xyzw".find(c) for c in name]
        if not name or min(ks) < 0:
            raise AttributeError(f"'Vector' object has no attribute '{name}'")
        if max(ks) >= len(self._v):
            raise AttributeError(f"Vector.{name}: unavailable on {len(self._v)}d vector" if len(ks) == 1 else "Vector swizzle: specified axis not present")
        return Vector._new([self._v[k] for k in ks])

    def __repr__(self):
        return f"Vector({tuple(self._v)})"

    def __str__(self):
        return "<Vector (" + ", ".join(f"{x:.4f}" for x in self._v) + ")>"

    def copy(self):
        return Vector._new(self._v)

    def _other(self, o, op):
        if isinstance(o, Vector):
            vals = o._v
        elif isinstance(o, (tuple, list)):
            vals = _seq(o)
        else:
            return None
        if len(vals) != len(self._v):
            raise ValueError(f"Vector {op} Vector: vectors must have the same dimensions for this operation")
        return vals

    def __add__(self, o):
        vals = self._other(o, "+")
        return NotImplemented if vals is None else _vec(map(add, self._v, vals))

    def __radd__(self, o):
        return self.__add__(o)

    def __sub__(self, o):
        vals = self._other(o, "-")
        if vals is None:
            return NotImplemented
        return _vec(map(sub, self._v, vals))

    def __rsub__(self, o):
        vals = self._other(o, "-")
        if vals is None:
            return NotImplemented
        return Vector._new([b - a for a, b in zip(self._v, vals)])

    def __mul__(self, o):
        if isinstance(o, (int, float)):
            o = array("f", (o,))[0]
            return _vec([a * o for a in self._v])
        vals = self._other(o, "*")
        if vals is None:
            return NotImplemented
        return Vector._new([a * b for a, b in zip(self._v, vals)])

    def __rmul__(self, o):
        return self.__mul__(o) if isinstance(o, (int, float)) else NotImplemented

    def __truediv__(self, o):
        if isinstance(o, (int, float)):
            if o == 0:
                raise ZeroDivisionError("Vector division: divide by zero error")
            o = _f32(1 / _f32(o))
            return Vector._new([a * o for a in self._v])
        return NotImplemented

    def __matmul__(self, o):
        if isinstance(o, Vector):
            return self.dot(o)
        if isinstance(o, Matrix):
            # A row vector times a matrix
            n = len(self._v)
            if o.row_size_ != n:
                raise ValueError("vector @ matrix: size mismatch")
            return Vector._new([_dot(self._v, column) for column in zip(*o._m)])
        return NotImplemented

    def __rmatmul__(self, o):
        return NotImplemented

    def __neg__(self):
        return Vector._new([-a for a in self._v])

    def __pos__(self):
        return self.copy()

    def __iadd__(self, o):
        r = self.__add__(o)
        if r is NotImplemented:
            return r
        self._v[:] = r._v
        self._write()
        return self

    def __isub__(self, o):
        r = self.__sub__(o)
        if r is NotImplemented:
            return r
        self._v[:] = r._v
        self._write()
        return self

    def __imul__(self, o):
        r = self.__mul__(o)
        if r is NotImplemented:
            return r
        self._v[:] = r._v
        self._write()
        return self

    def __itruediv__(self, o):
        r = self.__truediv__(o)
        if r is NotImplemented:
            return r
        self._v[:] = r._v
        self._write()
        return self

    def __eq__(self, o):
        if isinstance(o, Vector):
            return self._v == o._v
        return NotImplemented

    def __ne__(self, o):
        r = self.__eq__(o)
        return r if r is NotImplemented else not r

    def __lt__(self, o):
        return self.length < o.length

    def __gt__(self, o):
        return self.length > o.length

    __hash__ = None

    @property
    def length(self):
        return math.sqrt(_dot(self._v, self._v))

    def dot(self, o):
        vals = o._v if isinstance(o, Vector) else array("f", _seq(o))
        if len(vals) != len(self._v):
            raise ValueError("Vector.dot(other), invalid size")
        return _dot(self._v, vals)

    def cross(self, o):
        a = self._v
        b = o._v if isinstance(o, Vector) else array("f", _seq(o))
        if len(a) == 2 and len(b) == 2:
            return a[0] * b[1] - a[1] * b[0]
        if len(a) != 3 or len(b) != 3:
            raise ValueError("Vector must be 3D or 2D")
        p = array("f", (a[1] * b[2], a[2] * b[1], a[2] * b[0], a[0] * b[2], a[0] * b[1], a[1] * b[0]))
        return Vector._new([p[0] - p[1], p[2] - p[3], p[4] - p[5]])

    def normalized(self):
        v = self.copy()
        v.normalize()
        return v

    def normalize(self):
        l = _f32(math.sqrt(math.fsum(a * a for a in self._v)))
        k = _f32(1 / l) if l * l > 1e-35 else 0.0
        self._v[:] = array("f", [a * k for a in self._v])
        self._write()

    def to_track_quat(self, track="Z", up="Y"):
        if track.lstrip("-") not in ("X", "Y", "Z") or len(track) > 2:
            raise ValueError("only X, -X, Y, -Y, Z or -Z for track axis")
        if up not in ("X", "Y", "Z"):
            raise ValueError("only X, Y or Z for up axis")
        if track[-1] == up:
            raise ValueError("Can't have the same axis for track and up")
        if len(self._v) != 3:
            raise ValueError("only for 3D vectors")
        return _tracked(self._v, track, up)

    def freeze(self):
        return self


for _n in (2, 3, 4):
    for _ks in permutations(range(4), _n):
        setattr(Vector, "".join("xyzw"[_k] for _k in _ks), _components(_ks))


class Euler(_Bound):
    __slots__ = ("_v", "_owner", "_order", "_was")

    def __init__(self, angles=(0.0, 0.0, 0.0), order="XYZ"):
        vals = _seq(angles, "Euler")
        if len(vals) != 3:
            raise ValueError("mathutils.Euler(): sequence of length 3 expected")
        if order not in ("XYZ", "XZY", "YXZ", "YZX", "ZXY", "ZYX"):
            raise ValueError(f"Euler(): invalid order '{order}'")
        object.__setattr__(self, "_v", array("f", vals))
        object.__setattr__(self, "_owner", None)
        object.__setattr__(self, "_order", order)

    @classmethod
    def _new(cls, vals, order="XYZ", owner=None):
        e = cls.__new__(cls)
        object.__setattr__(e, "_v", array("f", vals))
        object.__setattr__(e, "_owner", owner)
        object.__setattr__(e, "_order", order)
        if owner is not None:
            _hold(e)
        return e

    def __len__(self):
        return 3

    def __iter__(self):
        return iter(self._v.tolist())

    def __getitem__(self, i):
        if isinstance(i, slice):
            return tuple(self._v.tolist()[i])
        return self._v[i]

    def __setitem__(self, i, value):
        if isinstance(i, slice):
            vals = self._v.tolist()
            vals[i] = _seq(value)
            self._v[:] = array("f", vals)
        else:
            self._v[i] = float(value)
        self._write()

    def __getattr__(self, name):
        if name == "_v":
            return self._again()
        if name in ("x", "y", "z"):
            return self._v["xyz".index(name)]
        if name == "order":
            return self._order
        raise AttributeError(f"'Euler' object has no attribute '{name}'")

    def __setattr__(self, name, value):
        if name in ("x", "y", "z"):
            self._v["xyz".index(name)] = float(value)
            self._write()
            return
        if name == "order":
            object.__setattr__(self, "_order", value)
            return
        raise AttributeError(f"'Euler' object attribute '{name}' is read-only")

    def __repr__(self):
        return f"Euler({tuple(self._v)}, '{self._order}')"

    def __str__(self):
        return f"<Euler ({_named('xyz', self._v)}), order='{self._order}'>"

    def __eq__(self, o):
        return isinstance(o, Euler) and self._v == o._v and self._order == o._order

    __hash__ = None

    def copy(self):
        return Euler._new(self._v, self._order)

    def to_matrix(self):
        m = [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]]
        for axis in _axes(self._order):
            c, s = math.cos(self._v[axis]), math.sin(self._v[axis])
            # A turn about one axis mixes the rows of the two others
            p, q = (axis + 1) % 3, (axis + 2) % 3
            m[p], m[q] = [c * a - s * b for a, b in zip(m[p], m[q])], [s * a + c * b for a, b in zip(m[p], m[q])]
        return Matrix._new(m)

    def to_quaternion(self):
        q = [1.0, 0.0, 0.0, 0.0]
        for axis in _axes(self._order):
            half = self._v[axis] / 2
            c, s = math.cos(half), math.sin(half)
            # Half a turn's sine moves each part into the one the axis leads to
            a, b, d = 1 + axis, 1 + (axis + 1) % 3, 1 + (axis + 2) % 3
            q[0], q[a], q[b], q[d] = c * q[0] - s * q[a], c * q[a] + s * q[0], c * q[b] - s * q[d], c * q[d] + s * q[b]
        return Quaternion._new(q)

    def freeze(self):
        return self


# The sine of half an angle from which on the axis of a quaternion is brought to length 1. Measured in Blender to lie
# between 0.000488 and 0.000598, two sines in a row that 32-bit cosines give; this is the middle
_LEAST_SINE = 0.000543


class Quaternion(_Bound):
    __slots__ = ("_v", "_owner", "_was")

    def __init__(self, seq=(1.0, 0.0, 0.0, 0.0), angle=None):
        if angle is not None:
            vals = _about(array("f", _seq(seq)), _turn(angle))
        else:
            vals = _seq(seq, "Quaternion")
            if len(vals) == 3:
                # An exponential map: a rotation vector
                ang = math.sqrt(sum(a * a for a in vals))
                if ang < 1e-12:
                    vals = [1.0, 0.0, 0.0, 0.0]
                else:
                    s = math.sin(ang / 2) / ang
                    vals = [math.cos(ang / 2), vals[0] * s, vals[1] * s, vals[2] * s]
            elif len(vals) != 4:
                raise ValueError("mathutils.Quaternion(): sequence of length 4 expected")
        object.__setattr__(self, "_v", array("f", vals))
        object.__setattr__(self, "_owner", None)

    @classmethod
    def _new(cls, vals, owner=None):
        q = cls.__new__(cls)
        object.__setattr__(q, "_v", array("f", vals))
        object.__setattr__(q, "_owner", owner)
        if owner is not None:
            _hold(q)
        return q

    def __len__(self):
        return 4

    def __iter__(self):
        return iter(self._v.tolist())

    def __getitem__(self, i):
        if isinstance(i, slice):
            return tuple(self._v.tolist()[i])
        return self._v[i]

    def __setitem__(self, i, value):
        self._v[i] = float(value)
        self._write()

    def __getattr__(self, name):
        if name == "_v":
            return self._again()
        if name in ("w", "x", "y", "z"):
            return self._v["wxyz".index(name)]
        if name == "angle":
            return 2 * _acos(self.normalized()._v[0])
        if name == "axis":
            w, x, y, z = self.normalized()._v
            s = _f32(math.sin(_acos(w)))
            axis = (x / s, y / s, z / s) if s >= _LEAST_SINE else (x, y, z)
            return Vector(axis if any(axis) else (0.0, 1.0, 0.0))
        if name == "magnitude":
            return _f32(math.sqrt(_sum32([a * a for a in self._v])))
        raise AttributeError(f"'Quaternion' object has no attribute '{name}'")

    def __setattr__(self, name, value):
        if name in ("w", "x", "y", "z"):
            self._v["wxyz".index(name)] = float(value)
            self._write()
            return
        raise AttributeError(f"'Quaternion' object attribute '{name}' is read-only")

    def __repr__(self):
        return f"Quaternion({tuple(self._v)})"

    def __str__(self):
        return f"<Quaternion ({_named('wxyz', self._v)})>"

    def __eq__(self, o):
        return isinstance(o, Quaternion) and self._v == o._v

    __hash__ = None

    def copy(self):
        return Quaternion._new(self._v)

    def normalized(self):
        # Down to the last square that 32 bits hold in full
        q = _unit(self._v, 2 ** -126)
        return Quaternion._new(q if any(q) else [0.0, 1.0, 0.0, 0.0])

    def normalize(self):
        self._v[:] = self.normalized()._v
        self._write()

    def conjugated(self):
        w, x, y, z = self._v
        return Quaternion._new([w, -x, -y, -z])

    def inverted(self):
        k = _f32(1 / _sum32([a * a for a in self._v]))
        w, x, y, z = self._v
        return Quaternion._new([w * k, -x * k, -y * k, -z * k])

    def to_matrix(self):
        w, x, y, z = (math.sqrt(2) * a for a in self._v)
        return Matrix((
            (1 - y * y - z * z, x * y - w * z, x * z + w * y),
            (x * y + w * z, 1 - x * x - z * z, y * z - w * x),
            (x * z - w * y, y * z + w * x, 1 - x * x - y * y),
        ))

    def to_euler(self, order="XYZ", euler_compat=None):
        return self.normalized().to_matrix().to_euler(order, euler_compat)

    def dot(self, o):
        return sum(a * b for a, b in zip(self._v, o))

    def __add__(self, o):
        return Quaternion._new([a + b for a, b in zip(self._v, o._v)]) if isinstance(o, Quaternion) else NotImplemented

    def __sub__(self, o):
        return Quaternion._new([a - b for a, b in zip(self._v, o._v)]) if isinstance(o, Quaternion) else NotImplemented

    def __pos__(self):
        return self.copy()

    def __matmul__(self, o):
        if isinstance(o, Quaternion):
            w1, x1, y1, z1 = self._v
            w2, x2, y2, z2 = o._v
            return Quaternion._new([
                _sum32((w1 * w2, -x1 * x2, -y1 * y2, -z1 * z2)),
                _sum32((w1 * x2, x1 * w2, y1 * z2, -z1 * y2)),
                _sum32((w1 * y2, y1 * w2, z1 * x2, -x1 * z2)),
                _sum32((w1 * z2, z1 * w2, x1 * y2, -y1 * x2)),
            ])
        if isinstance(o, Vector):
            return Vector._new((self @ Quaternion._new([0.0, *o._v]) @ self.conjugated())._v[1:])
        return NotImplemented

    def __mul__(self, o):
        if isinstance(o, (int, float)):
            return Quaternion._new([a * o for a in self._v])
        if isinstance(o, Quaternion):
            return Quaternion._new([a * b for a, b in zip(self._v, o._v)])
        return NotImplemented

    __rmul__ = __mul__

    def __neg__(self):
        return Quaternion._new([-a for a in self._v])

    def freeze(self):
        return self


class Color(_Bound):
    __slots__ = ("_v", "_owner", "_was")

    def __init__(self, rgb=(0.0, 0.0, 0.0)):
        vals = _seq(rgb, "Color")
        if len(vals) != 3:
            raise ValueError("mathutils.Color(): sequence of length 3 expected")
        object.__setattr__(self, "_v", array("f", vals))
        object.__setattr__(self, "_owner", None)

    @classmethod
    def _new(cls, vals, owner=None):
        c = cls.__new__(cls)
        object.__setattr__(c, "_v", array("f", vals))
        object.__setattr__(c, "_owner", owner)
        if owner is not None:
            _hold(c)
        return c

    def __len__(self):
        return 3

    def __iter__(self):
        return iter(self._v.tolist())

    def __getitem__(self, i):
        if isinstance(i, slice):
            return tuple(self._v.tolist()[i])
        return self._v[i]

    def __setitem__(self, i, value):
        if isinstance(i, slice):
            vals = self._v.tolist()
            vals[i] = _seq(value)
            self._v[:] = array("f", vals)
        else:
            self._v[i] = float(value)
        self._write()

    def __getattr__(self, name):
        if name == "_v":
            return self._again()
        if name in ("r", "g", "b"):
            return self._v["rgb".index(name)]
        if name in ("h", "s", "v"):
            return self.hsv["hsv".index(name)]
        raise AttributeError(f"'Color' object has no attribute '{name}'")

    def __setattr__(self, name, value):
        if name in ("r", "g", "b"):
            self._v["rgb".index(name)] = float(value)
            self._write()
            return
        if name in ("h", "s", "v", "hsv"):
            if name == "hsv":
                hsv = _seq(value, "Color")
            else:
                hsv = list(self.hsv)
                hsv["hsv".index(name)] = float(value)
            import colorsys
            self._set(colorsys.hsv_to_rgb(*[max(0.0, min(1.0, x)) for x in hsv]))
            return
        raise AttributeError(f"'Color' object attribute '{name}' is read-only")

    def __repr__(self):
        return f"Color({tuple(self._v)})"

    def __str__(self):
        return f"<Color ({_named('rgb', self._v)})>"

    def __eq__(self, o):
        return isinstance(o, Color) and self._v == o._v

    __hash__ = None

    def copy(self):
        return Color._new(self._v)

    def freeze(self):
        return self

    def __add__(self, o):
        return Color._new([a + b for a, b in zip(self._v, o._v)]) if isinstance(o, Color) else NotImplemented

    def __sub__(self, o):
        return Color._new([a - b for a, b in zip(self._v, o._v)]) if isinstance(o, Color) else NotImplemented

    def __mul__(self, k):
        return Color._new([a * k for a in self._v]) if isinstance(k, (int, float)) else NotImplemented

    __rmul__ = __mul__

    def __truediv__(self, k):
        return Color._new([a / k for a in self._v]) if isinstance(k, (int, float)) else NotImplemented

    def __neg__(self):
        return Color._new([-a for a in self._v])

    def __pos__(self):
        return self.copy()


def _row(m, r):
    """A row of a matrix: the vector has the matrix's own numbers"""

    def place(v=None):
        if v is None:
            return m._m[r]
        m._write()

    v = Vector.__new__(Vector)
    v._v = m._m[r]
    v._owner = place
    if m._owner is not None:
        _hold(v)
    return v


def _column(m, c, n=None):
    """A column of a matrix, or its first numbers, as a vector that is the place itself"""

    def place(v=None):
        if v is None:
            return array("f", [row[c] for row in m._m[:n]])
        for row, x in zip(m._m, v._v):
            row[c] = x
        m._write()

    return Vector._new(place(), place)


class Matrix(_Bound):
    __slots__ = ("_m", "_owner", "_was")
    _slot = "_m"

    def __init__(self, rows=None):
        if rows is None:
            rows = ((1, 0, 0, 0), (0, 1, 0, 0), (0, 0, 1, 0), (0, 0, 0, 1))
        rs = [_seq(r, "Matrix") for r in rows]
        if not 2 <= len(rs) <= 4 or any(len(r) != len(rs[0]) for r in rs) or not 2 <= len(rs[0]) <= 4:
            raise ValueError("Matrix(): expects 2-4 rows of 2-4 numbers")
        object.__setattr__(self, "_m", [array("f", r) for r in rs])
        object.__setattr__(self, "_owner", None)

    @classmethod
    def _new(cls, rows, owner=None):
        m = cls.__new__(cls)
        object.__setattr__(m, "_m", [array("f", r) for r in rows])
        object.__setattr__(m, "_owner", owner)
        if owner is not None:
            _hold(m)
        return m

    def __getattr__(self, name):
        if name == "_m":
            return self._again()
        raise AttributeError(f"'Matrix' object has no attribute '{name}'")

    def _write(self):
        if self._owner is not None:
            self._owner(self)
        elif _held:
            # Its columns
            _let_go()

    def _become(self, m):
        """The numbers of another in place of its own, which its rows have too"""
        for row, new in zip(self._m, m._m):
            row[:] = new
        self._write()

    @property
    def row_size_(self):
        return len(self._m)

    @property
    def col_size_(self):
        return len(self._m[0])

    def _rows(self):
        return [r.tolist() for r in self._m]

    @classmethod
    def Identity(cls, size):
        return cls._new([[1.0 if r == c else 0.0 for c in range(size)] for r in range(size)])

    @classmethod
    def Translation(cls, v):
        v = _seq(v)
        if len(v) not in (2, 3):
            raise ValueError("Matrix.Translation(): expected a 2D or 3D vector")
        v = v + [0.0] * (3 - len(v))
        return cls._new([[1, 0, 0, v[0]], [0, 1, 0, v[1]], [0, 0, 1, v[2]], [0, 0, 0, 1]])

    @classmethod
    def Scale(cls, factor, size, axis=None):
        if axis is None:
            m = cls.Identity(size)
            for i in range(min(size, 3)):
                m._m[i][i] = factor
            return m
        a = Vector(axis).normalized()
        n = len(a)
        rows = [[(1.0 if r == c else 0.0) + (factor - 1) * a[r] * a[c] for c in range(n)] for r in range(n)]
        m = cls._new(rows)
        return m.to_4x4() if size == 4 else m

    @classmethod
    def Diagonal(cls, v):
        v = _seq(v)
        return cls._new([[v[r] if r == c else 0.0 for c in range(len(v))] for r in range(len(v))])

    @classmethod
    def Rotation(cls, angle, size, axis=None):
        angle = _turn(angle)
        c, s = _f32(math.cos(angle)), _f32(math.sin(angle))
        if size == 2:
            return cls._new([[c, -s], [s, c]])
        if axis is None:
            raise ValueError("Matrix.Rotation(): axis of rotation for 3d and 4d matrices is required")
        if isinstance(axis, str):
            if axis == "X":
                m3 = [[1, 0, 0], [0, c, -s], [0, s, c]]
            elif axis == "Y":
                m3 = [[c, 0, s], [0, 1, 0], [-s, 0, c]]
            elif axis == "Z":
                m3 = [[c, -s, 0], [s, c, 0], [0, 0, 1]]
            else:
                raise ValueError("Matrix.Rotation(): axis must be 'X', 'Y', 'Z' or a vector")
        else:
            n = _unit(array("f", _seq(axis)))
            if not any(n):
                c = 1.0
            t = _f32(1 - c)
            x, y, z = array("f", [a * s for a in n])
            (xx, xy, xz), (_, yy, yz), (_, _, zz) = (array("f", [a * t for a in array("f", [a * b for b in n])]) for a in n)
            m3 = [[xx + c, xy - z, xz + y], [xy + z, yy + c, yz - x], [xz - y, yz + x, zz + c]]
        m = cls._new(m3)
        return m.to_4x4() if size == 4 else m

    def __len__(self):
        return len(self._m)

    def __iter__(self):
        return iter([_row(self, r) for r in range(len(self._m))])

    def __getitem__(self, i):
        if isinstance(i, slice):
            return tuple(_row(self, r) for r in range(len(self._m))[i])
        if i < -len(self._m) or i >= len(self._m):
            raise IndexError("matrix[attribute]: array index out of range")
        return _row(self, i % len(self._m))

    def __setitem__(self, i, v):
        vals = _seq(v)
        if len(vals) != self.col_size_:
            raise ValueError("matrix[i] = value: size mismatch")
        self._m[i][:] = array("f", vals)
        self._write()

    def __repr__(self):
        return "Matrix((" + ",\n        ".join(str(tuple(r)) for r in self._m) + "))"

    def __str__(self):
        columns = [[f"{x:.4f}" for x in c] for c in zip(*self._m)]
        rows = zip(*([x.rjust(max(map(len, c))) for x in c] for c in columns))
        return f"<Matrix {len(self._m)}x{len(columns)} " + "\n            ".join(f"({', '.join(r)})" for r in rows) + ">"

    def __eq__(self, o):
        return isinstance(o, Matrix) and self._rows() == o._rows()

    __hash__ = None

    def copy(self):
        return Matrix._new(self._rows())

    __copy__ = copy

    def __deepcopy__(self, memo):
        return self.copy()

    @property
    def translation(self):
        if len(self._m) < 3 or self.col_size_ != 4:
            raise AttributeError("Matrix.translation: matrix must be 4x4")
        return _column(self, 3, 3)

    @translation.setter
    def translation(self, v):
        v = _seq(v)
        for i in range(3):
            self._m[i][3] = v[i]
        self._write()

    def __setattr__(self, name, value):
        if name == "translation":
            Matrix.translation.fset(self, value)
            return
        raise AttributeError(f"'Matrix' object attribute '{name}' is read-only")

    def __matmul__(self, o):
        if isinstance(o, Matrix):
            if self.col_size_ != o.row_size_:
                raise ValueError("matrix1 * matrix2: matrix1 number of columns and the matrix2 number of rows must be the same")
            columns = list(zip(*o._m))
            return Matrix._new([[_dot(row, column) for column in columns] for row in self._m])
        if isinstance(o, (Vector, tuple, list)):
            v = o._v if isinstance(o, Vector) else array("f", _seq(o))
            n = self.col_size_
            if len(v) == n:
                return Vector._new([_dot(row, v) for row in self._m])
            if (len(v), n) in ((3, 4), (2, 3)):
                v = (*v, 1.0)
                return Vector._new([_dot(row, v) for row in self._m[:n - 1]])
            raise ValueError("matrix @ vector: len(matrix.col) and len(vector) must be the same, except for 4x4 matrix @ 3D vector")
        if isinstance(o, Quaternion):
            return self @ o.to_matrix().to_4x4() if self.col_size_ == 4 else self @ o.to_matrix()
        return NotImplemented

    def __imatmul__(self, o):
        r = self.__matmul__(o)
        if r is NotImplemented:
            return r
        self._become(r)
        return self

    def __mul__(self, o):
        if isinstance(o, (int, float)):
            o = _f32(o)
            return Matrix._new([[x * o for x in r] for r in self._m])
        if isinstance(o, Matrix):
            return Matrix._new([[a * b for a, b in zip(r1, r2)] for r1, r2 in zip(self._m, o._m)])
        return NotImplemented

    __rmul__ = __mul__

    def __add__(self, o):
        return Matrix._new([[a + b for a, b in zip(r1, r2)] for r1, r2 in zip(self._m, o._m)])

    def __sub__(self, o):
        return Matrix._new([[a - b for a, b in zip(r1, r2)] for r1, r2 in zip(self._m, o._m)])

    def __neg__(self):
        return self * -1.0

    def transposed(self):
        return Matrix._new([[self._m[r][c] for r in range(self.row_size_)] for c in range(self.col_size_)])

    def to_3x3(self):
        return Matrix._new([[self._m[r][c] if r < self.row_size_ and c < self.col_size_ else (1.0 if r == c else 0.0) for c in range(3)] for r in range(3)])

    def to_4x4(self):
        return Matrix._new([[self._m[r][c] if r < self.row_size_ and c < self.col_size_ else (1.0 if r == c else 0.0) for c in range(4)] for r in range(4)])

    def normalized(self):
        # A 4x4 matrix's last column stays, and its last row takes the scale of the other rows
        n = min(3, self.col_size_)
        rows = self._rows()
        for c in range(n):
            square = _sum32([row[c] * row[c] for row in rows[:3]])
            k = _f32(1 / _f32(math.sqrt(square))) if square > 1e-35 else 0.0
            for row in rows:
                row[c] *= k
        return Matrix._new(rows)

    def __invert__(self):
        return self.inverted()

    def to_euler(self, order="XYZ", euler_compat=None):
        i, j, k = _axes(order)
        cols = [_unit([row[c] for row in self._m[:3]]) for c in range(3)]
        # The axes of three of the orders are left-handed: the same matrix with the angles the other way
        hand = 1 if (i + 1) % 3 == j else -1
        level = _f32(math.hypot(cols[i][i], cols[i][j]))

        def angles(side):
            return [math.atan2(side * cols[j][k], side * cols[k][k]), math.atan2(-cols[i][k], side * level), math.atan2(side * cols[i][j], side * cols[i][i])]
        # Where the first and the last turn about one axis, only the first is told
        sets = [angles(1), angles(-1)] if level > _ONE_AXIS else [[math.atan2(-cols[k][j], cols[j][j]), math.atan2(-cols[i][k], level), 0.0]]
        turned = []
        for told in sets:
            e = [0.0, 0.0, 0.0]
            for axis, a in zip((i, j, k), told):
                e[axis] = _f32(hand * a)
            turned.append(e)
        near = list(euler_compat._v) if euler_compat is not None else [0.0, 0.0, 0.0]
        if euler_compat is not None:
            turned = [_continuous(e, near) for e in turned]
        return Euler._new(min(turned, key=lambda e: sum(abs(a - b) for a, b in zip(e, near))), order)

    def freeze(self):
        return self


def _rotation(o):
    """A rotation given as an Euler, a quaternion or a matrix, as a 3x3 matrix"""
    if isinstance(o, Matrix):
        return o.to_3x3()
    if isinstance(o, (Euler, Quaternion)):
        return o.to_matrix()
    raise TypeError("rotate(other): expected an Euler, Quaternion or Matrix")


# How far a vector may lean, as a sine, for Blender to take it as upright when Z is to point along it
_UPRIGHT = 0.0000707


def _tracked(v, track, up):
    """The rotation that points an axis along a vector, with another as near to world Z as it can be"""
    v = _unit(v)
    if not any(v):
        return Quaternion._new([1.0, 0.0, 0.0, 0.0])
    way = -1.0 if track[0] == "-" else 1.0
    axis = [float(c == track[-1]) for c in "XYZ"]
    x, y, z = v
    level = math.hypot(x, y)
    already = z * way > 0
    if axis[2] and level < _UPRIGHT:
        # No side is nearer to world Z: these are the ones that Blender ends up with
        if already and up == "X":
            top = [-1.0, 0.0, 0.0]
        else:
            top = [0.0, 1.0 if already and math.copysign(1.0, x) != way else -1.0, 0.0]
    elif not level:
        # As if it leaned a little towards the axis
        top = [-z * way * a for a in axis]
    else:
        top = [-x * z, -y * z, level * level]
    # The shortest turn that points the axis there, and then one about it
    first = Vector._new(axis).rotation_difference([way * a for a in v])
    side, along = first @ Vector._new([float(c == up) for c in "XYZ"]), Vector._new(v)
    top = Vector._new(top)
    return Quaternion._new(_about(v, math.atan2(along.dot(side.cross(top)), side.dot(top)))) @ first


# The cosine of the middle angle up to which the two others turn about the same axis
_ONE_AXIS = 3.75e-5


def _axes(order):
    return ["XYZ".index(c) for c in order]


def _continuous(e, old):
    """Angles moved by whole turns to lie next to others"""
    turn = _f32(2 * math.pi)
    return [_f32(a - _f32(round((a - b) / turn) * turn)) if abs(a - b) > math.pi else a for a, b in zip(e, old)]


for _cls, _names in (
    (Vector, "Fill Range Linspace Repeat _resize resize resize_2d resize_3d resize_4d orthogonal angle_signed slerp to_tuple length_squared magnitude resized to_2d to_3d to_4d zero negate lerp angle project reflect rotate rotation_difference"),
    (Euler, "to_tuple zero rotate_axis rotate make_compatible"),
    (Quaternion, "to_axis_angle rotation_difference conjugate negate identity cross rotate make_compatible to_exponential_map to_swing_twist slerp invert"),
    (Color, "hsv from_scene_linear_to_srgb from_srgb_to_scene_linear from_scene_linear_to_rec709_linear from_rec709_linear_to_scene_linear"),
    (Matrix, "OrthoProjection Shear LocRotScale is_negative is_orthogonal median_scale transpose to_2x2 determinant inverted inverted_safe invert invert_safe identity normalize rotate resize_4x4 to_translation adjugated adjugate is_identity is_orthogonal_axis_vectors to_scale to_quaternion decompose lerp zero col row"),
):
    for _name in _names.split():
        setattr(_cls, _name, _Later(_cls, _name))


def __getattr__(name):
    """geometry, kdtree, bvhtree, interpolate and noise, read when they are first used"""
    if name in _SUBMODULES:
        import importlib
        return importlib.import_module(f"mathutils.{name}")
    raise AttributeError(f"module 'mathutils' has no attribute '{name}'")


_SUBMODULES = ("geometry", "kdtree", "bvhtree", "interpolate", "noise")
