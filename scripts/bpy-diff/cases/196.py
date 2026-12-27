# Bevels of vertices and by other widths, the active face, box projection, and what objects share or stop sharing
import bpy, bmesh

bpy.ops.wm.read_factory_settings(use_empty=True)
M, O, D = bpy.ops.mesh, bpy.ops.object, bpy.data
out = []


def rounded(co):
    return [round(c, 4) + 0.0 for c in co]


def path(name, y):
    me = D.meshes.new(name)
    me.from_pydata([(0, y, 0), (2, y, 0), (2, y + 2, 0), (2, y + 2, 3)], [(0, 1), (1, 2), (2, 3)], [])
    ob = D.objects.new(name, me)
    bpy.context.scene.collection.objects.link(ob)
    bpy.context.view_layer.objects.active = ob
    return ob


# The corners of a path made round, in edit mode and by bmesh
for i, kw in enumerate((dict(offset=0.5, segments=4), dict(offset=0.3), dict(offset_type="PERCENT", offset_pct=25, segments=3), dict(offset=1.5, segments=2, clamp_overlap=True))):
    ob = path(f"path_{i}", i * 4)
    O.mode_set(mode="EDIT")
    M.select_all(action="SELECT")
    M.bevel(affect="VERTICES", **kw)
    O.mode_set(mode="OBJECT")
    out.append(repr([[rounded(v.co) for v in ob.data.vertices], [tuple(e.vertices) for e in ob.data.edges]]))
ob = path("path_bm", 20)
bm = bmesh.new()
bm.from_mesh(ob.data)
bm.verts.ensure_lookup_table()
bmesh.ops.bevel(bm, geom=bm.verts[1:3], offset=0.4, segments=3, profile=0.5, affect="VERTICES")
out.append(repr([rounded(v.co) for v in bm.verts]))
bm.free()

# Edges by the width, depth and share of what they cut
for i, (kind, kw) in enumerate((("OFFSET", dict(offset=0.2)), ("WIDTH", dict(offset=0.2)), ("DEPTH", dict(offset=0.2)), ("PERCENT", dict(offset_pct=20)))):
    M.primitive_cube_add(location=(4, i * 3, 0))
    bpy.context.object.name = kind
    O.mode_set(mode="EDIT")
    M.bevel(offset_type=kind, segments=2, mark_sharp=i == 1, **kw)
    O.mode_set(mode="OBJECT")

# The active face
M.primitive_cube_add(location=(8, 0, 0))
ob = bpy.context.object
ob.data.polygons.active = 3
O.mode_set(mode="EDIT")
bm = bmesh.from_edit_mesh(ob.data)
was = bm.faces.active.index
bm.faces.ensure_lookup_table()
bm.faces.active = bm.faces[1]
O.mode_set(mode="OBJECT")
out.append(repr([was, ob.data.polygons.active]))

# Box projection
wide = D.materials.new("Wide")
wide.use_nodes = True
node = wide.node_tree.nodes.new("ShaderNodeTexImage")
node.image = D.images.new("Wide", 32, 16)
wide.node_tree.nodes.active = node
for i, kw in enumerate((dict(), dict(cube_size=1.5), dict(clip_to_bounds=True, cube_size=1), dict(scale_to_bounds=True), dict(correct_aspect=False))):
    M.primitive_cylinder_add(vertices=8, radius=0.7, depth=3, location=(12, i * 4, 0), rotation=(0.3, 0, 0))
    ob = bpy.context.object
    ob.name = f"box_{i}"
    O.transform_apply(location=False, rotation=True)
    if i > 2:
        ob.data.materials.append(wide)
    O.mode_set(mode="EDIT")
    bpy.ops.uv.cube_project(**kw)
    O.mode_set(mode="OBJECT")
    out.append(repr([rounded(x.uv) for x in ob.data.uv_layers.active.data]))

# Copies that share a mesh and a material, then each with its own
red, blue = D.materials.new("Red"), D.materials.new("Blue")
M.primitive_cube_add(location=(16, 0, 0))
first = bpy.context.object
first.data.materials.append(red)
others = []
for i in range(3):
    ob = first.copy()
    ob.location.y = 3 * i + 3
    bpy.context.scene.collection.objects.link(ob)
    others.append(ob)
O.select_all(action="DESELECT")
for ob in others[:2]:
    ob.select_set(True)
O.make_single_user(object=True, obdata=True, material=True)
others[0].data.vertices[0].co.x -= 0.5
others[0].active_material.diffuse_color = (0, 1, 0, 1)
out.append(repr([(ob.data.name, ob.data.users, ob.active_material.name) for ob in (first, *others)]))

# The active object's mesh, materials and modifiers given to others
M.primitive_uv_sphere_add(segments=8, ring_count=5, location=(20, 0, 0))
ball = bpy.context.object
ball.modifiers.new("Array", "ARRAY").count = 2
ball.data.materials.append(blue)
for i, kind in enumerate(("OBDATA", "MATERIAL", "MODIFIERS")):
    M.primitive_cube_add(location=(20, 4 * i + 4, 0))
    ob = bpy.context.object
    ob.name = kind
    ob.data.materials.append(red)
    ob.data.materials.append(red)
    ball.select_set(True)
    bpy.context.view_layer.objects.active = ball
    O.make_links_data(type=kind)
    out.append(repr([ob.data.name, [s.material.name for s in ob.material_slots], [m.name for m in ob.modifiers]]))
red.user_remap(blue)
out.append(repr([red.users, blue.users, bpy.context.window_manager.name]))

bpy.context.scene["out"] = out
bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-196.glb", export_extras=True, export_apply=True)
