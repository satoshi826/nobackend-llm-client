"""The methods of Matrix that scripts seldom use"""
import math

from . import Matrix, Quaternion, Vector, _rotation, _Row


class Methods:
    @classmethod
    def OrthoProjection(cls, axis, size):
        n = Vector(axis if not isinstance(axis, str) else [1.0 if c in axis else 0.0 for c in ("XY" if size == 2 else "XYZ")])
        if isinstance(axis, str):
            # Named by the axes it keeps
            return cls([[n[r] if r == c and r < len(n) else float(r == c and r == 3) for c in range(size)] for r in range(size)])
        n = n.normalized()
        return cls([[(1.0 if r == c else 0.0) - (n[r] * n[c] if r < len(n) and c < len(n) else 0.0) for c in range(size)] for r in range(size)])

    @classmethod
    def Shear(cls, plane, size, factor):
        m = cls.Identity(size)
        if size == 2:
            m._m[0 if plane == "X" else 1][1 if plane == "X" else 0] = factor
            return m
        rows = ["XYZ".index(c) for c in plane]
        by = ({0, 1, 2} - set(rows)).pop()
        for r, f in zip(rows, factor):
            m._m[r][by] = f
        return m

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

    @property
    def col(self):
        return tuple(Vector._new([r[c] for r in self._m]) for c in range(self.col_size_))

    @property
    def row(self):
        return tuple(_Row(self, r) for r in range(len(self._m)))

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

    def transpose(self):
        object.__setattr__(self, "_m", self.transposed()._m)
        self._write()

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

    def normalize(self):
        self._become(self.normalized())

    def rotate(self, other):
        self._become(_rotation(other) @ self)

    def resize_4x4(self):
        object.__setattr__(self, "_m", self.to_4x4()._m)

    def _become(self, m):
        object.__setattr__(self, "_m", m._m)
        self._write()

    def to_translation(self):
        return Vector._new([self._m[0][3], self._m[1][3], self._m[2][3]])

    def adjugated(self):
        n = len(self._m)

        def minor(r, c):
            rows = [[x for k, x in enumerate(row) if k != c] for i, row in enumerate(self._m) if i != r]
            return rows[0][0] if n == 2 else Matrix(rows).determinant()
        return Matrix([[(-1) ** (r + c) * minor(c, r) for c in range(n)] for r in range(n)])

    def adjugate(self):
        self._become(self.adjugated())

    @property
    def is_identity(self):
        return all(x == (1.0 if r == c else 0.0) for r, row in enumerate(self._m) for c, x in enumerate(row))

    @property
    def is_orthogonal_axis_vectors(self):
        cols = [Vector([self._m[r][c] for r in range(3)]) for c in range(3)]
        return all(abs(a.normalized().dot(b.normalized())) < 1e-5 for a, b in ((cols[0], cols[1]), (cols[1], cols[2]), (cols[2], cols[0])))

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
