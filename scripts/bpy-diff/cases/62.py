# Skins: automatic weights and groups made by hand, vertices no bone moves, meshes that are moved, scaled, mirrored,
# shared and changed by other modifiers, and the exporter's choices
import math
import os

import bmesh
import bpy
from mathutils import Vector

bpy.ops.wm.read_factory_settings(use_empty=True)
out = os.environ.get("OUT", "/tmp/")


def rig(name, bones, location=(0, 0, 0)):
    ob = bpy.data.objects.new(name, bpy.data.armatures.new(name))
    bpy.context.collection.objects.link(ob)
    bpy.context.view_layer.objects.active = ob
    bpy.ops.object.mode_set(mode="EDIT")
    for bone, head, tail, parent, connect in bones:
        b = ob.data.edit_bones.new(bone)
        b.head, b.tail = head, tail
        if parent:
            b.parent = ob.data.edit_bones[parent]
            b.use_connect = connect
    bpy.ops.object.mode_set(mode="OBJECT")
    ob.location = location
    return ob


def tube(name, rings=8, sides=10, radius=0.25, height=3.0):
    bm = bmesh.new()
    before = None
    for k in range(rings + 1):
        r = radius * (1 + 0.3 * math.sin(k))
        ring = [bm.verts.new((r * math.cos(a * math.tau / sides), r * math.sin(a * math.tau / sides), height * k / rings)) for a in range(sides)]
        if before:
            for a in range(sides):
                bm.faces.new((before[a], before[(a + 1) % sides], ring[(a + 1) % sides], ring[a]))
        before = ring
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    ob = bpy.data.objects.new(name, me)
    bpy.context.collection.objects.link(ob)
    return ob


def bind(rigged, *meshes, how="ARMATURE_AUTO"):
    bpy.ops.object.select_all(action="DESELECT")
    for m in meshes:
        m.select_set(True)
    rigged.select_set(True)
    bpy.context.view_layer.objects.active = rigged
    bpy.ops.object.parent_set(type=how)


# Automatic weights, on a mesh that stands elsewhere, turned and stretched, and on one beside the bones
leg = rig("Leg", [("Hip", (0, 0, 0), (0, 0, 0.4), None, False), ("Thigh", (0, 0, 0.4), (0, 0.1, 1.6), "Hip", True), ("Shin", (0, 0.1, 1.6), (0, 0, 3), "Thigh", True)], (4, 0, 0.5))
skin = tube("Skin")
skin.location = (4, 0, 0.5)
skin.rotation_euler = (0, 0, 0.3)
skin.scale = (1.5, 1, 1)
aside = tube("Aside")
aside.location = (4.1, 0, 0.5)
aside.scale = (0.8, 0.8, 1)
for p in skin.data.polygons:
    p.use_smooth = True
bind(leg, skin, aside)
bpy.ops.export_scene.gltf(filepath=out + "62-auto.glb", export_format="GLB")

# Groups by hand: more bones than four on a vertex, none on others, one that names no bone
hand = rig("Hand", [("Palm", (0, 0, 0), (0, 0, 0.5), None, False)] + [(f"Finger{i}", (0.2 * i - 0.4, 0, 0.5), (0.3 * i - 0.6, 0, 1.2), "Palm", False) for i in range(5)])
hand.data.bones["Finger4"].use_deform = False
glove = tube("Glove", rings=4, sides=8)
groups = [glove.vertex_groups.new(name=n) for n in ("Palm", "Finger0", "Finger1", "Finger2", "Finger3", "Finger4", "Other")]
for v in glove.data.vertices:
    if v.co.z > 2.5:
        groups[6].add([v.index], 1, "REPLACE")
        continue
    for i, g in enumerate(groups[:6]):
        g.add([v.index], (0.9, 0.1 + 0.02 * v.index, 0.3, 0.45, 0.05, 0.6)[i], "REPLACE")
groups[2].add([0, 1, 2], 0.5, "ADD")
groups[3].add(range(4), 0.1, "SUBTRACT")
groups[1].remove([5, 6])
glove.vertex_groups["Palm"].name = "Wrist"
glove.vertex_groups["Wrist"].name = "Palm"
glove["note"] = [g.name for g in glove.vertex_groups] + [str(len(glove.data.vertices[0].groups)), str(round(sum(g.weight for g in glove.data.vertices[7].groups), 3))]
glove["group"] = [glove.vertex_groups["Finger2"].index, round(glove.vertex_groups["Finger1"].weight(1), 3)]
glove.modifiers.new("Armature", "ARMATURE").object = hand
bpy.ops.export_scene.gltf(filepath=out + "62-hand.glb", export_format="GLB", export_extras=True)
bpy.ops.export_scene.gltf(filepath=out + "62-all.glb", export_format="GLB", export_all_influences=True)
bpy.ops.export_scene.gltf(filepath=out + "62-deform.glb", export_format="GLB", export_def_bones=True)
bpy.ops.export_scene.gltf(filepath=out + "62-bare.glb", export_format="GLB", export_skins=False)

# Other modifiers beside the armature's: a mirrored arm, whose copy goes with the other side's bones
body = rig("Body", [("Trunk", (0, 0, 0), (0, 0, 1), None, False), ("Arm.L", (0.3, 0, 0.8), (1.3, 0, 0.8), "Trunk", False), ("Arm.R", (-0.3, 0, 0.8), (-1.3, 0, 0.8), "Trunk", False)], (0, 5, 0))
bpy.ops.mesh.primitive_cube_add(size=0.4, location=(0.8, 5, 0.8))
sleeve = bpy.context.object
sleeve.name = "Sleeve"
sleeve.scale = (3, 1, 1)
bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
sleeve.data.transform(__import__("mathutils").Matrix.Translation((0, -5, 0)))
sleeve.location = (0, 5, 0)
bind(body, sleeve)
sleeve.modifiers.new("Mirror", "MIRROR")
sub = sleeve.modifiers.new("Sub", "SUBSURF")
sub.levels = 1
twin = bpy.data.objects.new("Twin", sleeve.data)
bpy.context.collection.objects.link(twin)
twin.location = (0, 7, 0)
twin.modifiers.new("Armature", "ARMATURE").object = body
bpy.ops.export_scene.gltf(filepath=out + "62-applied.glb", export_format="GLB", export_apply=True)

# Two islands, one with no bone near; joined meshes keep their groups; another modifier applied
bpy.ops.mesh.primitive_uv_sphere_add(segments=12, ring_count=6, radius=0.2, location=(0, 5, 1.3))
head = bpy.context.object
head.name = "Head"
head.vertex_groups.new(name="Trunk").add(range(len(head.data.vertices)), 1.0, "REPLACE")
bpy.ops.object.select_all(action="DESELECT")
head.select_set(True)
skirt = tube("Skirt", rings=3, height=0.6)
skirt.location = (0, 5, 0.1)
bind(body, skirt)
bpy.ops.object.select_all(action="DESELECT")
head.select_set(True)
skirt.select_set(True)
bpy.context.view_layer.objects.active = skirt
bpy.ops.object.join()
skirt.modifiers.new("Thick", "SOLIDIFY").thickness = 0.02
bpy.ops.object.modifier_move_to_index(modifier="Thick", index=0)
bpy.ops.object.modifier_apply(modifier="Thick")
bpy.ops.export_scene.gltf(filepath=out + "62-joined.glb", export_format="GLB")
