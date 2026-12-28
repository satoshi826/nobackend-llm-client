"""The methods of Vector that scripts seldom use"""
import math
from array import array

from . import Matrix, Quaternion, Vector, _about, _dot, _f32, _seq, _sum32, _unit

# The sine of the angle between two directions below which they lie on one line
_STRAIGHT = 1.2e-7


class Methods:
    @classmethod
    def Fill(cls, size, fill=0.0):
        return cls([fill] * size)

    @classmethod
    def Range(cls, start, stop=None, step=1):
        return cls(range(start) if stop is None else range(start, stop, step))

    @classmethod
    def Linspace(cls, start, stop, size):
        return cls([start + (stop - start) * i / (size - 1) for i in range(size)])

    @classmethod
    def Repeat(cls, vector, size):
        vals = _seq(vector)
        return cls([vals[i % len(vals)] for i in range(size)])

    def _resize(self, size):
        if self._owner is not None:
            raise TypeError("Vector.resize(): cannot resize wrapped data - only Python vectors")
        self._v = array("f", (self._v.tolist() + [0.0] * size)[:size])

    resize = _resize

    def resize_2d(self):
        self._resize(2)

    def resize_3d(self):
        self._resize(3)

    def resize_4d(self):
        self._v.__len__() == 4 or (self._resize(3), self._v.append(1.0))

    def orthogonal(self):
        """A vector at a right angle to this one"""
        v = self._v.tolist()
        if len(v) == 2:
            return Vector._new([-v[1], v[0]])
        # Of the longest part, the last of those alike, all three are made, so that it is never near zero length
        most = max(range(3), key=lambda k: (abs(v[k]), k))
        out = [v[most]] * 3
        out[most] = -_f32(sum(x for k, x in enumerate(v) if k != most))
        return Vector._new(out)

    def angle_signed(self, o, fallback=None):
        """The angle to another 2D vector, clockwise positive"""
        if len(self._v) != 2:
            raise AttributeError("Vector.angle_signed(other): vector must have a size of 2")
        a, b = self._v, _seq(o)
        if not self.length or not math.hypot(*b):
            if fallback is None:
                raise ValueError("Vector.angle_signed(other): zero length vectors have no valid angle")
            return fallback
        return math.atan2(a[1] * b[0] - a[0] * b[1], a[0] * b[0] + a[1] * b[1])

    def slerp(self, o, factor, fallback=None):
        """Turned a part of the way to another vector, both taken as directions"""
        a, b = self.normalized(), Vector(o).normalized()
        d = max(-1.0, min(1.0, a.dot(b)))
        short = min(self.length, Vector(o).length) < 2 ** -23
        if short or d < -0.999999:
            if fallback is None:
                raise ValueError("Vector.slerp(): zero length vectors unsupported" if short else "Vector.slerp(): opposite vectors unsupported")
            return fallback
        th = math.acos(d)
        if th < 1e-6:
            return a.lerp(b, factor)
        s = math.sin(th)
        return a * (math.sin((1 - factor) * th) / s) + b * (math.sin(factor * th) / s)

    def to_tuple(self, precision=-1):
        if precision == -1:
            return tuple(self._v.tolist())
        return tuple(round(x, precision) for x in self._v)

    @property
    def length_squared(self):
        return _dot(self._v, self._v)

    @property
    def magnitude(self):
        return self.length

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
        rest = _f32(1 - _f32(factor))
        factor = _f32(1 - rest)
        return Vector._new([_f32(rest * a) + _f32(factor * b) for a, b in zip(self._v, vals)])

    def angle(self, o, fallback=None):
        b = Vector(o)._v
        if self.length == 0 or not any(b):
            if fallback is not None:
                return fallback
            raise ValueError("Vector.angle(other): zero length vectors have no valid angle")
        d = math.sumprod(self._v, b) / math.sqrt(math.sumprod(self._v, self._v) * math.sumprod(b, b))
        return _f32(math.acos(max(-1.0, min(1.0, _f32(d)))))

    def project(self, o):
        b = Vector(o)
        d = b.dot(b)
        if d == 0:
            return Vector._new([math.nan] * len(self._v))
        return b * (self.dot(b) / d)

    def reflect(self, mirror):
        n = _unit(Vector(mirror)._v)
        k = _f32(2 * _sum32([a * b for a, b in zip(self._v, n)]))
        return Vector._new([a - _f32(k * b) for a, b in zip(self._v, n)])

    def rotate(self, other):
        m = other.to_matrix() if not isinstance(other, Matrix) else other.to_3x3()
        r = m @ self
        self._v[:] = r._v
        self._write()

    def rotation_difference(self, o):
        """The shortest rotation from this vector to another"""
        a, b = _unit(self._v), _unit(Vector(o)._v)
        axis = Vector._new(a).cross(Vector._new(b))
        if axis.length < _STRAIGHT:
            return Quaternion._new([1.0, 0.0, 0.0, 0.0] if _dot(a, b) > 0 else _about(Vector._new(a).orthogonal()._v, _f32(math.pi)))
        return Quaternion._new(_about(axis._v, _f32(math.atan2(axis.length, _dot(a, b)))))
