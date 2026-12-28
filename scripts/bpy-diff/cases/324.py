# Data Transfer: weights, normals, UV maps and colors from the nearest places of another mesh, by the modifier and by the operator
import bpy
from math import cos, pi, sin

bpy.ops.wm.read_factory_settings(use_empty=True)


def ball(name, seg, ring, r, squash, at, smooth=False):
    pts = [(r * sin(pi * i / ring) * cos(2 * pi * (j + 0.3 * i) / seg), r * sin(pi * i / ring) * sin(2 * pi * (j + 0.3 * i) / seg) * squash, r * cos(pi * i / ring)) for i in range(1, ring) for j in range(seg)]
    pts = [(0, 0, r), *pts, (0, 0, -r)]
    last = len(pts) - 1
    faces = [(1 + i * seg + j, 1 + (i + 1) * seg + j, 1 + (i + 1) * seg + (j + 1) % seg, 1 + i * seg + (j + 1) % seg) for i in range(ring - 2) for j in range(seg)]
    faces += [(0, 1 + j, 1 + (j + 1) % seg) for j in range(seg)] + [(last, last - seg + (j + 1) % seg, last - seg + j) for j in range(seg)]
    me = bpy.data.meshes.new(name)
    me.from_pydata(pts, [], faces)
    o = bpy.data.objects.new(name, me)
    bpy.context.collection.objects.link(o)
    o.location = at
    if smooth:
        me.shade_smooth()
    return o


def fill(o):
    me = o.data
    uv = me.uv_layers.new(name="Map")
    paint = me.color_attributes.new("Paint", "FLOAT_COLOR", "CORNER")
    for l in me.loops:
        x, y, z = me.vertices[l.vertex_index].co
        uv.data[l.index].uv = (x * 0.4 + 0.5, z * 0.4 + 0.5)
        paint.data[l.index].color = (x * 0.4 + 0.5, y * 0.4 + 0.5, z * 0.4 + 0.5, 1)
    for name, axis in (("Side", 0), ("Top", 2)):
        g = o.vertex_groups.new(name=name)
        for v in me.vertices:
            if v.co[axis] > 0:
                g.add([v.index], min(1, v.co[axis]), "REPLACE")


body = ball("Body", 14, 9, 1, 0.8, (0, 0, 0), True)
fill(body)


def cloth(i, smooth=False, **settings):
    o = ball(f"Cloth {i}", 8, 6, 1.12, 0.85, (0.03, 0.02, 0.01), smooth)
    bpy.context.view_layer.objects.active = o
    m = o.modifiers.new("Take", "DATA_TRANSFER")
    m.object = body
    for k, v in settings.items():
        setattr(m, k, v)
    bpy.ops.object.datalayout_transfer(modifier="Take")
    return o


def shown(o, group):
    # What the weights are shows in where the vertices go
    d = o.modifiers.new("Out", "DISPLACE")
    d.vertex_group, d.strength, d.mid_level = group, 0.5, 0
    return o


verts = dict(use_vert_data=True, data_types_verts={"VGROUP_WEIGHTS"})
loops = dict(use_loop_data=True)
made = [shown(cloth(i, vert_mapping=k, **verts), ("Side", "Top")[i % 2]) for i, k in enumerate(("NEAREST", "EDGE_NEAREST", "EDGEINTERP_NEAREST", "POLY_NEAREST", "POLYINTERP_NEAREST", "POLYINTERP_VNORPROJ"))]
made += [shown(cloth("near", vert_mapping="POLYINTERP_NEAREST", use_max_distance=True, max_distance=0.13, **verts), "Side")]
made += [cloth(f"N {k}", loop_mapping=k, data_types_loops={"CUSTOM_NORMAL"}, **loops) for k in ("NEAREST_NORMAL", "NEAREST_POLYNOR", "NEAREST_POLY", "POLYINTERP_NEAREST", "POLYINTERP_LNORPROJ")]
made += [cloth(f"N {k}", True, **loops, loop_mapping="POLYINTERP_NEAREST", data_types_loops={"CUSTOM_NORMAL"}, mix_mode=k, mix_factor=0.7) for k in ("MIX", "ADD", "SUB", "REPLACE")]
made += [cloth(f"U {k}", loop_mapping=k, data_types_loops={"UV", "COLOR_CORNER"}, **loops) for k in ("NEAREST_POLYNOR", "POLYINTERP_NEAREST", "POLYINTERP_LNORPROJ")]
for i, o in enumerate(made):
    x = cloth("turned", True, loop_mapping="POLYINTERP_NEAREST", data_types_loops={"CUSTOM_NORMAL"}, **loops) if o.name == "Cloth N REPLACE" else None
    if x:
        x.rotation_euler, x.scale = (0.3, 0.5, 0.2), (1, 0.7, 1.1)

# One layer by its name
o = cloth("one", vert_mapping="POLYINTERP_NEAREST", **verts, **loops, loop_mapping="POLYINTERP_NEAREST", data_types_loops={"UV"})
m = o.modifiers["Take"]
m.layers_vgroup_select_src, m.layers_vgroup_select_dst = "Top", "Side"
m.layers_uv_select_src = "Map"
assert m.layers_vgroup_select_src == "Top" and m.layers_vgroup_select_dst == "Side"
shown(o, "Side")

for i, k in enumerate((dict(data_type="VGROUP_WEIGHTS", vert_mapping="POLYINTERP_NEAREST", layers_select_src="ALL", layers_select_dst="NAME"), dict(data_type="VGROUP_WEIGHTS"), dict(data_type="UV", loop_mapping="POLYINTERP_NEAREST"), dict(data_type="CUSTOM_NORMAL", loop_mapping="POLYINTERP_NEAREST"))):
    o = ball(f"Given {i}", 8, 6, 1.1, 0.9, (0.02, 0, 0))
    bpy.ops.object.select_all(action="DESELECT")
    o.select_set(True)
    body.select_set(True)
    bpy.context.view_layer.objects.active = body
    bpy.ops.object.data_transfer(**k)
    if i < 2:
        shown(o, "Side")

bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-324.glb", export_apply=True)
