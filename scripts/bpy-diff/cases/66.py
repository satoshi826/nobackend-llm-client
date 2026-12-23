# Shade Auto Smooth: what it leaves on the object, the shading it makes, and what takes it away
import json
import math
import os

import bpy


def fresh(**kw):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.mesh.primitive_cylinder_add(vertices=24, **kw)
    return bpy.context.object


def state(o):
    e = o.evaluated_get(bpy.context.evaluated_depsgraph_get()).data
    return [
        [(m.name, m.type, m.use_pin_to_last) for m in o.modifiers],
        sum(p.use_smooth for p in o.data.polygons), sum(x.use_edge_sharp for x in o.data.edges),
        sum(p.use_smooth for p in e.polygons), sum(x.use_edge_sharp for x in e.edges),
    ]


auto = bpy.ops.object.shade_auto_smooth
out = {}
o = fresh()
out["default"] = [list(auto()), state(o)]
bevel = o.modifiers.new("Bevel", "BEVEL")
bevel.width = 0.1
bevel.segments = 4
out["others go before it"] = state(o)
out["again, with an angle"] = [list(auto(angle=0.2)), state(o)]
out["off"] = [list(auto(use_auto_smooth=False)), state(o)]
o = fresh()
o.data.edges[3].use_edge_sharp = True
auto(angle=math.radians(100))
o.data.polygons[2].use_smooth = False
out["marked by hand"] = state(o)
for name in ("shade_flat", "shade_smooth", "shade_smooth_by_angle"):
    o = fresh()
    auto()
    getattr(bpy.ops.object, name)()
    out[name] = state(o)
o = fresh()
auto()
bpy.ops.object.modifier_apply(modifier="Smooth by Angle")
out["applied"] = state(o)
o = fresh(radius=0.77, depth=0.33)
o.select_set(False)
out["not selected"] = [list(auto()), state(o)]
bpy.ops.object.mode_set(mode="EDIT")
try:
    auto()
except RuntimeError as e:
    out["edit mode"] = str(e).strip()

o = fresh()
bevel = o.modifiers.new("Bevel", "BEVEL")
bevel.width = 0.1
bevel.segments = 4
auto()
for k, v in out.items():
    o[k] = json.dumps(v)
bpy.ops.export_scene.gltf(filepath=os.environ.get("OUT", "/tmp/") + "66.glb", export_format="GLB", export_apply=True, export_extras=True)
