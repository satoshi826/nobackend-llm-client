# Object operators: where the origin goes, copies and what they share, material slots, and meshes taken apart
import bpy

bpy.ops.wm.read_factory_settings(use_empty=True)
O = bpy.ops.object
out = []
place = 0


def alone(*objs):
    O.select_all(action="DESELECT")
    for o in objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]


def shaped():
    """A mesh off its origin, in an object moved, turned and scaled, with a child"""
    global place
    bpy.ops.mesh.primitive_cone_add(vertices=5, location=(place, 0, 0), rotation=(0.3, 0.4, 0.5))
    obj = bpy.context.object
    place += 6
    obj.scale = (1, 2, 0.5)
    for v in obj.data.vertices:
        v.co.x += 0.7 + v.index * 0.1
    child = bpy.data.objects.new("Child", None)
    bpy.context.collection.objects.link(child)
    child.parent, child.location = obj, (0, 0, 2)
    bpy.context.view_layer.update()
    alone(obj)
    return obj


bpy.context.scene.cursor.location = (1, 2, 3)
for kind, center in (("GEOMETRY_ORIGIN", "MEDIAN"), ("ORIGIN_GEOMETRY", "MEDIAN"), ("ORIGIN_GEOMETRY", "BOUNDS"), ("ORIGIN_CURSOR", "MEDIAN"), ("ORIGIN_CENTER_OF_MASS", "MEDIAN"), ("ORIGIN_CENTER_OF_VOLUME", "MEDIAN")):
    shaped()
    out.append(repr([kind, center, sorted(O.origin_set(type=kind, center=center))]))

# Copies: the data copied or shared, the parent and the target of a modifier followed
base = shaped()
other = shaped()
base.modifiers.new("Array", "ARRAY").count = 2
b = base.modifiers.new("Cut", "BOOLEAN")
b.object = other
base.data.materials.append(bpy.data.materials.new("Red"))
base.keyframe_insert("location", frame=1)
alone(base, other)
O.duplicate_move(TRANSFORM_OT_translate={"value": (0, 10, 0)})
copy = bpy.context.object
out.append(repr([copy.name, copy.data.name, copy.modifiers["Cut"].object.name, copy.animation_data.action.name, copy.data.materials[0].name, len(bpy.data.materials), [o.name for o in bpy.context.selected_objects]]))
alone(copy)
O.duplicate_move_linked(TRANSFORM_OT_translate={"value": (0, 10, 0)})
out.append(repr([bpy.context.object.data.name, bpy.context.object.data.users]))
O.select_all(action="DESELECT")
out.append(repr(sorted(O.duplicate())))

# Material slots, by face
bpy.ops.mesh.primitive_cube_add(location=(0, -8, 0))
cube = bpy.context.object
for i, name in enumerate(("A", "B", "C", "D")):
    O.material_slot_add()
    cube.active_material = bpy.data.materials.new(name)
    cube.active_material.diffuse_color[i % 3] = 0.1
for i, p in enumerate(cube.data.polygons):
    p.material_index = i % 3
bpy.ops.object.mode_set(mode="EDIT")
bpy.ops.mesh.select_all(action="DESELECT")
cube.active_material_index = 0
O.material_slot_select()
cube.active_material_index = 2
O.material_slot_assign()
bpy.ops.object.mode_set(mode="OBJECT")
cube.active_material_index = 0
O.material_slot_move(direction="DOWN")
O.material_slot_remove_unused()
out.append(repr([[s.name for s in cube.material_slots], cube.active_material_index, [p.material_index for p in cube.data.polygons]]))

# Taken apart by material, by what hangs together and by what is selected
alone(cube)
bpy.ops.object.mode_set(mode="EDIT")
bpy.ops.mesh.separate(type="MATERIAL")
bpy.ops.object.mode_set(mode="OBJECT")
out.append(repr([(o.name, len(o.data.polygons), [s.name for s in o.material_slots]) for o in bpy.context.selected_objects]))
bpy.ops.mesh.primitive_uv_sphere_add(segments=6, ring_count=4, location=(5, -8, 0))
bpy.ops.object.mode_set(mode="EDIT")
bpy.ops.mesh.primitive_cube_add(location=(5, -8, 3))
bpy.ops.mesh.primitive_cone_add(vertices=4, location=(5, -8, 6))
bpy.ops.mesh.separate(type="LOOSE")
bpy.ops.object.mode_set(mode="OBJECT")
out.append(repr([(o.name, [v.co.z > 0 for v in o.data.vertices]) for o in bpy.context.selected_objects]))
bpy.ops.mesh.primitive_cube_add(location=(10, -8, 0))
bpy.ops.object.mode_set(mode="EDIT")
bpy.ops.mesh.select_all(action="SELECT")
bpy.ops.mesh.inset(thickness=0.3, use_individual=True)
bpy.ops.mesh.separate(type="SELECTED")
bpy.ops.object.mode_set(mode="OBJECT")
out.append(repr([(o.name, len(o.data.polygons)) for o in bpy.context.selected_objects]))

bpy.context.scene["out"] = out
bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-155.glb", export_extras=True)
