# The first of a row of numbers set alone: the x of a Transformation constraint's ranges, the u of a Mirror's and an
# Array's offsets, and the x of a bone's IK limits
import bpy

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.mesh.primitive_cube_add(size=0.5, location=(3, 1, 2), rotation=(0.4, 0.2, 0.9))
mover = bpy.context.object
mover.scale = (1.5, 1.2, 0.8)
for k, (what, to) in enumerate([("LOCATION", "ROTATION"), ("ROTATION", "SCALE"), ("SCALE", "LOCATION")]):
    bpy.ops.mesh.primitive_cube_add(size=0.5, location=(0, k * 2, 0))
    c = bpy.context.object.constraints.new("TRANSFORM")
    c.target, c.map_from, c.map_to = mover, what, to
    tail = {"LOCATION": "", "ROTATION": "_rot", "SCALE": "_scale"}
    setattr(c, "from_min_x" + tail[what], -0.5)
    setattr(c, "from_max_x" + tail[what], 4)
    setattr(c, "to_min_x" + tail[to], 0.25)
    setattr(c, "to_max_x" + tail[to], 1.75)

bpy.ops.mesh.primitive_plane_add(size=1, location=(6, 0, 0))
o = bpy.context.object
m = o.modifiers.new("Mirror", "MIRROR")
m.use_mirror_u, m.mirror_offset_u, m.offset_u = True, 0.25, 0.5
a = o.modifiers.new("Array", "ARRAY")
a.count, a.offset_u = 3, 0.1

arm = bpy.data.armatures.new("Rig")
rig = bpy.data.objects.new("Rig", arm)
bpy.context.collection.objects.link(rig)
bpy.context.view_layer.objects.active = rig
bpy.ops.object.mode_set(mode="EDIT")
b = arm.edit_bones.new("B")
b.head, b.tail = (0, 0, 0), (0, 0, 1)
bpy.ops.object.mode_set(mode="OBJECT")
p = rig.pose.bones["B"]
p.use_ik_limit_x, p.ik_min_x, p.ik_max_x, p.ik_stiffness_x = True, -0.5, 1.25, 0.3
bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-190.glb", export_apply=True, export_extras=True)
