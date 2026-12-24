import json
import math
import os

import bpy

bpy.ops.wm.read_factory_settings(use_empty=True)
out = []


def r(v):
    return [round(x, 4) + 0.0 for x in v]


def edit(o, kind, wanted):
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_mode(type=kind)
    bpy.ops.mesh.select_all(action="DESELECT")
    bpy.ops.object.mode_set(mode="OBJECT")
    for x in {"FACE": o.data.polygons, "EDGE": o.data.edges, "VERT": o.data.vertices}[kind]:
        x.select = wanted(x)
    bpy.ops.object.mode_set(mode="EDIT")


def report(name, o):
    bpy.ops.object.mode_set(mode="OBJECT")
    me = o.data
    out.append([name, len(me.vertices), len(me.edges), len(me.polygons), sorted(r(v.co) for v in me.vertices if v.select), sorted([r(p.center), r(p.normal), p.material_index, p.use_smooth, p.select] for p in me.polygons)])


# A tower: the top goes up, then smaller, then up again
bpy.ops.mesh.primitive_cube_add(size=2)
o = bpy.context.object
o.name = "Tower"
edit(o, "FACE", lambda p: p.normal.z > 0.9)
bpy.ops.mesh.extrude_region_move(TRANSFORM_OT_translate={"value": (0, 0, 1)})
report("up", o)
for v in o.data.vertices:
    if v.select:
        v.co.x *= 0.6
        v.co.y *= 0.6
bpy.ops.object.mode_set(mode="EDIT")
bpy.ops.mesh.extrude_region_move(MESH_OT_extrude_region={"use_normal_flip": False}, TRANSFORM_OT_translate={"value": (0, 0, 0.8), "orient_type": "NORMAL"})
report("again", o)
# Two sides together, on a turned and scaled object
bpy.ops.mesh.primitive_cube_add(size=2, location=(5, 0, 0), rotation=(0.3, 0.2, 0.5))
o = bpy.context.object
o.name = "Corner"
o.scale = (1, 1.5, 0.7)
bpy.context.view_layer.update()
edit(o, "FACE", lambda p: p.normal.x > 0.9 or p.normal.z > 0.9)
bpy.ops.mesh.extrude_region_move(TRANSFORM_OT_translate={"value": (0.5, 0.25, 1)})
report("corner", o)
# A wall from a border, and a stick from a corner
bpy.ops.mesh.primitive_plane_add(size=2, location=(10, 0, 0))
o = bpy.context.object
o.name = "Wall"
edit(o, "EDGE", lambda e: all(o.data.vertices[i].co.y > 0 for i in e.vertices))
bpy.ops.mesh.extrude_region_move(TRANSFORM_OT_translate={"value": (0, 0, 1.5)})
report("wall", o)
edit(o, "VERT", lambda v: v.co.y < 0 and v.co.x < 0)
bpy.ops.mesh.extrude_region_move(TRANSFORM_OT_translate={"value": (0, 0, 1)})
report("stick", o)
# A sheet becomes a slab
bpy.ops.mesh.primitive_grid_add(x_subdivisions=3, y_subdivisions=3, size=3, location=(15, 0, 0))
o = bpy.context.object
o.name = "Slab"
bpy.ops.object.mode_set(mode="EDIT")
bpy.ops.mesh.select_all(action="SELECT")
bpy.ops.mesh.extrude_region_move(TRANSFORM_OT_translate={"value": (0, 0, 0.4)})
report("slab", o)
edit(o, "FACE", lambda p: p.normal.z > 0.9 and abs(p.center.x) < 0.1 and abs(p.center.y) < 0.1)
bpy.ops.mesh.extrude_region()
report("in place", o)
bpy.context.tool_settings.mesh_select_mode = (False, True, False)
out.append(list(bpy.context.scene.tool_settings.mesh_select_mode))
for what in (lambda: bpy.ops.mesh.extrude_region_move(TRANSFORM_OT_translate={"value": (0, 0, 1)}), lambda: bpy.ops.mesh.select_mode(type="FACES")):
    bpy.ops.object.mode_set(mode="OBJECT")
    try:
        what()
    except Exception as e:
        out.append(type(e).__name__)

bpy.context.scene["out"] = json.dumps(out)
bpy.ops.export_scene.gltf(filepath=os.environ.get("OUT", "/tmp/") + "103.glb", export_format="GLB", export_extras=True)
