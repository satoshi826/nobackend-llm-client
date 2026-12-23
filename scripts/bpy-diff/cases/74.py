# Which numbers are floats and which are ints: a whole float prints with its .0, in properties, arrays, settings of
# modifiers and nodes, custom properties, what foreach_get reads and what methods return
import os

import bmesh
import bpy

bpy.ops.wm.read_factory_settings(use_empty=True)
out = []


def kinds(o, *names):
    for name in names:
        v = getattr(o, name)
        if not isinstance(v, (int, float, str)):
            v = [list(x) if hasattr(x, "__len__") else x for x in v]
        out.append(f"{name} {v!r}")


bpy.ops.mesh.primitive_cube_add(size=2)
o = bpy.context.object
kinds(o, "location", "dimensions", "empty_display_size", "active_material_index", "rotation_axis_angle", "matrix_world")
me = o.data
kinds(me, "remesh_voxel_adaptivity")
kinds(me.polygons[0], "area", "center", "vertices", "index", "material_index", "loop_start", "loop_total")
kinds(me.edges[0], "vertices", "index")
kinds(me.vertices[6], "co", "index")
kinds(me.uv_layers[0].data[0], "uv")
o.vertex_groups.new(name="G").add([0], 1, "REPLACE")
kinds(me.vertices[0].groups[0], "weight", "group")
out.append(o.vertex_groups[0].weight(0))
for data, name, n in ((me.vertices, "co", 3), (me.loops, "vertex_index", 1), (me.polygons, "loop_total", 1)):
    seq = [0] * len(data) * n
    data.foreach_get(name, seq)
    out.append(seq[:6])

for name, kind, settings in (
    ("Array", "ARRAY", "count relative_offset_displace constant_offset_displace merge_threshold"),
    ("Mirror", "MIRROR", "use_axis merge_threshold offset_u"),
    ("Bevel", "BEVEL", "width segments profile"),
    ("Solidify", "SOLIDIFY", "thickness offset material_offset"),
    ("Displace", "DISPLACE", "strength mid_level"),
    ("Subsurf", "SUBSURF", "levels render_levels"),
):
    m = o.modifiers.new(name, kind)
    if kind == "BEVEL":
        m.width = 1
    kinds(m, *settings.split())

for kind, names in (("POINT", "energy exposure"), ("SUN", "energy angle"), ("SPOT", "spot_size spot_blend"), ("AREA", "size size_y")):
    light = bpy.data.lights.new(kind, kind)
    light.energy = 5
    kinds(light, "color", *names.split())
cam = bpy.data.cameras.new("C")
cam.lens = 50
kinds(cam, "lens", "clip_end", "shift_x", "sensor_width")
s = bpy.context.scene
kinds(s, "frame_current", "frame_start", "frame_end", "frame_step", "frame_float", "frame_subframe")
kinds(s.render, "fps", "fps_base", "resolution_x", "resolution_percentage", "pixel_aspect_x")
kinds(s.unit_settings, "scale_length")

mat = bpy.data.materials.new("M")
mat.use_nodes = True
kinds(mat, "diffuse_color", "metallic", "roughness")
b = mat.node_tree.nodes["Principled BSDF"]
b.inputs["Metallic"].default_value = 1
for name in ("Base Color", "Metallic", "Coat Weight", "Emission Color"):
    kinds(b.inputs[name], "default_value")
n = mat.node_tree.nodes.new("ShaderNodeValToRGB")
kinds(n.color_ramp.elements[1], "position", "color", "alpha")
n = mat.node_tree.nodes.new("ShaderNodeTexBrick")
kinds(n, "offset", "offset_frequency", "squash", "squash_frequency")
kinds(n.inputs["Scale"], "default_value")
n = mat.node_tree.nodes.new("ShaderNodeValue")
n.outputs[0].default_value = 3
kinds(n.outputs[0], "default_value")

cu = bpy.data.curves.new("Curve", "CURVE")
kinds(cu, "bevel_depth", "bevel_resolution", "resolution_u", "extrude", "offset")
sp = cu.splines.new("POLY")
kinds(sp.points[0], "co", "radius", "tilt", "weight")
kinds(bpy.data.curves.new("Text", "FONT"), "size", "space_line", "shear")

o.location = (1, 2, 3)
o.keyframe_insert("location", frame=10)
o.keyframe_insert("location", frame=20)
fc = o.animation_data.action.layers[0].strips[0].channelbags[0].fcurves[0]
kinds(fc, "array_index")
kinds(fc.keyframe_points[0], "co")
out.append(fc.evaluate(10))
kinds(o.animation_data.action, "frame_range")

bm = bmesh.new()
bm.from_mesh(me)
bm.faces.ensure_lookup_table()
bm.edges.ensure_lookup_table()
out += [round(bm.calc_volume(), 4), bm.faces[0].calc_area(), bm.edges[0].calc_length(), bm.faces[0].index, bm.verts[:][0].co.x]
bm.free()

for k, v in {"float": 1.0, "int": 1, "half": 0.5, "true": True, "text": "1.0"}.items():
    o[k] = v
    out.append(o[k])
o["floats"] = [1.0, 2.0]
o["ints"] = [1, 2]
o["mixed"] = [1.0, 2.5, 3.0]
out += [list(o[k]) for k in ("floats", "ints", "mixed")]
o["both"] = {"a": 1.0, "b": 1}
out += [o["both"]["a"], o["both"]["b"], f"{o['float']}"]

s["out"] = str(out)
bpy.ops.export_scene.gltf(filepath=os.environ.get("OUT", "/tmp/") + "74.glb", export_format="GLB", export_extras=True)
