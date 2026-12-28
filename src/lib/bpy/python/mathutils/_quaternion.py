"""The methods of Quaternion that scripts seldom use"""
import math

from . import Quaternion, _acos, _f32, _rotation, _sum32


# How alike two quaternions are, by their dot product, from which on they are mixed evenly
_ALIKE = _f32(0.9999)


class Methods:
    def invert(self):
        self._v[:] = self.inverted()._v
        self._write()

    def to_axis_angle(self):
        return self.axis, self.angle

    def rotation_difference(self, o):
        return self.inverted() @ Quaternion(o)

    def conjugate(self):
        self._set(self.conjugated()._v)

    def negate(self):
        self._set([-x for x in self._v])

    def identity(self):
        self._set([1.0, 0.0, 0.0, 0.0])

    def cross(self, o):
        return self @ Quaternion(o)

    def rotate(self, other):
        self._set((_rotation(other) @ self.to_matrix()).to_quaternion())

    def make_compatible(self, other):
        if self.dot(Quaternion(other)) < 0:
            self.negate()

    def to_exponential_map(self):
        """The axis, as long as the angle"""
        q = self if self._v[0] >= 0 else -self
        return q.axis * q.angle

    def to_swing_twist(self, axis):
        """The rotation without its turn about an axis, and that turn"""
        i = 1 + "XYZ".index(axis)
        n = self.normalized()._v
        t = 2 * math.atan2(n[i], n[0])
        t -= round(t / (2 * math.pi)) * 2 * math.pi
        about = [math.cos(t / 2), 0.0, 0.0, 0.0]
        about[i] = math.sin(t / 2)
        return self.normalized() @ Quaternion._new(about).conjugated(), t

    def slerp(self, o, factor):
        # From the side of the other quaternion that lies nearer
        a, b = self._v, Quaternion(o)._v
        d = _sum32([x * y for x, y in zip(a, b)])
        if d < 0:
            a = [-x for x in a]
            d = -d
        factor = _f32(factor)
        wa, wb = _f32(1 - factor), factor
        if d < _ALIKE:
            th = _acos(d)
            s = _f32(math.sin(th))
            wa, wb = (_f32(_f32(math.sin(_f32(w * th))) / s) for w in (wa, wb))
        return Quaternion._new([_f32(wa * x) + _f32(wb * y) for x, y in zip(a, b)])
