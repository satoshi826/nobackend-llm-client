"""The methods of Euler that scripts seldom use"""
from array import array

from . import Euler, Matrix, _continuous, _rotation


class Methods:
    def to_tuple(self, precision=-1):
        return tuple(self._v.tolist()) if precision == -1 else tuple(round(x, precision) for x in self._v)

    def zero(self):
        self._v[:] = array("f", [0.0, 0.0, 0.0])
        self._write()

    def rotate_axis(self, axis, angle):
        """Turns it about one of its own axes, after its rotation"""
        if axis not in ("X", "Y", "Z"):
            raise ValueError("Euler.rotate_axis(): expected axis to be 'X', 'Y' or 'Z'")
        self._set((self.to_matrix() @ Matrix.Rotation(angle, 3, axis)).to_euler(self._order))

    def rotate(self, other):
        self._set((_rotation(other) @ self.to_matrix()).to_euler(self._order, self))

    def make_compatible(self, other):
        self._set(_continuous(self._v, other))
