# Projects UVs from a sphere and a cylinder: from every direction, over the end of the turn, at the poles, by the picture's shape
import bpy, math, random
out = []


def link(name, verts, faces):
    me = bpy.data.meshes.new(name)
    me.from_pydata(verts, [], faces)
    o = bpy.data.objects.new(name, me)
    bpy.context.collection.objects.link(o)
    return o


def soup(seed):
    """Faces that wind about the axis, some with corners on it"""
    random.seed(seed)
    verts, faces = [(-1, -1, -1), (1, 1, 1), (1, -1, -1)], [(0, 1, 2)]
    for i in range(24):
        start, turn, k = random.uniform(-math.pi, math.pi), random.uniform(0.5, 5.5), random.choice((3, 4, 5))
        first = len(verts)
        for j in range(k):
            a, r = start + turn * (j + random.uniform(-0.2, 0.2)) / k, 0 if j < i % 2 else random.uniform(0.2, 0.9)
            verts.append((r * math.cos(a), r * math.sin(a), random.uniform(-0.9, 0.9)))
        faces.append(tuple(range(first, first + k)))
    return link("soup", verts, faces)


def project(name, op, o, **options):
    bpy.ops.object.select_all(action="DESELECT")
    bpy.context.view_layer.objects.active = o
    o.select_set(True)
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    done = op(**options)
    bpy.ops.object.mode_set(mode="OBJECT")
    out.append([name, sorted(done), [round(c, 3) + 0.0 for d in o.data.uv_layers.active.data for c in d.uv]])


for op in (bpy.ops.uv.sphere_project, bpy.ops.uv.cylinder_project):
    for direction in ("VIEW_ON_EQUATOR", "VIEW_ON_POLES", "ALIGN_TO_OBJECT"):
        for align in ("POLAR_ZX", "POLAR_ZY"):
            o = soup(2)
            o.rotation_euler, o.scale, o.location = (1, 0.5, 0.2), (1, 2, 3), (3, 4, 5)
            bpy.context.view_layer.update()
            project(direction + align, op, o, direction=direction, align=align)
    project("fan", op, soup(3), pole="FAN", direction="ALIGN_TO_OBJECT")
    for size in ((64, 16), (16, 64)):
        for options in ({}, {"correct_aspect": False}, {"clip_to_bounds": True}, {"scale_to_bounds": True}):
            o = soup(4)
            m = bpy.data.materials.new("m")
            m.use_nodes = True
            n = m.node_tree.nodes.new("ShaderNodeTexImage")
            n.image = bpy.data.images.new("i", *size)
            m.node_tree.nodes.active = n
            o.data.materials.append(m)
            project("picture", op, o, **options)
for direction in ("VIEW_ON_EQUATOR", "VIEW_ON_POLES", "ALIGN_TO_OBJECT"):
    project("radius", bpy.ops.uv.cylinder_project, soup(5), radius=3, direction=direction)

for o in list(bpy.data.objects):
    bpy.data.objects.remove(o)
for m in list(bpy.data.materials):
    bpy.data.materials.remove(m)
bpy.ops.mesh.primitive_cylinder_add(vertices=8)
o = bpy.context.object
project("tin", bpy.ops.uv.cylinder_project, o, direction="ALIGN_TO_OBJECT")
bpy.context.scene["out"] = out
bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-210.glb", export_extras=True)
