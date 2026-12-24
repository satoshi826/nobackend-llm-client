# Booleans that cut holes: a face around a hole comes in two parts, a face cut off stays apart
import os

import bpy

out = {}


def cut(o, cutter, op="DIFFERENCE"):
    m = o.modifiers.new("Cut", "BOOLEAN")
    m.object, m.operation = cutter, op
    bpy.context.view_layer.objects.active = o
    bpy.ops.object.modifier_apply(modifier=m.name)
    bpy.data.objects.remove(cutter, do_unlink=True)
    out[o.name] = [len(o.data.vertices), sorted(len(p.vertices) for p in o.data.polygons), round(max(p.area for p in o.data.polygons), 4)]


bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.mesh.primitive_cylinder_add(vertices=6, radius=1, depth=.6, location=(0, 0, 0))
nut = bpy.context.object
nut.name = "Nut"
bpy.ops.mesh.primitive_cylinder_add(vertices=32, radius=.5, depth=2)
cut(nut, bpy.context.object)

bpy.ops.mesh.primitive_cube_add(size=1, location=(3, 0, 0))
bar = bpy.context.object
bar.name = "Bar"
bar.scale = (2, .5, .5)
bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
bpy.ops.mesh.primitive_cube_add(size=1, location=(3, .3, .3))
bpy.context.object.scale = (.4, 1, .5)
cut(bar, bpy.context.object)

bpy.ops.mesh.primitive_cylinder_add(vertices=48, radius=1, depth=.4, location=(0, 3, 0))
cup = bpy.context.object
cup.name = "Cup"
bpy.ops.mesh.primitive_cylinder_add(vertices=48, radius=.8, depth=.4, location=(0, 3, .1))
cut(cup, bpy.context.object)
# All spokes across the rim are as good, so rounding says which two stay: the parts are counted, not their sizes
out["Cup"] = [len(cup.data.vertices), len(cup.data.polygons), sum(len(p.vertices) for p in cup.data.polygons)]

for solver in ("EXACT", "MANIFOLD"):
    # The sides bend a little: where the cut crosses the diagonal of one, the edge runs straight on or not
    bpy.ops.mesh.primitive_cube_add(size=2, location=(4, 3, 0))
    o = bpy.context.object
    o.name = solver
    o.data.vertices[7].co.y += 0.02
    o.data.vertices[3].co.x += 0.1
    bpy.ops.mesh.primitive_cube_add(size=1, location=(4, 3.3, 1))
    m = o.modifiers.new("Cut", "BOOLEAN")
    m.object, m.solver = bpy.context.object, solver
    bpy.context.view_layer.objects.active = o
    bpy.ops.object.modifier_apply(modifier="Cut")
    out[solver] = [len(o.data.vertices), sorted(len(p.vertices) for p in o.data.polygons)]
    bpy.data.objects.remove(bpy.data.objects["Cube"])
bpy.context.scene["out"] = str(out)
bpy.ops.export_scene.gltf(filepath=os.environ.get("OUT", "/tmp/") + "76.glb", export_format="GLB", export_extras=True)
