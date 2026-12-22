"""The methods of Quaternion that scripts seldom use"""
import math

from . import Quaternion, _rotation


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
