# Lattices and the Lattice modifier: every interpolation, points moved, inside and outside the box, both objects turned
# and scaled, strength and a vertex group, use_outside (which moves the inner points when set), and the ways to make and change a lattice
import bpy
import bmesh
import math
from mathutils import Matrix, Vector

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene


def lattice(name, u, v, w, kind="KEY_BSPLINE", location=(0, 0, 0), before=False):
    lt = bpy.data.lattices.new(name)
    obj = bpy.data.objects.new(name, lt)
    # Without an object the points are 1 apart; with one they fill the unit box
    if before:
        lt.points_u, lt.points_v, lt.points_w = u, v, w
    scene.collection.objects.link(obj)
    if not before:
        lt.points_u, lt.points_v, lt.points_w = u, v, w
    lt.interpolation_type_u = lt.interpolation_type_v = lt.interpolation_type_w = kind
    obj.location = location
    return obj


def ball(name, location, subdivisions=3, radius=0.6):
    bm = bmesh.new()
    bmesh.ops.create_icosphere(bm, subdivisions=subdivisions, radius=radius)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    obj = bpy.data.objects.new(name, me)
    scene.collection.objects.link(obj)
    obj.location = location
    return obj


def bend(obj, by, **settings):
    m = obj.modifiers.new("Lattice", "LATTICE")
    m.object = by
    for k, v in settings.items():
        setattr(m, k, v)


def twist(lt):
    for i, p in enumerate(lt.points):
        c = p.co
        p.co_deform = Vector((c.x + 0.3 * c.z, c.y * (1 + 0.6 * c.z) + 0.1 * math.sin(i), c.z + 0.25 * c.x * c.y + 0.07 * (i % 3)))


for i, kind in enumerate(("KEY_LINEAR", "KEY_CARDINAL", "KEY_CATMULL_ROM", "KEY_BSPLINE")):
    cage = lattice(f"cage{i}", 4, 3, 5, kind, (i * 3, 0, 0))
    twist(cage.data)
    bend(ball(f"ball{i}", (i * 3 + 0.1, 0.05, 0), radius=0.7), cage)
    # Spaced 1 apart, and flat along one axis
    wide = lattice(f"wide{i}", 3, 1, 2, kind, (i * 3, 3, 0), before=True)
    twist(wide.data)
    bend(ball(f"wball{i}", (i * 3, 3, 0.2), radius=1.2), wide)

# Turned and scaled objects, strength, a vertex group and its invert
for i, settings in enumerate(({"strength": 1.0}, {"strength": 0.4}, {"strength": -0.7}, {"vertex_group": "top"}, {"vertex_group": "top", "invert_vertex_group": True})):
    cage = lattice(f"turned{i}", 3, 3, 3, location=(i * 3, 6, 0))
    cage.rotation_euler = (0.4, 0.2, 0.9)
    cage.scale = (1.5, 2, 1.2)
    twist(cage.data)
    obj = ball(f"tball{i}", (i * 3 + 0.2, 6, 0.1))
    obj.rotation_euler = (0.3, -0.5, 0.2)
    obj.scale = (1.3, 0.8, 1.1)
    group = obj.vertex_groups.new(name="top")
    for v in obj.data.vertices:
        if v.co.z > -0.2:
            group.add([v.index], min(1.0, 0.4 + v.co.z), "REPLACE")
    bend(obj, cage, **settings)

# use_outside moves the inner points to follow the sides once, when set; those moved afterwards stay
for i, outside in enumerate((False, True)):
    cage = lattice(f"shell{i}", 5, 4, 3, "KEY_LINEAR", (i * 3, 9, 0))
    twist(cage.data)
    for p in cage.data.points:
        if max(abs(p.co.x), abs(p.co.y), abs(p.co.z)) < 0.49:
            p.co_deform.z += 0.8
    cage.data.use_outside = outside
    cage.data.points[1 + 5 * (1 + 4)].co_deform.x += 0.6
    bend(ball(f"sball{i}", (i * 3, 9, 0), radius=0.45), cage)

# Made by the operator, sized by its radius, and its points moved by a matrix and by applying the object's transform
bpy.ops.object.add(type="LATTICE", radius=2, location=(0, 12, 0))
made = bpy.context.object
made.data.points_u = made.data.points_w = 4
twist(made.data)
bend(ball("oball", (0.3, 12, 0.2)), made)

moved = lattice("matrix", 2, 2, 4, location=(3, 12, 0))
moved.data.transform(Matrix.Rotation(0.6, 4, "Z") @ Matrix.Scale(1.4, 4, (1, 0, 0)))
bend(ball("mball", (3, 12, 0)), moved)

applied = lattice("applied", 3, 2, 2, location=(6, 12, 0))
twist(applied.data)
applied.scale = (2, 1.5, 1.5)
applied.rotation_euler = (0, 0, 0.5)
bpy.ops.object.select_all(action="DESELECT")
applied.select_set(True)
bpy.context.view_layer.objects.active = applied
bpy.ops.object.transform_apply(location=False, rotation=True, scale=True)
bend(ball("aball", (6, 12, 0)), applied)

assert len(made.data.points) == 32 and made.type == "LATTICE"

bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-184.glb", export_apply=True)
