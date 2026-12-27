# Instances of collections: placed, turned and scaled, one inside another, with an offset, from a collection that is left
# out of the view layer, with parts that are hidden, hang on one another, move, or are no meshes
import bpy
import math

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
root = scene.collection


def cube(name, where, collection, size=1.0, parent=None):
    bpy.ops.mesh.primitive_cube_add(size=size, location=where)
    obj = bpy.context.object
    obj.name = name
    for c in list(obj.users_collection):
        c.objects.unlink(obj)
    collection.objects.link(obj)
    if parent:
        obj.parent = parent
    return obj


def collection(name, parent=root):
    c = bpy.data.collections.new(name)
    parent.children.link(c)
    return c


def instance(name, of, where, into=root, turn=0.0, scale=1.0, parent=None):
    obj = bpy.data.objects.new(name, None)
    obj.instance_type = "COLLECTION"
    obj.instance_collection = of
    obj.location = where
    obj.rotation_euler.z = turn
    obj.scale = (scale, scale, scale * 1.2)
    obj.parent = parent
    into.objects.link(obj)
    return obj


# A chair whose legs hang on its seat, with a part that is hidden and one that is not rendered
chair = collection("Chair")
seat = cube("Seat", (0, 0, 1), chair)
seat.modifiers.new("Round", "BEVEL").width = 0.1
for i, (x, y) in enumerate([(-0.4, -0.4), (0.4, 0.4)]):
    cube(f"Leg{i}", (x, y, -0.7), chair, 0.2, seat)
cube("Ghost", (0, 0, 3), chair).hide_viewport = True
cube("Draft", (0, 0, 4), chair).hide_render = True
inner = collection("Cushions", chair)
cube("Cushion", (0.1, 0, 1.6), inner, 0.5)
chair.instance_offset = (0, 0, 0.5)

# A part that hangs on what is not in the collection
stand = cube("Stand", (0, 8, 0), root)
part = collection("Part")
cube("Hung", (1, 0, 0), part, 0.5, stand)

# A room with a chair, a lamp and a camera in it
room = collection("Room")
cube("Wall", (0, 3, 1), room, 2)
instance("ChairInRoom", chair, (1, 1, 0), room, 0.5)
lamp = bpy.data.objects.new("Lamp", bpy.data.lights.new("Lamp", "POINT"))
lamp.location.z = 3
room.objects.link(lamp)
cam = bpy.data.objects.new("Cam", bpy.data.cameras.new("Cam"))
cam.location = (0, -5, 1)
room.objects.link(cam)

instance("Room1", room, (12, 0, 0), turn=0.3)
second = instance("Room2", room, (24, 0, 0), turn=-0.6, scale=1.5)
instance("Lone", chair, (-6, 0, 0), scale=2)
instance("Hangs", chair, (0, 0, 2), parent=second)
instance("PartOf", part, (-6, 8, 0))
instance("Empty", collection("Nothing"), (-9, 0, 0))

# Its first collection is only there to be placed
kit = collection("Kit")
cube("Brick", (0, 0, 0), kit)
instance("Bricks", kit, (-6, -8, 0))
bpy.context.view_layer.layer_collection.children["Kit"].exclude = True

# One that moves, and one whose part moves
mover = instance("Mover", inner, (0, -8, 0))
mover.keyframe_insert("location", frame=1)
mover.location.x = 4
mover.keyframe_insert("location", frame=20)
moving = collection("Moving")
wheel = cube("Wheel", (0, 0, 0), moving)
wheel.keyframe_insert("rotation_euler", frame=1)
wheel.rotation_euler.x = math.pi / 2
wheel.keyframe_insert("rotation_euler", frame=20)
instance("Car", moving, (8, -8, 0))

bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-181.glb", export_apply=True, export_lights=True, export_cameras=True)
bpy.ops.object.select_all(action="DESELECT")
second.select_set(True)
bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-181s.glb", use_selection=True)
