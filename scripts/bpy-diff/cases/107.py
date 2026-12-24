# The layers of a bmesh: weights, colors, values and the Skin modifier's radii, set on its elements
import bpy, bmesh, json, os
from mathutils import Matrix, Vector

bpy.ops.wm.read_factory_settings(use_empty=True)
out = []
r = lambda v: [round(x, 4) for x in v]


def add(name, bm):
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    o = bpy.data.objects.new(name, me)
    bpy.context.collection.objects.link(o)
    return o


def weights(o):
    return [sorted((g.group, round(g.weight, 4)) for g in v.groups) for v in o.data.vertices]


# A puppet: weights by index before the groups are there, on parts made one after the other
bones = ["Body", "Head", "Arm"]
bm = bmesh.new()
dl = bm.verts.layers.deform.verify()
for i, (place, size) in enumerate((((0, 0, 1), 1), ((0, 0, 2), 0.7), ((0.9, 0, 1.2), 0.4))):
    for v in bmesh.ops.create_cube(bm, size=size, matrix=Matrix.Translation(place))["verts"]:
        v[dl][i] = 1.0
bm.verts.ensure_lookup_table()
low = min(bm.verts, key=lambda v: v.co.z)
low[dl][1] = 0.25
out.append([low[dl].items(), 2 in low[dl], low[dl].get(2, 9), len(low[dl])])
bmesh.ops.subdivide_edges(bm, edges=[e for e in bm.edges if low in e.verts], cuts=1)
puppet = add("Puppet", bm)
for n in bones:
    puppet.vertex_groups.new(name=n)
out.append(weights(puppet))
arm = bpy.data.armatures.new("Rig")
rig = bpy.data.objects.new("Rig", arm)
bpy.context.collection.objects.link(rig)
bpy.context.view_layer.objects.active = rig
bpy.ops.object.mode_set(mode="EDIT")
for n, head, tail in (("Body", (0, 0, 0.5), (0, 0, 1.5)), ("Head", (0, 0, 1.6), (0, 0, 2.4)), ("Arm", (0.7, 0, 1.2), (1.1, 0, 1.2))):
    b = arm.edit_bones.new(n)
    b.head, b.tail = head, tail
bpy.ops.object.mode_set(mode="OBJECT")
puppet.parent = rig
puppet.modifiers.new("Armature", "ARMATURE").object = rig

# The mesh that has groups keeps them, whatever is written to it
bm = bmesh.new()
bmesh.ops.create_cube(bm, size=1)
keep = add("Keep", bm)
for n in "AB":
    keep.vertex_groups.new(name=n)
keep.vertex_groups["B"].add([0, 1, 2], 0.5, "REPLACE")
bm = bmesh.new()
bm.from_mesh(keep.data)
bm.verts.ensure_lookup_table()
dl = bm.verts.layers.deform.active
top = bm.verts.new((0, 0, 1))
top[dl][0] = 0.75
bm.faces.new((bm.verts[0], bm.verts[1], top))
del bm.verts[2][dl][1]
bm.to_mesh(keep.data)
bm.free()
out.append([[g.name for g in keep.vertex_groups], weights(keep)])
keep.location.x = 3

# Colors of the corners, and of the vertices, which a material shows
for i, seq in enumerate(("loops", "verts")):
    bm = bmesh.new()
    layer = getattr(bm, seq).layers.float_color.new("Paint")
    bmesh.ops.create_grid(bm, x_segments=2, y_segments=2, size=1)
    out.append(r(next(iter(bm.faces)).loops[0][layer] if seq == "loops" else next(iter(bm.verts))[layer]))
    for f in bm.faces:
        for l in f.loops:
            c = (l.vert.co.x / 2 + 0.5, l.vert.co.y / 2 + 0.5, f.index / 4, 1)
            if seq == "loops":
                l[layer] = c
            else:
                l.vert[layer] = Vector((*c[:2], 0, 1))
    o = add("Painted " + seq, bm)
    o.location.x = 6 + i * 3
    m = bpy.data.materials.new("Paint " + seq)
    m.use_nodes = True
    n = m.node_tree.nodes.new("ShaderNodeVertexColor")
    n.layer_name = "Paint"
    m.node_tree.links.new(n.outputs["Color"], m.node_tree.nodes["Principled BSDF"].inputs["Base Color"])
    o.data.materials.append(m)
    out.append([(a.name, a.domain, a.data_type, r(a.data[1].color)) for a in o.data.color_attributes])

# Values of any kind, read back from the mesh as attributes, and bytes of a color
bm = bmesh.new()
heat, spot, mark = bm.verts.layers.float.new("heat"), bm.verts.layers.float_vector.new("spot"), bm.faces.layers.int.new("mark")
lit, ink = bm.faces.layers.bool.new("lit"), bm.loops.layers.color.new("ink")
bmesh.ops.create_grid(bm, x_segments=2, y_segments=1, size=1)
for v in bm.verts:
    v[heat] = v.co.x
    v[spot] = v.co * 2
    v[spot].z = 5
for f in bm.faces:
    f[mark], f[lit] = f.index + 4, f.index == 1
    for l in f.loops:
        l[ink] = (0.2, 0.5, 2, 1)
bm.faces.ensure_lookup_table()
out.append([r(bm.faces[0].loops[0][ink]), bm.verts.layers.float.keys(), len(bm.faces.layers.int), "mark" in bm.faces.layers.int])
bmesh.ops.subdivide_edges(bm, edges=bm.edges[:], cuts=1)
edge = bm.edges[0] if bm.edges.ensure_lookup_table() is None else None
f = bm.faces.new([*edge.verts, bm.verts.new((0, 0, 1), edge.verts[0])], bm.faces[0])
out.append([f[mark], round(f.verts[2][heat], 4)])
o = add("Values", bm)
o.location.x = 12
for a in ("heat", "mark", "lit"):
    out.append([a, [round(float(x.value), 4) for x in o.data.attributes[a].data]])
out.append([r(x.vector) for x in o.data.attributes["spot"].data])

# A branch with its own thickness at each vertex
bm = bmesh.new()
skin = bm.verts.layers.skin.verify()
last = None
for i in range(5):
    v = bm.verts.new((i % 2 * 0.2, 0, i * 0.8))
    v[skin].radius = (0.4 - i * 0.07, 0.3 - i * 0.05)
    v[skin].use_root = i == 0
    if last:
        bm.edges.new((last, v))
    last = v
o = add("Branch", bm)
o.location.x = 15
o.modifiers.new("Skin", "SKIN")

# A vertex added to a mesh with shape keys is where it is in all of them
bpy.ops.mesh.primitive_plane_add(location=(18, 0, 0))
o = bpy.context.object
o.shape_key_add(name="Basis")
o.shape_key_add(name="Up").data[0].co.z = 1
bm = bmesh.new()
bm.from_mesh(o.data)
v = bm.verts.new((2, 0, 1))
bm.verts.ensure_lookup_table()
bm.faces.new((bm.verts[1], v, bm.verts[3]))
bm.verts.new((3, 0, 1))
bm.to_mesh(o.data)
bm.free()
out.append([[r(p.co) for p in k.data] for k in o.data.shape_keys.key_blocks])

bpy.context.scene["out"] = json.dumps(out)
bpy.ops.export_scene.gltf(filepath=os.environ.get("OUT", "/tmp/") + "107.glb", export_format="GLB", export_extras=True)
