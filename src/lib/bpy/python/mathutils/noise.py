"""Noise as Blender's mathutils.noise has it: the same functions, arguments and ranges, with our own tables, so the
values differ from Blender's. The noise itself is worked out in JavaScript (mathutils-noise.ts).
"""
import math
import random as _random
from array import array

from _bpy_rt import with_core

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


# What the noise is of goes over in these arrays, as each argument of a call costs more than the noise: a Vector's place in
# the first, any other in the second with what else a noise takes after it
_at = array("f", bytes(4 * 3))
_given = array("d", bytes(8 * 8))
_here = memoryview(_at)
_place = memoryview(_given)[:3]
_place_and_3 = memoryview(_given)[:6]
_ways = {}


def _way(*what):
    """The function without arguments that works out a noise of what lies in the array: its kind, then what it is made with"""
    f = _ways.get(what)
    if f is None:
        kind, *args = what
        f = _ways[what] = getattr(_js, kind)(*args)
    return f


# By the name of the basis: of a Vector's place, and of any other's
_of_vectors, _of_places = {}, {}
_state = {"rng": _random.Random(0)}


@with_core
def _begin(core, tables=_tables()):
    global _js
    _js = core.mathutils_noise(tables, _at, _given)
    for name, i in _BASES.items():
        _of_vectors[name], _of_places[name] = _js.here(i), _js.noise(i)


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
    # A terrain's script calls this a million times: the helpers only for a value that is neither, or has an error to raise
    if noise_basis in _BASES:
        try:
            if type(position) is Vector:
                _here[:] = position._v
                value = _of_vectors[noise_basis]()
            else:
                _place[:] = array("d", position)
                value = _of_places[noise_basis]()
            if value == value:
                return value + 0.0
        except (TypeError, ValueError):
            pass
    _place[:] = array("d", _pos(position, "noise()"))
    return _told(_way("noise", _basis_of(noise_basis, "noise()"))(), "noise()")


def noise_vector(position, *, noise_basis="PERLIN_ORIGINAL"):
    """Three noise values at offset positions, each -1 to 1."""
    _place[:] = array("d", _pos(position, "noise_vector()"))
    b = _basis_of(noise_basis, "noise_vector()")
    return Vector([_told(_way("noise", b, n)(), "noise_vector()") for n in range(3)])


def _turb(what, position, part, octaves, hard, basis, amplitude_scale, frequency_scale):
    if not isinstance(octaves, int) or octaves < 0:
        raise ValueError(f"{what}: octaves must be a whole number 0 or more")
    _place_and_3[:] = array("d", (*_pos(position, what), octaves, float(amplitude_scale), float(frequency_scale)))
    return _told(_way("turbulence", _basis_of(basis, what), part, bool(hard))(), what)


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
    _given[:] = array("d", (x, y, z, weaker, float(lacunarity), octaves, float(offset), float(gain)))
    return _told(_way("fractal", kind, b)(), what)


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
    _place[:] = array("d", (x, y, z))
    _place[:] = array("d", [c + distortion * _way("noise", by, n)() for n, c in enumerate((x, y, z))])
    return _told(_way("noise", of)(), what)


def voronoi(position, *, distance_metric="DISTANCE", exponent=2.5):
    """The four nearest feature points: [distances], [points]."""
    x, y, z = _pos(position, "voronoi()")
    if distance_metric not in _METRICS:
        raise ValueError(f"voronoi(): distance_metric must be one of {', '.join(_METRICS)}, not {distance_metric!r}")
    near = _js.nearest(x, y, z, distance_metric, float(exponent)).to_py()
    return [[_told(d, "voronoi()") for d in near[::4]], [Vector(near[i:i + 3]) for i in range(1, 16, 4)]]


def cell(position):
    """One value per unit cell, -1 to 1."""
    _place[:] = array("d", _pos(position, "cell()"))
    return _told(2.0 * _way("cell", 0)() - 1.0, "cell()")


def cell_vector(position):
    """Three values per unit cell, each 0 to 1."""
    _place[:] = array("d", _pos(position, "cell_vector()"))
    return Vector([_told(_way("cell", n)(), "cell_vector()") for n in range(3)])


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
