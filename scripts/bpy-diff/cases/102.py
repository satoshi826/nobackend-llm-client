import json
import math
import os

import bpy

bpy.ops.wm.read_factory_settings(use_empty=True)
out = []
bpy.ops.mesh.primitive_grid_add(x_subdivisions=4, y_subdivisions=4, size=2)
o = bpy.context.object
me = o.data
A = me.attributes
OWN = (".select", ".uv_select", ".corner", ".edge")


def names():
    return sorted((a.name, a.data_type, a.domain, len(a.data)) for a in A if not a.name.startswith(OWN))


out.append(names())
height = A.new(name="height", type="FLOAT", domain="POINT")
for v in me.vertices:
    height.data[v.index].value = math.sin(v.co.x * 2) * 0.3
A["position"].data[0].vector = (-1, -1, 0.5)
kind = A.new("kind", "INT", "FACE")
kind.data.foreach_set("value", [i % 3 for i in range(16)])
A.new("wet", "BOOLEAN", "POINT").data[3].value = True
flow = A.new("flow", "FLOAT_VECTOR", "POINT")
flow.data.foreach_set("vector", [i * 0.01 for i in range(75)])
A.new("second", "FLOAT2", "CORNER").data[2].vector = (0.25, 0.75)
tint = A.new("tint", "FLOAT_COLOR", "POINT")
for v in me.vertices:
    tint.data[v.index].color = (v.co.x * 0.5 + 0.5, 0.2, 0.1, 1)
A.new("sharp_edge", "BOOLEAN", "EDGE").data[4].value = True
A.new("material_index", "INT", "FACE")
out.append([A.new("height", "FLOAT", "EDGE").name, A.new("", "INT", "POINT").name, me.uv_layers.keys(), me.color_attributes.keys(), A.active_color.name, "height" in A, A.get("none") is None, A.domain_size("FACE")])
got = [0.0] * 25
height.data.foreach_get("value", got)
out.append([[round(x, 4) for x in got], [k.value for k in kind.data], [w.value for w in A["wet"].data][:5], [round(x, 4) for x in flow.data[7].vector], [e.index for e in me.edges if e.use_edge_sharp]])
for what in (lambda: A.remove(A["position"]), lambda: A.new("c", "FLOAT", "CURVE"), lambda: A.new("c", "REAL", "POINT"), lambda: setattr(kind.data[0], "value", 2.5), lambda: A["none"], lambda: height.data.foreach_set("value", [1.0])):
    try:
        what()
    except Exception as e:
        out.append([type(e).__name__, str(e).strip()])
A.remove(A["height.001"])
A["Attribute"].name = "given"
out.append(names())
# Heights from the attribute, and what is there after a modifier is applied
for v in me.vertices:
    v.co.z += me.attributes["height"].data[v.index].value
for p in me.polygons:
    if me.attributes["kind"].data[p.index].value == 1:
        p.use_smooth = True
c = o.copy()
c.data = me.copy()
c.location.x = 3
bpy.context.collection.objects.link(c)
bpy.context.view_layer.objects.active = c
c.modifiers.new("Triangulate", "TRIANGULATE")
bpy.ops.object.modifier_apply(modifier="Triangulate")
out.append([[round(x.value, 4) for x in c.data.attributes["height"].data], len(c.data.attributes["kind"].data), sum(x.value for x in c.data.attributes["kind"].data)])

bpy.context.scene["out"] = json.dumps(out)
bpy.ops.export_scene.gltf(filepath=os.environ.get("OUT", "/tmp/") + "102.glb", export_format="GLB", export_extras=True)
