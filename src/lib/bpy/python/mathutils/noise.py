"""Noise as Blender's mathutils.noise has it: the same functions, arguments and ranges, with our own tables, so the
values differ from Blender's.
"""
import math
import random as _random

from . import Vector, _seq

_BASES = ("BLENDER", "PERLIN_ORIGINAL", "PERLIN_NEW", "VORONOI_F1", "VORONOI_F2", "VORONOI_F3", "VORONOI_F4",
          "VORONOI_F2F1", "VORONOI_CRACKLE", "CELLNOISE")
_METRICS = ("DISTANCE", "DISTANCE_SQUARED", "MANHATTAN", "CHEBYCHEV", "MINKOVSKY", "MINKOVSKY_HALF", "MINKOVSKY_FOUR")


def _tables():
    rng = _random.Random(0)
    out = []
    for _ in range(3):
        p = list(range(256))
        rng.shuffle(p)
        out.append(p + p)
    return out


_PERMS = _tables()
_GRADS = [(1, 1, 0), (-1, 1, 0), (1, -1, 0), (-1, -1, 0), (1, 0, 1), (-1, 0, 1), (1, 0, -1), (-1, 0, -1),
          (0, 1, 1), (0, -1, 1), (0, 1, -1), (0, -1, -1), (1, 1, 0), (-1, 1, 0), (0, -1, 1), (0, -1, -1)]
_state = {"rng": _random.Random(0)}


def _pos(v, what):
    p = _seq(v, what)
    if len(p) < 3:
        raise ValueError(f"{what}: expected a 3D position, not {len(p)} values")
    return p[0], p[1], p[2]


def _basis_of(name, what):
    if name not in _BASES:
        raise ValueError(f"{what}: noise_basis must be one of {', '.join(_BASES)}, not {name!r}")
    return name


def _fade(t):
    return t * t * t * (t * (t * 6 - 15) + 10)


def _hash3(p, i, j, k):
    return p[p[p[i & 255] + (j & 255)] + (k & 255)]


def _gradient(x, y, z, table):
    p = _PERMS[table]
    xi, yi, zi = math.floor(x), math.floor(y), math.floor(z)
    xf, yf, zf = x - xi, y - yi, z - zi
    u, v, w = _fade(xf), _fade(yf), _fade(zf)

    def g(i, j, k, dx, dy, dz):
        a, b, c = _GRADS[_hash3(p, xi + i, yi + j, zi + k) & 15]
        return a * dx + b * dy + c * dz

    def lerp(t, a, b):
        return a + t * (b - a)

    x0 = lerp(u, g(0, 0, 0, xf, yf, zf), g(1, 0, 0, xf - 1, yf, zf))
    x1 = lerp(u, g(0, 1, 0, xf, yf - 1, zf), g(1, 1, 0, xf - 1, yf - 1, zf))
    x2 = lerp(u, g(0, 0, 1, xf, yf, zf - 1), g(1, 0, 1, xf - 1, yf, zf - 1))
    x3 = lerp(u, g(0, 1, 1, xf, yf - 1, zf - 1), g(1, 1, 1, xf - 1, yf - 1, zf - 1))
    return max(-1.0, min(1.0, lerp(w, lerp(v, x0, x1), lerp(v, x2, x3))))


def _cell_hash(i, j, k, n=0):
    p = _PERMS[(n % 3)]
    return _hash3(p, i + 17 * n, j, k) / 255.0


def _feature(i, j, k):
    return (i + _cell_hash(i, j, k, 0), j + _cell_hash(i, j, k, 1), k + _cell_hash(i, j, k, 2))


def _distance(dx, dy, dz, metric, e):
    if metric == "DISTANCE":
        return math.sqrt(dx * dx + dy * dy + dz * dz)
    if metric == "DISTANCE_SQUARED":
        return dx * dx + dy * dy + dz * dz
    if metric == "MANHATTAN":
        return abs(dx) + abs(dy) + abs(dz)
    if metric == "CHEBYCHEV":
        return max(abs(dx), abs(dy), abs(dz))
    if metric == "MINKOVSKY_HALF":
        e = 0.5
    elif metric == "MINKOVSKY_FOUR":
        e = 4.0
    return (abs(dx) ** e + abs(dy) ** e + abs(dz) ** e) ** (1.0 / e)


def _worley(x, y, z, metric="DISTANCE", e=2.5):
    xi, yi, zi = math.floor(x), math.floor(y), math.floor(z)
    found = []
    for i in (-1, 0, 1):
        for j in (-1, 0, 1):
            for k in (-1, 0, 1):
                f = _feature(xi + i, yi + j, zi + k)
                found.append((_distance(x - f[0], y - f[1], z - f[2], metric, e), f))
    found.sort(key=lambda t: t[0])
    return found[:4]


def _signed(name, x, y, z):
    """The basis at a point, about -1 to 1"""
    if name in ("BLENDER", "PERLIN_ORIGINAL", "PERLIN_NEW"):
        return _gradient(x, y, z, ("BLENDER", "PERLIN_ORIGINAL", "PERLIN_NEW").index(name))
    if name == "CELLNOISE":
        return 2.0 * _cell_hash(math.floor(x), math.floor(y), math.floor(z)) - 1.0
    d = [t[0] for t in _worley(x, y, z)]
    v = {"VORONOI_F1": d[0], "VORONOI_F2": d[1], "VORONOI_F3": d[2], "VORONOI_F4": d[3],
          "VORONOI_F2F1": d[1] - d[0], "VORONOI_CRACKLE": min(1.0, 10.0 * (d[1] - d[0]))}[name]
    return max(-1.0, min(1.0, 2.0 * v - 1.0))


def noise(position, *, noise_basis="PERLIN_ORIGINAL"):
    """Noise at the position, -1 to 1. Our own tables: the values differ from Blender's."""
    x, y, z = _pos(position, "noise()")
    return _signed(_basis_of(noise_basis, "noise()"), x, y, z)


def noise_vector(position, *, noise_basis="PERLIN_ORIGINAL"):
    """Three noise values at offset positions, each -1 to 1."""
    x, y, z = _pos(position, "noise_vector()")
    b = _basis_of(noise_basis, "noise_vector()")
    return Vector((_signed(b, x, y, z), _signed(b, x + 31.416, y - 47.853, z + 12.793),
                   _signed(b, x - 233.145, y - 113.408, z - 185.31)))


def _octaves_of(n, what):
    if not isinstance(n, int) or n < 0:
        raise ValueError(f"{what}: octaves must be a whole number 0 or more")
    return n


def _turb(position, octaves, hard, b, amplitude_scale, frequency_scale, what, one, size):
    x, y, z = _pos(position, what)
    b = _basis_of(b, what)
    total, amp, freq = [0.0] * size, 1.0, 1.0
    for _ in range(_octaves_of(octaves, what) + 1):
        v = one(b, x * freq, y * freq, z * freq)
        total = [t + amp * (abs(c) if hard else c) for t, c in zip(total, v)]
        amp *= amplitude_scale
        freq *= frequency_scale
    return total


def turbulence(position, octaves, hard, *, noise_basis="PERLIN_ORIGINAL", amplitude_scale=0.5, frequency_scale=2.0):
    """Noise summed over octaves; hard sums the absolute values."""
    return _turb(position, octaves, hard, noise_basis, amplitude_scale, frequency_scale, "turbulence()",
                lambda b, x, y, z: (_signed(b, x, y, z),), 1)[0]


def turbulence_vector(position, octaves, hard, *, noise_basis="PERLIN_ORIGINAL", amplitude_scale=0.5,
                      frequency_scale=2.0):
    """turbulence() for each of three offset positions."""
    return Vector(_turb(position, octaves, hard, noise_basis, amplitude_scale, frequency_scale,
                       "turbulence_vector()", lambda b, x, y, z: noise_vector((x, y, z), noise_basis=b), 3))


def _musgrave(what, position, H, lacunarity, octaves, noise_basis, kind, offset=0.0, gain=1.0):
    x, y, z = _pos(position, what)
    b = _basis_of(noise_basis, what)
    oct_ = float(octaves)
    if oct_ < 0:
        raise ValueError(f"{what}: octaves must be 0 or more")
    w = lacunarity ** -H if lacunarity else 1.0

    def n(f):
        return _signed(b, x * f, y * f, z * f)

    whole = int(oct_)
    rest = oct_ - whole
    if kind == "fractal":
        total, amp, f = 0.0, 1.0, 1.0
        for _ in range(whole):
            total += n(f) * amp
            amp *= w
            f *= lacunarity
        return total + rest * n(f) * amp
    if kind == "multi":
        total, amp, f = 1.0, 1.0, 1.0
        for _ in range(whole):
            total *= n(f) * amp + 1.0
            amp *= w
            f *= lacunarity
        return total * (rest * n(f) * amp + 1.0) if rest else total
    if kind == "hetero":
        total = offset + n(1.0)
        amp, f = w, lacunarity
        for _ in range(1, whole):
            total += (n(f) + offset) * amp * total
            amp *= w
            f *= lacunarity
        return total + rest * (n(f) + offset) * amp * total if rest else total
    if kind == "hybrid":
        result = n(1.0) + offset
        weight = gain * result
        amp, f = w, lacunarity
        for _ in range(1, whole):
            weight = min(weight, 1.0)
            signal = (n(f) + offset) * amp
            result += weight * signal
            weight *= gain * signal
            amp *= w
            f *= lacunarity
        return result + rest * (n(f) + offset) * amp if rest else result
    # ridged
    signal = (offset - abs(n(1.0))) ** 2
    result, amp, f = signal, w, lacunarity
    for _ in range(1, whole):
        weight = max(0.0, min(1.0, signal * gain))
        signal = (offset - abs(n(f))) ** 2 * weight
        result += signal * amp
        amp *= w
        f *= lacunarity
    return result


def fractal(position, H, lacunarity, octaves, *, noise_basis="PERLIN_ORIGINAL"):
    """fBm: octaves of noise, each scaled by lacunarity ** -H."""
    return _musgrave("fractal()", position, H, lacunarity, octaves, noise_basis, "fractal")


def multi_fractal(position, H, lacunarity, octaves, *, noise_basis="PERLIN_ORIGINAL"):
    """Multifractal: octaves multiplied, so rough areas get rougher."""
    return _musgrave("multi_fractal()", position, H, lacunarity, octaves, noise_basis, "multi")


def hetero_terrain(position, H, lacunarity, octaves, offset, *, noise_basis="PERLIN_ORIGINAL"):
    """Heterogeneous terrain: smooth low areas, rough peaks."""
    return _musgrave("hetero_terrain()", position, H, lacunarity, octaves, noise_basis, "hetero", offset)


def hybrid_multi_fractal(position, H, lacunarity, octaves, offset, gain, *, noise_basis="PERLIN_ORIGINAL"):
    """Hybrid multifractal: smooth valleys, rough heights."""
    return _musgrave("hybrid_multi_fractal()", position, H, lacunarity, octaves, noise_basis, "hybrid", offset, gain)


def ridged_multi_fractal(position, H, lacunarity, octaves, offset, gain, *, noise_basis="PERLIN_ORIGINAL"):
    """Ridged multifractal: sharp ridges, as of mountains."""
    return _musgrave("ridged_multi_fractal()", position, H, lacunarity, octaves, noise_basis, "ridged", offset, gain)


def variable_lacunarity(position, distortion, *, noise_type1="PERLIN_ORIGINAL", noise_type2="PERLIN_ORIGINAL"):
    """noise_type2 at the position moved by noise_type1 times distortion."""
    x, y, z = _pos(position, "variable_lacunarity()")
    b1 = _basis_of(noise_type1, "variable_lacunarity()")
    b2 = _basis_of(noise_type2, "variable_lacunarity()")
    dx = _signed(b1, x + 13.5, y + 13.5, z + 13.5) * distortion
    dy = _signed(b1, x, y, z) * distortion
    dz = _signed(b1, x - 13.5, y - 13.5, z - 13.5) * distortion
    return _signed(b2, x + dx, y + dy, z + dz)


def voronoi(position, *, distance_metric="DISTANCE", exponent=2.5):
    """The four nearest feature points: [distances], [points]."""
    x, y, z = _pos(position, "voronoi()")
    if distance_metric not in _METRICS:
        raise ValueError(f"voronoi(): distance_metric must be one of {', '.join(_METRICS)}, not {distance_metric!r}")
    near = _worley(x, y, z, distance_metric, exponent)
    return [[t[0] for t in near], [Vector(t[1]) for t in near]]


def cell(position):
    """One value per unit cell, -1 to 1."""
    x, y, z = _pos(position, "cell()")
    return 2.0 * _cell_hash(math.floor(x), math.floor(y), math.floor(z)) - 1.0


def cell_vector(position):
    """Three values per unit cell, each -1 to 1."""
    x, y, z = _pos(position, "cell_vector()")
    i, j, k = math.floor(x), math.floor(y), math.floor(z)
    return Vector([2.0 * _cell_hash(i, j, k, n) - 1.0 for n in range(3)])


def seed_set(seed):
    """Seeds random(), random_vector() and random_unit_vector()."""
    _state["rng"] = _random.Random(int(seed))


def random():
    """A random number from 0 to 1."""
    return _state["rng"].random()


def _size_of(size, what):
    if not isinstance(size, int) or size < 2:
        raise ValueError(f"{what}: size must be a whole number 2 or more")
    return size


def random_vector(*, size=3):
    """A random vector, each component from -1 to 1."""
    return Vector([_state["rng"].uniform(-1.0, 1.0) for _ in range(_size_of(size, "random_vector()"))])


def random_unit_vector(*, size=3):
    """A random vector of length 1."""
    n = _size_of(size, "random_unit_vector()")
    while True:
        v = [_state["rng"].gauss(0.0, 1.0) for _ in range(n)]
        ln = math.sqrt(sum(c * c for c in v))
        if ln > 1e-9:
            return Vector([c / ln for c in v])
