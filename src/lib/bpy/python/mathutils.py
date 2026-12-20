"""mathutils as Blender 5.3 has it: values are 32-bit floats, as Blender stores them.

A value read from a bpy property (obj.location, vert.co) is bound to it: changing the value changes the property.
"""
import math
from array import array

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


class _Bound:
    __slots__ = ()

    def _write(self):
        owner = self._owner
        if owner is not None:
            owner(self)


class Vector(_Bound):
    __slots__ = ("_v", "_owner")

    def __init__(self, seq=(0.0, 0.0, 0.0)):
        vals = _seq(seq)
        if not 2 <= len(vals) <= 4 and len(vals) != 0:
            if len(vals) > 4:
                pass
        object.__setattr__(self, "_v", array("f", vals))
        object.__setattr__(self, "_owner", None)

    @classmethod
    def _new(cls, vals, owner=None):
        v = cls.__new__(cls)
        object.__setattr__(v, "_v", array("f", vals))
        object.__setattr__(v, "_owner", owner)
        return v

    @classmethod
    def Fill(cls, size, fill=0.0):
        return cls([fill] * size)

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

    def __getattr__(self, name):
        idx = "xyzw"
        if name and all(c in idx for c in name):
            ks = [idx.index(c) for c in name]
            if any(k >= len(self._v) for k in ks):
                raise AttributeError(f"Vector.{name}: invalid for a vector of size {len(self._v)}")
            if len(ks) == 1:
                return self._v[ks[0]]
            return Vector._new([self._v[k] for k in ks])
        raise AttributeError(f"'Vector' object has no attribute '{name}'")

    def __setattr__(self, name, value):
        idx = "xyzw"
        if name and all(c in idx for c in name):
            ks = [idx.index(c) for c in name]
            if any(k >= len(self._v) for k in ks):
                raise AttributeError(f"Vector.{name}: invalid for a vector of size {len(self._v)}")
            if len(ks) == 1:
                self._v[ks[0]] = float(value)
            else:
                vals = _seq(value)
                if len(vals) != len(ks):
                    raise AttributeError(f"Vector.{name} = value: size mismatch")
                for k, x in zip(ks, vals):
                    self._v[k] = x
            self._write()
            return
        raise AttributeError(f"'Vector' object attribute '{name}' is read-only")

    def __repr__(self):
        return "Vector((" + ", ".join(f"{x:.4f}" for x in self._v) + "))"

    __str__ = __repr__

    def to_tuple(self, precision=-1):
        if precision == -1:
            return tuple(self._v.tolist())
        return tuple(round(x, precision) for x in self._v)

    def copy(self):
        return Vector._new(self._v)

    __copy__ = copy

    def __deepcopy__(self, memo):
        return self.copy()

    def _other(self, o, op):
        if isinstance(o, Vector):
            vals = o._v.tolist()
        elif isinstance(o, (tuple, list)):
            vals = _seq(o)
        else:
            return None
        if len(vals) != len(self._v):
            raise ValueError(f"Vector {op} Vector: vectors must have the same dimensions for this operation")
        return vals

    def __add__(self, o):
        vals = self._other(o, "+")
        if vals is None:
            return NotImplemented
        return Vector._new([a + b for a, b in zip(self._v, vals)])

    def __radd__(self, o):
        return self.__add__(o)

    def __sub__(self, o):
        vals = self._other(o, "-")
        if vals is None:
            return NotImplemented
        return Vector._new([a - b for a, b in zip(self._v, vals)])

    def __rsub__(self, o):
        vals = self._other(o, "-")
        if vals is None:
            return NotImplemented
        return Vector._new([b - a for a, b in zip(self._v, vals)])

    def __mul__(self, o):
        if isinstance(o, (int, float)):
            return Vector._new([a * o for a in self._v])
        vals = self._other(o, "*")
        if vals is None:
            return NotImplemented
        return Vector._new([a * b for a, b in zip(self._v, vals)])

    def __rmul__(self, o):
        if isinstance(o, (int, float)):
            return Vector._new([a * o for a in self._v])
        return NotImplemented

    def __truediv__(self, o):
        if isinstance(o, (int, float)):
            if o == 0:
                raise ZeroDivisionError("Vector division: divide by zero error")
            return Vector._new([a / o for a in self._v])
        return NotImplemented

    def __matmul__(self, o):
        if isinstance(o, Vector):
            return self.dot(o)
        if isinstance(o, Matrix):
            # A row vector times a matrix
            n = len(self._v)
            if o.row_size_ != n:
                raise ValueError("vector @ matrix: size mismatch")
            return Vector._new([sum(self._v[r] * o._m[r][c] for r in range(n)) for c in range(o.col_size_)])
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
        return math.sqrt(sum(a * a for a in self._v))

    @property
    def length_squared(self):
        return sum(a * a for a in self._v)

    @property
    def magnitude(self):
        return self.length

    def dot(self, o):
        vals = _seq(o)
        if len(vals) != len(self._v):
            raise ValueError("Vector.dot(other), invalid size")
        return sum(a * b for a, b in zip(self._v, vals))

    def cross(self, o):
        a = self._v
        b = _seq(o)
        if len(a) == 2 and len(b) == 2:
            return a[0] * b[1] - a[1] * b[0]
        if len(a) != 3 or len(b) != 3:
            raise ValueError("Vector must be 3D or 2D")
        return Vector._new([a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]])

    def normalized(self):
        v = self.copy()
        v.normalize()
        return v

    def normalize(self):
        l = self.length
        if l > 1e-35:
            self._v[:] = array("f", [a / l for a in self._v])
        self._write()

    def resized(self, size):
        vals = self._v.tolist()[:size]
        return Vector._new(vals + [0.0] * (size - len(vals)))

    def to_2d(self):
        return self.resized(2)

    def to_3d(self):
        return self.resized(3)

    def to_4d(self):
        v = self.resized(4)
        if len(self._v) < 4:
            v._v[3] = 1.0
        return v

    def zero(self):
        for i in range(len(self._v)):
            self._v[i] = 0.0
        self._write()

    def negate(self):
        self._v[:] = array("f", [-a for a in self._v])
        self._write()

    def lerp(self, o, factor):
        vals = _seq(o)
        return Vector._new([a + (b - a) * factor for a, b in zip(self._v, vals)])

    def angle(self, o, fallback=None):
        b = Vector(o)
        la, lb = self.length, b.length
        if la == 0 or lb == 0:
            if fallback is not None:
                return fallback
            raise ValueError("Vector.angle(other): zero length vectors have no valid angle")
        d = self.dot(b) / (la * lb)
        return math.acos(max(-1.0, min(1.0, d)))

    def project(self, o):
        b = Vector(o)
        d = b.dot(b)
        if d == 0:
            return Vector._new([0.0] * len(self._v))
        return b * (self.dot(b) / d)

    def reflect(self, mirror):
        n = Vector(mirror).normalized()
        return self - n * (2 * self.dot(n))

    def rotate(self, other):
        m = other.to_matrix() if not isinstance(other, Matrix) else other.to_3x3()
        r = m @ self
        self._v[:] = r._v
        self._write()

    def rotation_difference(self, o):
        """The shortest rotation from this vector to another (Blender's rotation_between_vecs_to_quat)"""
        a = self.normalized()
        b = Vector(o).normalized()
        axis = a.cross(b)
        if axis.length > 1e-12:
            axis.normalize()
            ang = math.acos(max(-1.0, min(1.0, a.dot(b))))
            return Quaternion(axis, ang)
        if a.dot(b) > 0:
            return Quaternion((1.0, 0.0, 0.0, 0.0))
        # Opposite: half a turn about an axis perpendicular to a
        ortho = Vector((1.0, 0.0, 0.0)) if abs(a.x) < 0.9 else Vector((0.0, 1.0, 0.0))
        axis = a.cross(ortho).normalized()
        return Quaternion(axis, math.pi)

    def to_track_quat(self, track="Z", up="Y"):
        # Blender's vec_to_quat
        axes = {"X": 0, "Y": 1, "Z": 2, "-X": 3, "-Y": 4, "-Z": 5}
        if track not in axes:
            raise ValueError("only X, -X, Y, -Y, Z or -Z for track axis")
        if up not in ("X", "Y", "Z"):
            raise ValueError("only X, Y or Z for up axis")
        axis = axes[track]
        upflag = axes[up]
        if axis % 3 == upflag:
            raise ValueError("Can't have the same axis for track and up")
        if len(self) != 3:
            raise ValueError("only for 3D vectors")
        l = math.sqrt(sum(c * c for c in self))
        if l == 0.0:
            return Quaternion()
        t = [c / l for c in self]
        if axis > 2:
            axis -= 3
            t = [-c for c in t]
        eps = 1e-4
        if axis == 0:
            nor = [0.0, -t[2], t[1]]
            if abs(t[1]) + abs(t[2]) < eps:
                nor[1] = 1.0
            co = t[0]
        elif axis == 1:
            nor = [t[2], 0.0, -t[0]]
            if abs(t[0]) + abs(t[2]) < eps:
                nor[2] = 1.0
            co = t[1]
        else:
            nor = [-t[1], t[0], 0.0]
            if abs(t[0]) + abs(t[1]) < eps:
                nor[0] = 1.0
            co = t[2]
        angle = math.acos(max(-1.0, min(1.0, co)))
        q = Quaternion(Vector(nor).normalized(), angle)
        if axis != upflag:
            m = q.to_matrix()
            fp = [m[0][2], m[1][2], m[2][2]]
            if axis == 0:
                a = 0.5 * math.atan2(fp[2], fp[1]) if upflag == 1 else -0.5 * math.atan2(fp[1], fp[2])
            elif axis == 1:
                a = -0.5 * math.atan2(fp[2], fp[0]) if upflag == 0 else 0.5 * math.atan2(fp[0], fp[2])
            else:
                a = 0.5 * math.atan2(-fp[1], -fp[0]) if upflag == 0 else -0.5 * math.atan2(-fp[0], -fp[1])
            si = math.sin(a)
            q = Quaternion((math.cos(a), t[0] * si, t[1] * si, t[2] * si)) @ q
        return q

    def freeze(self):
        return self

    @property
    def is_frozen(self):
        return False

    @property
    def is_wrapped(self):
        return False

    @property
    def owner(self):
        return None


class Euler(_Bound):
    __slots__ = ("_v", "_owner", "_order")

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
        return "Euler((" + ", ".join(f"{x:.4f}" for x in self._v) + f"), '{self._order}')"

    __str__ = __repr__

    def __eq__(self, o):
        return isinstance(o, Euler) and self._v == o._v and self._order == o._order

    __hash__ = None

    def copy(self):
        return Euler._new(self._v, self._order)

    def to_tuple(self, precision=-1):
        return tuple(self._v.tolist()) if precision == -1 else tuple(round(x, precision) for x in self._v)

    def to_matrix(self):
        x, y, z = self._v
        rot = {
            "X": Matrix.Rotation(x, 3, "X"),
            "Y": Matrix.Rotation(y, 3, "Y"),
            "Z": Matrix.Rotation(z, 3, "Z"),
        }
        m = Matrix.Identity(3)
        for ax in self._order:
            m = rot[ax] @ m
        return m

    def to_quaternion(self):
        return self.to_matrix().to_quaternion()

    def zero(self):
        self._v[:] = array("f", [0.0, 0.0, 0.0])
        self._write()

    def rotate_axis(self, axis, angle):
        raise _unsupported("Euler.rotate_axis()", "Add the angle to the component, or build the rotation with Matrix.Rotation.")

    def freeze(self):
        return self


class Quaternion(_Bound):
    __slots__ = ("_v", "_owner")

    def __init__(self, seq=(1.0, 0.0, 0.0, 0.0), angle=None):
        if angle is not None:
            axis = Vector(seq).normalized()
            s = math.sin(angle / 2)
            vals = [math.cos(angle / 2), axis[0] * s, axis[1] * s, axis[2] * s]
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
        if name in ("w", "x", "y", "z"):
            return self._v["wxyz".index(name)]
        if name == "angle":
            return 2 * math.acos(max(-1.0, min(1.0, self._v[0])))
        if name == "axis":
            s = math.sqrt(max(0.0, 1 - self._v[0] ** 2))
            if s < 1e-6:
                return Vector((1.0, 0.0, 0.0))
            return Vector((self._v[1] / s, self._v[2] / s, self._v[3] / s))
        if name == "magnitude":
            return math.sqrt(sum(a * a for a in self._v))
        raise AttributeError(f"'Quaternion' object has no attribute '{name}'")

    def __setattr__(self, name, value):
        if name in ("w", "x", "y", "z"):
            self._v["wxyz".index(name)] = float(value)
            self._write()
            return
        raise AttributeError(f"'Quaternion' object attribute '{name}' is read-only")

    def __repr__(self):
        return "Quaternion((" + ", ".join(f"{x:.4f}" for x in self._v) + "))"

    __str__ = __repr__

    def __eq__(self, o):
        return isinstance(o, Quaternion) and self._v == o._v

    __hash__ = None

    def copy(self):
        return Quaternion._new(self._v)

    def normalized(self):
        l = math.sqrt(sum(a * a for a in self._v))
        if l < 1e-35:
            return Quaternion._new([1.0, 0.0, 0.0, 0.0])
        return Quaternion._new([a / l for a in self._v])

    def normalize(self):
        self._v[:] = self.normalized()._v
        self._write()

    def conjugated(self):
        w, x, y, z = self._v
        return Quaternion._new([w, -x, -y, -z])

    def inverted(self):
        n = sum(a * a for a in self._v)
        w, x, y, z = self._v
        return Quaternion._new([w / n, -x / n, -y / n, -z / n])

    def invert(self):
        self._v[:] = self.inverted()._v
        self._write()

    def to_matrix(self):
        w, x, y, z = self.normalized()._v
        return Matrix((
            (1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y)),
            (2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x)),
            (2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y)),
        ))

    def to_euler(self, order="XYZ", euler_compat=None):
        return self.to_matrix().to_euler(order, euler_compat)

    def to_axis_angle(self):
        return self.axis, self.angle

    def dot(self, o):
        return sum(a * b for a, b in zip(self._v, o))

    def rotation_difference(self, o):
        return self.inverted() @ Quaternion(o)

    def slerp(self, o, factor):
        a = self.normalized()
        b = Quaternion(o).normalized()
        d = a.dot(b)
        if d < 0:
            b = Quaternion._new([-x for x in b._v])
            d = -d
        if d > 0.9995:
            return Quaternion._new([x + (y - x) * factor for x, y in zip(a._v, b._v)]).normalized()
        th = math.acos(d)
        s = math.sin(th)
        wa = math.sin((1 - factor) * th) / s
        wb = math.sin(factor * th) / s
        return Quaternion._new([wa * x + wb * y for x, y in zip(a._v, b._v)])

    def __matmul__(self, o):
        if isinstance(o, Quaternion):
            w1, x1, y1, z1 = self._v
            w2, x2, y2, z2 = o._v
            return Quaternion._new([
                w1 * w2 - x1 * x2 - y1 * y2 - z1 * z2,
                w1 * x2 + x1 * w2 + y1 * z2 - z1 * y2,
                w1 * y2 - x1 * z2 + y1 * w2 + z1 * x2,
                w1 * z2 + x1 * y2 - y1 * x2 + z1 * w2,
            ])
        if isinstance(o, Vector):
            return self.to_matrix() @ o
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
    __slots__ = ("_v", "_owner")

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
        if name in ("r", "g", "b"):
            return self._v["rgb".index(name)]
        raise AttributeError(f"'Color' object has no attribute '{name}'")

    def __setattr__(self, name, value):
        if name in ("r", "g", "b"):
            self._v["rgb".index(name)] = float(value)
            self._write()
            return
        raise AttributeError(f"'Color' object attribute '{name}' is read-only")

    def __repr__(self):
        return "Color((" + ", ".join(f"{x:.4f}" for x in self._v) + "))"

    def __eq__(self, o):
        return isinstance(o, Color) and self._v == o._v

    __hash__ = None

    def copy(self):
        return Color._new(self._v)


class _Row:
    """A row of a matrix: writes go back to the matrix"""

    __slots__ = ("_m", "_r")

    def __init__(self, m, r):
        self._m = m
        self._r = r

    def __len__(self):
        return len(self._m._m[self._r])

    def __iter__(self):
        return iter(list(self._m._m[self._r]))

    def __getitem__(self, c):
        row = self._m._m[self._r]
        if isinstance(c, slice):
            return tuple(row.tolist()[c])
        return row[c]

    def __setitem__(self, c, v):
        self._m._m[self._r][c] = float(v)
        self._m._write()

    def __getattr__(self, name):
        return getattr(Vector._new(self._m._m[self._r]), name)

    def __repr__(self):
        return repr(Vector._new(self._m._m[self._r]))

    def _vec(self):
        return Vector._new(self._m._m[self._r])

    def __add__(self, o):
        return self._vec() + o

    def __sub__(self, o):
        return self._vec() - o

    def __mul__(self, o):
        return self._vec() * o

    def __eq__(self, o):
        return self._vec() == (o._vec() if isinstance(o, _Row) else o)

    __hash__ = None


class Matrix(_Bound):
    __slots__ = ("_m", "_owner")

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
        return m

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
    def Rotation(cls, angle, size, axis):
        c, s = math.cos(angle), math.sin(angle)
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
            x, y, z = Vector(axis).normalized()
            t = 1 - c
            m3 = [
                [c + x * x * t, x * y * t - z * s, x * z * t + y * s],
                [y * x * t + z * s, c + y * y * t, y * z * t - x * s],
                [z * x * t - y * s, z * y * t + x * s, c + z * z * t],
            ]
        if size == 2:
            return cls._new([[c, -s], [s, c]])
        m = cls._new(m3)
        return m.to_4x4() if size == 4 else m

    @classmethod
    def OrthoProjection(cls, axis, size):
        raise _unsupported("Matrix.OrthoProjection()", "Build the matrix from rows.")

    @classmethod
    def Shear(cls, plane, size, factor):
        raise _unsupported("Matrix.Shear()", "Build the matrix from rows.")

    @classmethod
    def LocRotScale(cls, location, rotation, scale):
        t = cls.Translation(location if location is not None else (0, 0, 0))
        if rotation is None:
            r = cls.Identity(4)
        elif isinstance(rotation, Matrix):
            r = rotation.to_4x4()
        else:
            r = rotation.to_matrix().to_4x4()
        s = cls.Diagonal(list(scale) + [1.0]) if scale is not None else cls.Identity(4)
        return t @ r @ s

    def __len__(self):
        return len(self._m)

    def __iter__(self):
        return iter([_Row(self, r) for r in range(len(self._m))])

    def __getitem__(self, i):
        if isinstance(i, slice):
            return tuple(_Row(self, r) for r in range(len(self._m))[i])
        if i < -len(self._m) or i >= len(self._m):
            raise IndexError("matrix[attribute]: array index out of range")
        return _Row(self, i % len(self._m))

    def __setitem__(self, i, v):
        vals = _seq(v)
        if len(vals) != self.col_size_:
            raise ValueError("matrix[i] = value: size mismatch")
        self._m[i][:] = array("f", vals)
        self._write()

    def __repr__(self):
        return "Matrix((" + ",\n        ".join("(" + ", ".join(f"{x:.4f}" for x in r) + ")" for r in self._m) + "))"

    __str__ = __repr__

    def __eq__(self, o):
        return isinstance(o, Matrix) and self._rows() == o._rows()

    __hash__ = None

    def copy(self):
        return Matrix._new(self._rows())

    __copy__ = copy

    def __deepcopy__(self, memo):
        return self.copy()

    @property
    def col(self):
        return tuple(Vector._new([r[c] for r in self._m]) for c in range(self.col_size_))

    @property
    def row(self):
        return tuple(_Row(self, r) for r in range(len(self._m)))

    @property
    def translation(self):
        if len(self._m) < 3 or self.col_size_ != 4:
            raise AttributeError("Matrix.translation: matrix must be 4x4")
        owner = self

        def write(v):
            for i in range(3):
                owner._m[i][3] = v[i]
            owner._write()

        return Vector._new([self._m[0][3], self._m[1][3], self._m[2][3]], write)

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

    @property
    def is_negative(self):
        return self.to_3x3().determinant() < 0

    @property
    def is_orthogonal(self):
        m = self.to_3x3()
        return all(abs(Vector(m.col[i]).dot(m.col[j]) - (1 if i == j else 0)) < 1e-5 for i in range(3) for j in range(3))

    @property
    def median_scale(self):
        s = self.to_scale()
        return (abs(s[0]) + abs(s[1]) + abs(s[2])) / 3

    def __matmul__(self, o):
        if isinstance(o, Matrix):
            if self.col_size_ != o.row_size_:
                raise ValueError("matrix1 * matrix2: matrix1 number of columns and the matrix2 number of rows must be the same")
            return Matrix._new([[sum(self._m[r][k] * o._m[k][c] for k in range(self.col_size_)) for c in range(o.col_size_)] for r in range(self.row_size_)])
        if isinstance(o, (Vector, tuple, list)):
            v = list(o)
            n = self.col_size_
            if len(v) == n:
                return Vector._new([sum(self._m[r][c] * v[c] for c in range(n)) for r in range(self.row_size_)])
            if len(v) == 3 and n == 4:
                out = [sum(self._m[r][c] * v[c] for c in range(3)) + self._m[r][3] for r in range(3)]
                return Vector._new(out)
            if len(v) == 2 and n == 3:
                return Vector._new([sum(self._m[r][c] * v[c] for c in range(2)) + self._m[r][2] for r in range(2)])
            raise ValueError("matrix @ vector: len(matrix.col) and len(vector) must be the same, except for 4x4 matrix @ 3D vector")
        if isinstance(o, Quaternion):
            return self @ o.to_matrix().to_4x4() if self.col_size_ == 4 else self @ o.to_matrix()
        return NotImplemented

    def __imatmul__(self, o):
        r = self.__matmul__(o)
        if r is NotImplemented:
            return r
        object.__setattr__(self, "_m", r._m)
        self._write()
        return self

    def __mul__(self, o):
        if isinstance(o, (int, float)):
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

    def transpose(self):
        object.__setattr__(self, "_m", self.transposed()._m)
        self._write()

    def to_3x3(self):
        return Matrix._new([[self._m[r][c] if r < self.row_size_ and c < self.col_size_ else (1.0 if r == c else 0.0) for c in range(3)] for r in range(3)])

    def to_4x4(self):
        return Matrix._new([[self._m[r][c] if r < self.row_size_ and c < self.col_size_ else (1.0 if r == c else 0.0) for c in range(4)] for r in range(4)])

    def to_2x2(self):
        return Matrix._new([[self._m[r][c] for c in range(2)] for r in range(2)])

    def determinant(self):
        m = self._rows()
        n = len(m)
        if n != len(m[0]):
            raise ValueError("Matrix.determinant(): only square matrices are supported")
        if n == 2:
            return m[0][0] * m[1][1] - m[0][1] * m[1][0]
        if n == 3:
            return (m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]))
        return sum(((-1) ** c) * m[0][c] * Matrix._new([r[:c] + r[c + 1:] for r in m[1:]]).determinant() for c in range(n))

    def inverted(self, fallback=None):
        m = self._rows()
        n = len(m)
        if n != len(m[0]):
            raise ValueError("Matrix.inverted(): only square matrices are supported")
        a = [r[:] + [1.0 if i == j else 0.0 for j in range(n)] for i, r in enumerate(m)]
        for c in range(n):
            p = max(range(c, n), key=lambda r: abs(a[r][c]))
            if abs(a[p][c]) < 1e-12:
                if fallback is not None:
                    return fallback
                raise ValueError("Matrix.inverted(): matrix does not have an inverse")
            a[c], a[p] = a[p], a[c]
            piv = a[c][c]
            a[c] = [x / piv for x in a[c]]
            for r in range(n):
                if r != c:
                    f = a[r][c]
                    a[r] = [x - f * y for x, y in zip(a[r], a[c])]
        return Matrix._new([r[n:] for r in a])

    def inverted_safe(self):
        try:
            return self.inverted()
        except ValueError:
            return Matrix.Identity(len(self._m))

    def invert(self, fallback=None):
        object.__setattr__(self, "_m", self.inverted(fallback)._m)
        self._write()

    def invert_safe(self):
        object.__setattr__(self, "_m", self.inverted_safe()._m)
        self._write()

    def identity(self):
        object.__setattr__(self, "_m", Matrix.Identity(len(self._m))._m)
        self._write()

    def normalized(self):
        m = self.copy()
        for c in range(min(3, m.col_size_)):
            l = math.sqrt(sum(m._m[r][c] ** 2 for r in range(min(3, m.row_size_))))
            if l > 0:
                for r in range(min(3, m.row_size_)):
                    m._m[r][c] /= l
        return m

    def to_scale(self):
        m = self.to_3x3()
        s = [math.sqrt(sum(m._m[r][c] ** 2 for r in range(3))) for c in range(3)]
        if m.determinant() < 0:
            s = [-x for x in s]
        return Vector._new(s)

    def to_quaternion(self):
        m = self.to_3x3().normalized()
        # mat[i][j] in Blender is column i, row j
        def M(i, j):
            return m._m[j][i]
        if M(2, 2) < 0:
            if M(0, 0) > M(1, 1):
                t = 1 + M(0, 0) - M(1, 1) - M(2, 2)
                s = 2 * math.sqrt(t)
                if M(1, 2) < M(2, 1):
                    s = -s
                q = [(M(1, 2) - M(2, 1)) / s, 0.25 * s, (M(0, 1) + M(1, 0)) / s, (M(2, 0) + M(0, 2)) / s]
            else:
                t = 1 - M(0, 0) + M(1, 1) - M(2, 2)
                s = 2 * math.sqrt(t)
                if M(2, 0) < M(0, 2):
                    s = -s
                q = [(M(2, 0) - M(0, 2)) / s, (M(0, 1) + M(1, 0)) / s, 0.25 * s, (M(1, 2) + M(2, 1)) / s]
        else:
            if M(0, 0) < -M(1, 1):
                t = 1 - M(0, 0) - M(1, 1) + M(2, 2)
                s = 2 * math.sqrt(t)
                if M(0, 1) < M(1, 0):
                    s = -s
                q = [(M(0, 1) - M(1, 0)) / s, (M(2, 0) + M(0, 2)) / s, (M(1, 2) + M(2, 1)) / s, 0.25 * s]
            else:
                t = 1 + M(0, 0) + M(1, 1) + M(2, 2)
                s = 2 * math.sqrt(t)
                q = [0.25 * s, (M(1, 2) - M(2, 1)) / s, (M(2, 0) - M(0, 2)) / s, (M(0, 1) - M(1, 0)) / s]
        return Quaternion._new(q).normalized()

    def to_euler(self, order="XYZ", euler_compat=None):
        if order != "XYZ":
            raise _unsupported(f"Matrix.to_euler('{order}')", "Use the order 'XYZ'.")
        m = self.to_3x3().normalized()

        def M(i, j):
            return m._m[j][i]
        cy = math.hypot(M(0, 0), M(0, 1))
        if cy > 16 * 1.1920929e-07:
            e1 = [math.atan2(M(1, 2), M(2, 2)), math.atan2(-M(0, 2), cy), math.atan2(M(0, 1), M(0, 0))]
            e2 = [math.atan2(-M(1, 2), -M(2, 2)), math.atan2(-M(0, 2), -cy), math.atan2(-M(0, 1), -M(0, 0))]
            e = e2 if sum(map(abs, e1)) > sum(map(abs, e2)) else e1
        else:
            e = [math.atan2(-M(2, 1), M(1, 1)), math.atan2(-M(0, 2), cy), 0.0]
        if euler_compat is not None:
            old = list(euler_compat)
            for i in range(3):
                d = e[i] - old[i]
                if abs(d) > math.pi:
                    e[i] -= round(d / (2 * math.pi)) * 2 * math.pi
        return Euler._new(e, order)

    def decompose(self):
        t = Vector._new([self._m[0][3], self._m[1][3], self._m[2][3]])
        s = self.to_scale()
        m3 = self.to_3x3()
        for c in range(3):
            if s[c] != 0:
                for r in range(3):
                    m3._m[r][c] /= s[c]
        return t, m3.to_quaternion(), s

    def lerp(self, o, factor):
        return Matrix._new([[a + (b - a) * factor for a, b in zip(r1, r2)] for r1, r2 in zip(self._m, o._m)])

    def zero(self):
        for r in self._m:
            for c in range(len(r)):
                r[c] = 0.0
        self._write()

    def freeze(self):
        return self


class _Unsupported:
    def __init__(self, name):
        self._name = name

    def __getattr__(self, attr):
        raise _unsupported(f"mathutils.{self._name}.{attr}", "Compute it with math and mathutils.Vector.")


noise = _Unsupported("noise")
geometry = _Unsupported("geometry")
kdtree = _Unsupported("kdtree")
bvhtree = _Unsupported("bvhtree")
interpolate = _Unsupported("interpolate")
