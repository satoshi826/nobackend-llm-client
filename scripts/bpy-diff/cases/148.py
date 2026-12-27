# A vertex group that masks an Armature modifier, and one that says what a Decimate takes first. Which edges go is our own
# choice, so what a Decimate leaves is compared by where it leaves how much
import bpy

bpy.ops.wm.read_factory_settings(use_empty=True)
out = []


def group(o, name, weights):
    g = o.vertex_groups.new(name=name)
    for i, w in weights.items():
        g.add([i], w, "REPLACE")


def rig(name, turn):
    o = bpy.data.objects.new(name, bpy.data.armatures.new(name))
    bpy.context.collection.objects.link(o)
    bpy.context.view_layer.objects.active = o
    bpy.ops.object.mode_set(mode="EDIT")
    a = o.data.edit_bones.new("A")
    a.head, a.tail = (-1, 0, 0), (0, 0, 0)
    b = o.data.edit_bones.new("B")
    b.head, b.tail, b.parent = (0, 0, 0), (1, 0, 0), a
    bpy.ops.object.mode_set(mode="OBJECT")
    o.pose.bones["A"].location = (0.1, 0.2, 0.3)
    o.pose.bones["B"].rotation_mode = "XYZ"
    o.pose.bones["B"].rotation_euler = (turn, 0, 0.4)
    return o


rigs = [rig("One", 0.8), rig("Two", -0.5)]
for masks in ([("Mask", False)], [("Mask", True)], [("Empty", False)], [("Empty", True)], [("None", True)], [("A", False)], [("Mask", False), ("Mask", True)], [("Mask", True), ("", False)]):
    bpy.ops.mesh.primitive_grid_add(x_subdivisions=4, y_subdivisions=3)
    o = bpy.context.object
    n = len(o.data.vertices)
    group(o, "A", {i: (i % 3) / 2 for i in range(n) if i % 5})
    group(o, "B", {i: (i % 4) / 3 for i in range(n) if i % 7})
    group(o, "Mask", {i: (i % 5) / 4 for i in range(n) if i % 4})
    group(o, "Empty", {})
    for by, (name, invert) in zip(rigs, masks):
        m = o.modifiers.new("Armature", "ARMATURE")
        m.object, m.vertex_group, m.invert_vertex_group = by, name, invert
    me = o.evaluated_get(bpy.context.evaluated_depsgraph_get()).data
    out.append(repr([masks, [[round(x, 4) + 0.0 for x in v.co] for v in me.vertices]]))
    bpy.data.objects.remove(o)

for name, ratio, settings in (
    ("Right", 0.5, {}), ("Right", 0.2, {"vertex_group_factor": 0.01}), ("Right", 0.5, {"invert_vertex_group": True}), ("Right", 0.5, {"vertex_group_factor": 0}),
    ("Slope", 0.5, {}), ("Slope", 0.5, {"invert_vertex_group": True}), ("Empty", 0.5, {}), ("Empty", 0.5, {"invert_vertex_group": True}), ("None", 0.5, {}),
):
    bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=4)
    o = bpy.context.object
    vs = o.data.vertices
    group(o, "Right", {v.index: 1 for v in vs if v.co.x > 0})
    group(o, "Slope", {v.index: (v.co.x + 1) / 2 for v in vs})
    group(o, "Empty", {})
    m = o.modifiers.new("Decimate", "DECIMATE")
    m.ratio, m.vertex_group, m.use_collapse_triangulate = ratio, name, True
    for k, v in settings.items():
        setattr(m, k, v)
    me = o.evaluated_get(bpy.context.evaluated_depsgraph_get()).data
    sides = [0, 0]
    for p in me.polygons:
        sides[p.center.x > 0] += 1
    slope = [abs(sum(g.weight for g in v.groups if g.group == 1) - (v.co.x + 1) / 2) < 0.05 for v in me.vertices]
    out.append(repr([name, settings, abs(len(me.polygons) - 1280 * ratio) < 3, [round(x / 100) for x in sides], all(slope)]))
    bpy.data.objects.remove(o)

bpy.context.scene["out"] = out
bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-148.glb", export_extras=True)
