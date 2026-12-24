"""mathutils.noise: its values are not Blender's here, but how high they go and how its functions add up are"""
import bpy, os, random
from mathutils import Vector, noise

bpy.ops.wm.read_factory_settings(use_empty=True)
rng = random.Random(1)
points = [Vector([rng.uniform(-9, 9) for _ in range(3)]) for _ in range(1500)]
out = []


def same(a, b):
    return all(abs(x - y) < 1e-4 for x, y in zip(a, b))


BASES = ("BLENDER", "PERLIN_ORIGINAL", "PERLIN_NEW", "VORONOI_F1", "VORONOI_F2", "VORONOI_F3", "VORONOI_F4", "VORONOI_F2F1", "VORONOI_CRACKLE", "CELLNOISE")
for basis in BASES:
    v = [noise.noise(p, noise_basis=basis) for p in points]
    deviation = (sum(x * x for x in v) / len(v) - (sum(v) / len(v)) ** 2) ** 0.5
    # In steps wide enough for a set of other tables
    out.append([basis, round(sum(v) / len(v) * 5), round(deviation * 10)])
    for octaves in range(5):
        for hard in (False, True):
            one = lambda q: abs(noise.noise(q, noise_basis=basis)) if hard else noise.noise(q, noise_basis=basis)
            added = [sum(one(p * 2.0**k) * 0.5**k for k in range(max(octaves, 1))) for p in points[:50]]
            out.append([octaves, hard, same(added, [noise.turbulence(p, octaves, hard, noise_basis=basis) for p in points[:50]])])
for i in range(4):
    out.append(same([2 * noise.voronoi(p)[0][i] - 1 for p in points], [noise.noise(p, noise_basis=f"VORONOI_F{i + 1}") for p in points]))
cells = [noise.cell_vector(p) for p in points]
out.append([min(c[i] for c in cells) >= 0 and round(sum(c[i] for c in cells) / len(cells) * 4) for i in range(3)])
out.append(min(noise.cell(p) for p in points) < -0.9)
bpy.ops.mesh.primitive_cube_add()
bpy.context.scene["out"] = [str(o) for o in out]
bpy.ops.export_scene.gltf(filepath=os.environ.get("OUT", "/tmp/") + "96.glb", export_format="GLB", export_extras=True)
