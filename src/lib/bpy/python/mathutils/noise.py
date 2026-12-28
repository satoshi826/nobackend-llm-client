"""Noise as Blender's mathutils.noise has it: the same functions, arguments and ranges, with our own tables, so the
values differ from Blender's. The noise itself is worked out in JavaScript (mathutils-noise.ts).
"""
import math
import random as _random

from _bpy_core import mathutils_noise

from . import Vector, _seq

_BASES = {name: i for i, name in enumerate((
    "BLENDER", "PERLIN_ORIGINAL", "PERLIN_NEW", "VORONOI_F1", "VORONOI_F2", "VORONOI_F3", "VORONOI_F4", "VORONOI_F2F1",
    "VORONOI_CRACKLE", "CELLNOISE"))}
_METRICS = ("DISTANCE", "DISTANCE_SQUARED", "MANHATTAN", "CHEBYCHEV", "MINKOVSKY", "MINKOVSKY_HALF", "MINKOVSKY_FOUR")


def _tables():
    rng = _random.Random(0)
    out = b""
    for _ in range(3):
        p = list(range(256))
        rng.shuffle(p)
        out += bytes(p + p)
    return out


_js = mathutils_noise(_tables())
_noise, _cell, _nearest, _turbulence, _fractal = _js.noise, _js.cell, _js.nearest, _js.turbulence, _js.fractal
_state = {"rng": _random.Random(0)}


def _pos(v, what):
    p = v._v if type(v) is Vector else _seq(v, what)
    if len(p) < 3:
        raise ValueError(f"{what}: expected a 3D position, not {len(p)} values")
    return p[0], p[1], p[2]


def _basis_of(name, what):
    if name not in _BASES:
        raise ValueError(f"{what}: noise_basis must be one of {', '.join(_BASES)}, not {name!r}")
    return _BASES[name]


def _told(value, what):
    """The value, which is an int from JavaScript when it is whole"""
    if not math.isfinite(value):
        raise ValueError(f"{what}: no finite number comes of the position and the settings given")
    return float(value)


def noise(position, *, noise_basis="PERLIN_ORIGINAL"):
    """Noise at the position, -1 to 1. Our own tables: the values differ from Blender's."""
    # A terrain's script calls this a million times: the helpers only where they have an error to raise
    p = position._v if type(position) is Vector else _seq(position, "noise()")
    basis = _BASES.get(noise_basis)
    if basis is None or len(p) < 3:
        _pos(p, "noise()"), _basis_of(noise_basis, "noise()")
    value = _noise(basis, p[0], p[1], p[2])
    return value + 0.0 if value == value else _told(value, "noise()")


def noise_vector(position, *, noise_basis="PERLIN_ORIGINAL"):
    """Three noise values at offset positions, each -1 to 1."""
    x, y, z = _pos(position, "noise_vector()")
    b = _basis_of(noise_basis, "noise_vector()")
    return Vector([_told(_noise(b, x, y, z, n), "noise_vector()") for n in range(3)])


def _turb(what, position, part, octaves, hard, basis, amplitude_scale, frequency_scale):
    if not isinstance(octaves, int) or octaves < 0:
        raise ValueError(f"{what}: octaves must be a whole number 0 or more")
    given = (*_pos(position, what), part, octaves, bool(hard), float(amplitude_scale), float(frequency_scale))
    return _told(_turbulence(_basis_of(basis, what), *given), what)


def turbulence(position, octaves, hard, *, noise_basis="PERLIN_ORIGINAL", amplitude_scale=0.5, frequency_scale=2.0):
    """Noise summed over octaves; hard sums the absolute values."""
    return _turb("turbulence()", position, None, octaves, hard, noise_basis, amplitude_scale, frequency_scale)


def turbulence_vector(position, octaves, hard, *, noise_basis="PERLIN_ORIGINAL", amplitude_scale=0.5,
                      frequency_scale=2.0):
    """turbulence() for each of three offset positions."""
    return Vector([_turb("turbulence_vector()", position, n, octaves, hard, noise_basis, amplitude_scale, frequency_scale)
                   for n in range(3)])


def _musgrave(what, position, H, lacunarity, octaves, noise_basis, kind, offset=0.0, gain=1.0):
    x, y, z = _pos(position, what)
    b = _basis_of(noise_basis, what)
    octaves = float(octaves)
    if octaves < 0:
        raise ValueError(f"{what}: octaves must be 0 or more")
    weaker = math.pow(lacunarity, -H) if lacunarity else 1.0
    return _told(_fractal(kind, b, x, y, z, weaker, float(lacunarity), octaves, float(offset), float(gain)), what)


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
    what = "variable_lacunarity()"
    x, y, z = _pos(position, what)
    by, of = _basis_of(noise_type1, what), _basis_of(noise_type2, what)
    distortion = float(distortion)
    moved = [c + distortion * _noise(by, x, y, z, n) for n, c in enumerate((x, y, z))]
    return _told(_noise(of, *moved), what)


def voronoi(position, *, distance_metric="DISTANCE", exponent=2.5):
    """The four nearest feature points: [distances], [points]."""
    x, y, z = _pos(position, "voronoi()")
    if distance_metric not in _METRICS:
        raise ValueError(f"voronoi(): distance_metric must be one of {', '.join(_METRICS)}, not {distance_metric!r}")
    near = _nearest(x, y, z, distance_metric, float(exponent)).to_py()
    return [[_told(d, "voronoi()") for d in near[::4]], [Vector(near[i:i + 3]) for i in range(1, 16, 4)]]


def cell(position):
    """One value per unit cell, -1 to 1."""
    x, y, z = _pos(position, "cell()")
    return _told(2.0 * _cell(x, y, z, 0) - 1.0, "cell()")


def cell_vector(position):
    """Three values per unit cell, each 0 to 1."""
    x, y, z = _pos(position, "cell_vector()")
    return Vector([_told(_cell(x, y, z, n), "cell_vector()") for n in range(3)])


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
