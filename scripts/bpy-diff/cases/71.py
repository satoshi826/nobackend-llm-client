# The Decimate modifier by ratio. Which edges go is our own choice, so the results are compared by what they keep: the
# number of triangles, the shape, and the materials, UVs and weights on it
import os

import bpy

bpy.ops.wm.read_factory_settings(use_empty=True)
out = {}


def reduced(name, ratio, **kw):
    o = bpy.context.object
    o.name = name
    before = o.data.copy()
    m = o.modifiers.new("Decimate", "DECIMATE")
    m.ratio = ratio
    for k, v in kw.items():
        setattr(m, k, v)
    bpy.ops.object.modifier_apply(modifier=m.name)
    return o, before


def count(me):
    return sum(len(p.vertices) - 2 for p in me.polygons)


def volume(me):
    co = [v.co for v in me.vertices]
    return sum(co[p.vertices[0]].dot(co[p.vertices[i]].cross(co[p.vertices[i + 1]])) / 6 for p in me.polygons for i in range(1, len(p.vertices) - 1))


for kind, ratio, kw in [("uv_sphere", 0.35, {}), ("ico_sphere", 0.5, {"subdivisions": 4}), ("torus", 0.2, {})]:
    getattr(bpy.ops.mesh, f"primitive_{kind}_add")(**kw)
    o, before = reduced(kind, ratio)
    out[kind] = [abs(count(o.data) - count(before) * ratio) < 3, volume(o.data) / volume(before) > 0.95, o.data.validate()]

bpy.ops.mesh.primitive_uv_sphere_add()
o, before = reduced("Triangles", 0.5, use_collapse_triangulate=True)
out["triangles"] = [{len(p.vertices) for p in o.data.polygons} == {3}, count(o.data)]

bpy.ops.mesh.primitive_grid_add(x_subdivisions=16, y_subdivisions=16)
o = bpy.context.object
for name in "AB":
    o.data.materials.append(bpy.data.materials.new(name))
for p in o.data.polygons:
    p.material_index = int(p.center.x > 0)
o.vertex_groups.new(name="Right").add([v.index for v in o.data.vertices if v.co.x > 0.1], 1, "REPLACE")
o, before = reduced("Flat", 0.1)
me = o.data
uv = me.uv_layers[0].data
out["flat"] = [
    abs(sum(p.area for p in me.polygons) - 4) < 1e-4, {p.material_index for p in me.polygons} == {0, 1},
    all(abs(uv[i].uv[k] - (me.vertices[me.loops[i].vertex_index].co[k] + 1) / 2) < 1e-4 for i in range(len(me.loops)) for k in (0, 1)),
    all(len(v.groups) == (v.co.x > 0) for v in me.vertices if abs(v.co.x) > 0.5),
]

for o in list(bpy.data.objects):
    bpy.data.objects.remove(o)
bpy.ops.mesh.primitive_cube_add()
o = bpy.context.object
o.modifiers.new("Decimate", "DECIMATE")
o["kept"] = str(out)
bpy.ops.export_scene.gltf(filepath=os.environ.get("OUT", "/tmp/") + "71.glb", export_format="GLB", export_apply=True, export_extras=True)
