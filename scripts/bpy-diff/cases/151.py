# Metaballs: each type of element, what they add up to over objects of one family, and what becomes a mesh of them
import bpy
from mathutils import Matrix

bpy.ops.wm.read_factory_settings(use_empty=True)
out = []


def shape(label, obj):
    e = obj.evaluated_get(bpy.context.evaluated_depsgraph_get())
    me = e.to_mesh()
    n = len(me.vertices)
    middle = [round(sum(v.co[i] for v in me.vertices) / n, 3) + 0.0 for i in range(3)] if n else None
    out.append(repr([label, n, sorted(len(p.vertices) for p in me.polygons).count(4), len(me.polygons), middle, round(sum(p.area for p in me.polygons), 2), [round(x, 3) for x in obj.dimensions]]))
    e.to_mesh_clear()


def metaball(name, resolution=0.2, location=(0, 0, 0)):
    data = bpy.data.metaballs.new(name)
    data.resolution = resolution
    obj = bpy.data.objects.new(name, data)
    obj.location = location
    bpy.context.collection.objects.link(obj)
    return obj


for i, kind in enumerate(("BALL", "CAPSULE", "PLANE", "ELLIPSOID", "CUBE")):
    o = metaball(kind.title(), location=(i * 5, 0, 0))
    e = o.data.elements.new(type=kind)
    out.append(repr([e.type, e.radius, e.stiffness, e.size_x, e.size_y, e.size_z, e.use_negative, e.hide]))
    e.co = (0.2, 0.1, -0.3)
    e.rotation = (0.9, 0.3, 0.2, -0.1)
    e.radius = 1.4
    shape(kind, o)
    n = o.data.elements.new()
    n.co = (0.9, 0.4, 0)
    n.use_negative = True
    n.radius = 0.9
    shape(kind + " cut", o)
    n.hide = True
    o.data.threshold = 0.3
    shape(kind + " more", o)

# A cloud over three objects, the last in its own scale and material
cloud = metaball("Cloud", 0.3, (0, 6, 0))
cloud.data.materials.append(bpy.data.materials.new("White"))
for i in range(5):
    cloud.data.elements.new().co = (i * 0.8, (i * i) % 3 * 0.4, 0.2 * i)
for k in range(2):
    part = metaball("Cloud.%03d" % (k + 1), 0.15, (1 + k, 7, 0.5))
    part.data.elements.new(type="ELLIPSOID").radius = 1 + k
    part.scale = (1, 1 + k, 0.8)
    part.rotation_euler.z = 0.4
shape("Cloud", cloud)
shape("Cloud.002", part)

# Added by the operator, moved in data
bpy.ops.object.metaball_add(type="CUBE", radius=1.2, location=(6, 6, 0), rotation=(0, 0, 0.5))
drop = bpy.context.object
drop.scale = (1, 2, 1.5)
bpy.ops.object.transform_apply(location=False)
drop.data.transform(Matrix.Rotation(0.6, 4, "X"))
out.append(repr([drop.name, drop.data.name, [[round(x, 3) + 0.0 for x in (*e.co, *e.rotation, e.radius, e.size_x)] for e in drop.data.elements]]))
drop.data.resolution = 0.25
shape("Drop", drop)

bpy.ops.object.select_all(action="SELECT")
bpy.context.view_layer.objects.active = cloud
bpy.ops.object.convert(target="MESH")
out.append(repr([sorted((o.name, o.type, o.select_get(), len(o.data.vertices), [m.name for m in o.data.materials]) for o in bpy.data.objects), bpy.context.object.name, len(bpy.data.metaballs)]))
bpy.context.scene["out"] = out
bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-151.glb", export_extras=True)
