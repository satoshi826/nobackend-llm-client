# The order of the primitives' vertices, edges and faces, by which scripts pick them. Blender's UV sphere has a fixed
# order of its vertices only: that of its edges and faces changes from run to run
import bpy, bmesh, json

out = []


def note(name, me, every=True):
    out.append([name + " verts", [[round(x, 4) + 0.0 for x in v.co] for v in me.vertices]])
    if every:
        out.append([name + " faces", [list(p.vertices) for p in me.polygons]])
        out.append([name + " edges", [list(e.vertices) for e in me.edges]])


O = bpy.ops.mesh
for i, (name, op, kw) in enumerate([
    ("plane", O.primitive_plane_add, {}),
    ("cube", O.primitive_cube_add, {}),
    ("grid", O.primitive_grid_add, dict(x_subdivisions=4, y_subdivisions=3)),
    ("torus", O.primitive_torus_add, dict(major_segments=7, minor_segments=5)),
    ("uv sphere", O.primitive_uv_sphere_add, dict(segments=12, ring_count=6)),
    *((f"ico sphere {n}", O.primitive_ico_sphere_add, dict(subdivisions=n)) for n in (1, 2, 3, 4)),
    *((f"circle {f}", O.primitive_circle_add, dict(vertices=7, fill_type=f)) for f in ("NOTHING", "NGON", "TRIFAN")),
    *((f"{name} {n} {f}", op, dict(kw, vertices=n, end_fill_type=f)) for f in ("NOTHING", "NGON", "TRIFAN") for n in (3, 4, 7) for name, op, kw in [
        ("cylinder", O.primitive_cylinder_add, {}),
        ("cone", O.primitive_cone_add, {}),
        ("cone cut", O.primitive_cone_add, dict(radius2=0.5)),
        ("cone on its tip", O.primitive_cone_add, dict(radius1=0, radius2=1)),
    ]),
]):
    op(location=(i % 8 * 3, i // 8 * 3, 0), **kw)
    note(name, bpy.context.object.data, name != "uv sphere")

for name, op, kw in [
    ("create_cube", bmesh.ops.create_cube, dict(size=1)),
    ("create_grid", bmesh.ops.create_grid, dict(x_segments=3, y_segments=2, size=1)),
    ("create_uvsphere", bmesh.ops.create_uvsphere, dict(u_segments=6, v_segments=4, radius=1)),
    ("create_icosphere", bmesh.ops.create_icosphere, dict(subdivisions=2, radius=1)),
    ("create_circle", bmesh.ops.create_circle, dict(cap_ends=True, segments=6, radius=1)),
    *((f"create_cone {a} {b} {ends} {tris}", bmesh.ops.create_cone, dict(cap_ends=ends, cap_tris=tris, segments=6, radius1=a, radius2=b, depth=2)) for a, b in ((1, 0.5), (1, 0), (0, 1)) for ends, tris in ((True, False), (True, True), (False, False))),
]:
    bm = bmesh.new()
    made = op(bm, **kw)["verts"]
    bm.verts.index_update()
    out.append([name + " gives", [v.index for v in made]])
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    note(name, me, name != "create_uvsphere")

bpy.context.scene["out"] = json.dumps(out)
bpy.ops.export_scene.gltf(filepath="/tmp/primitives_116.glb", export_extras=True)
