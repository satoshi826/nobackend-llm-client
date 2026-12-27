# Objects that show their children at each vertex or face, parts of a place that come on top of it, and children that
# hang on vertices
import bpy

bpy.ops.wm.read_factory_settings(use_empty=True)


def grid(name, where, n=2, size=4):
    bpy.ops.mesh.primitive_grid_add(x_subdivisions=n, y_subdivisions=n, size=size, location=where)
    obj = bpy.context.object
    obj.name = name
    for v in obj.data.vertices:
        v.co.z = 0.3 * v.co.x * v.co.y
    return obj


def cube(name, where, parent, size=0.5):
    bpy.ops.mesh.primitive_cube_add(size=size, location=where)
    obj = bpy.context.object
    obj.name = name
    obj.parent = parent
    return obj


def child_of(parent, name):
    obj = cube(name, (0.1, 0, 0.3), parent)
    obj.rotation_euler = (0.2, 0.1, 0.4)
    obj.scale.z = 2
    return obj


verts = grid("Verts", (0, 0, 0))
verts.rotation_euler.z = 0.5
verts.scale = (1, 1.5, 1)
child_of(verts, "OnVert")
verts.instance_type = "VERTS"

turned = grid("Turned", (8, 0, 0))
child_of(turned, "Along")
turned.instance_type = "VERTS"
turned.use_instance_vertices_rotation = True

faces = grid("Faces", (16, 0, 0), 3)
child_of(faces, "OnFace")
faces.instance_type = "FACES"

sized = grid("Sized", (24, 0, 0), 2)
more = sized.modifiers.new("More", "SUBSURF")
more.levels = 1
more.use_limit_surface = False
child_of(sized, "Sizes")
sized.instance_type = "FACES"
sized.use_instance_faces_scale = True
sized.instance_faces_scale = 0.7
sized.show_instancer_for_render = False

for i, mode in enumerate(["XYZ", "ZYX", "QUATERNION", "AXIS_ANGLE"]):
    obj = cube(f"Delta{i}", (i * 3, 10, 0), None, 1)
    obj.rotation_mode = mode
    if mode == "QUATERNION":
        obj.rotation_quaternion = (0.9, 0.1, 0.3, 0.2)
    elif mode == "AXIS_ANGLE":
        obj.rotation_axis_angle = (0.6, 1, 0, 1)
    else:
        obj.rotation_euler = (0.3, 0.2, 0.7)
    obj.delta_location = (0, 1, 0.5)
    obj.delta_rotation_euler = (0.5, -0.4, 0.2)
    obj.delta_rotation_quaternion = (0.8, 0, 0.4, 0.1)
    obj.delta_scale = (1, 2, 0.5)
obj = cube("Set", (0, 14, 0), None, 1)
obj.delta_location = (1, 0, 0)
obj.delta_rotation_euler = (0, 0, 0.8)
obj.delta_scale = (2, 1, 1)
obj.matrix_world = bpy.data.objects["Delta1"].matrix_world
obj.location.y += 4

ground = grid("Ground", (0, 20, 0), 3)
ground.rotation_euler = (0.2, 0.3, 0.4)
ground.scale = (1, 2, 1.5)
one = cube("One", (0, 0, 1), ground)
one.parent_type = "VERTEX"
one.parent_vertices = (5, 0, 0)
three = cube("Three", (0, 0, 1), ground)
three.parent_type = "VERTEX_3"
three.parent_vertices = (3, 7, 9)

bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-187.glb", export_apply=True)
