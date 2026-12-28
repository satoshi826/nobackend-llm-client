"""The methods of Matrix that scripts seldom use"""
import math

from . import Matrix, Quaternion, Vector, _column, _f32, _rotation, _row, _sum32, _unit

# How far from 1 the squared length of a rotation matrix's quaternion may be
_NEARLY_UNIT = 0.0006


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
        return _Lines(self, _column, self.col_size_)

    @property
    def row(self):
        return _Lines(self, _row, len(self._m))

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
        self._become(self.transposed())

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
        self._become(self.inverted(fallback))

    def invert_safe(self):
        self._become(self.inverted_safe())

    def identity(self):
        self._become(Matrix.Identity(len(self._m)))

    def normalize(self):
        self._become(self.normalized())

    def rotate(self, other):
        self._become(_rotation(other) @ self)

    def resize_4x4(self):
        object.__setattr__(self, "_m", self.to_4x4()._m)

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
        m = list(zip(*(_unit([row[c] for row in self._m[:3]]) for c in range(3))))
        if Matrix(m).determinant() < 0:
            m = [[-x for x in row] for row in m]
        # The matrix has the products of the parts, two by two. All are divided by one part that is never small (Mike Day's choice)
        xx, yy, zz = m[0][0], m[1][1], m[2][2]
        k = (1 if xx > yy else 2) if zz < 0 else 3 if xx < -yy else 0
        squared = _sum32([1.0, *(v if k in (0, i + 1) else -v for i, v in enumerate((xx, yy, zz)))])
        with_w = [m[2][1] - m[1][2], m[0][2] - m[2][0], m[1][0] - m[0][1]]
        products = [0.0, *with_w] if k == 0 else [with_w[k - 1], *(m[k - 1][i] + m[i][k - 1] for i in range(3))]
        four = _f32(2 * _f32(math.sqrt(squared))) * (-1 if products[0] < 0 else 1)
        by = _f32(1 / four)
        q = [_f32(_f32(p) * by) for p in products]
        q[k] = four / 4
        # Axes that are not at right angles give another length
        return Quaternion._new(_unit(q) if abs(_sum32([x * x for x in q]) - 1) > _NEARLY_UNIT else q)

    def decompose(self):
        t = Vector._new([self._m[0][3], self._m[1][3], self._m[2][3]])
        s = self.to_scale()
        return t, self.to_quaternion(), s

    def lerp(self, o, factor):
        """The rotations turn into each other, the rest changes evenly"""
        def mixed(a, b):
            return a * (1 - factor) + b * factor
        (r1, p1), (r2, p2) = _polar(self.to_3x3()), _polar(o.to_3x3())
        m = r1.to_quaternion().slerp(r2.to_quaternion(), factor).to_matrix() @ mixed(p1, p2)
        if len(self._m) == 3:
            return m
        m = m.to_4x4()
        m.translation = [mixed(a[3], b[3]) for a, b in zip(self._m[:3], o._m)]
        return m

    def zero(self):
        for r in self._m:
            for c in range(len(r)):
                r[c] = 0.0
        self._write()


class _Lines:
    """The columns or the rows of a matrix"""

    __slots__ = ("_m", "_line", "_n")

    def __init__(self, m, line, n):
        self._m = m
        self._line = line
        self._n = n

    def __len__(self):
        return self._n

    def __getitem__(self, i):
        if isinstance(i, slice):
            return [self[k] for k in range(self._n)[i]]
        if not -self._n <= i < self._n:
            raise IndexError("matrix[index]: out of range")
        return self._line(self._m, i % self._n)

    def __setitem__(self, i, value):
        line = self[i]
        line[:] = value


def _polar(m):
    """A 3x3 matrix as a rotation and the stretch before it"""
    r = m
    for _ in range(100):
        after = (r + r.inverted_safe().transposed()) * 0.5
        far = max(abs(a - b) for x, y in zip(after._m, r._m) for a, b in zip(x, y))
        r = after
        if far < 1e-6:
            break
    if r.determinant() < 0:
        r = -r
    return r, r.transposed() @ m
