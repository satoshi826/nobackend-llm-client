# bmesh operators that turn edges, flatten and fill, and beams along the edges of some faces
import bpy, bmesh, math

bpy.ops.object.select_all(action='SELECT')
bpy.ops.object.delete()


def add(name, bm, x, y):
    me = bpy.data.meshes.new(name)
    bm.normal_update()
    bm.to_mesh(me)
    ob = bpy.data.objects.new(name, me)
    ob.location = (x, y, 0)
    bpy.context.scene.collection.objects.link(ob)


def waves(n):
    bm = bmesh.new()
    bmesh.ops.create_grid(bm, x_segments=n, y_segments=n, size=1)
    for v in bm.verts:
        v.co.z = 0.2 * math.sin(v.co.x * 3 + v.co.y * 2) + 0.1 * math.cos(v.index * 1.7)
    return bm


bm = waves(4)
bmesh.ops.rotate_edges(bm, edges=[e for e in bm.edges if len(e.link_faces) == 2 and abs(e.verts[0].co.y) < 0.1], use_ccw=True)
add('turned', bm, 0, 0)

bm = waves(4)
bmesh.ops.planar_faces(bm, faces=bm.faces[:], iterations=2, factor=0.5)
add('flat', bm, 3, 0)

bm = waves(4)
bmesh.ops.wireframe(bm, faces=bm.faces[:6], thickness=0.08, offset=0.3, use_relative_offset=True, use_replace=True)
add('beams', bm, 6, 0)

bm = bmesh.new()
bmesh.ops.create_cube(bm, size=1.5)
r = bmesh.ops.wireframe(bm, faces=bm.faces[:], thickness=0.2, use_replace=True)
print(len(r['faces']))
add('cage', bm, 9, 0)

# A net of edges alone, closed and open
bm = bmesh.new()
bmesh.ops.create_cone(bm, cap_ends=True, segments=7, radius1=1, radius2=0.5, depth=1)
for f in bm.faces[:]:
    bm.faces.remove(f)
r = bmesh.ops.edgenet_fill(bm, edges=bm.edges[:], mat_nr=0, use_smooth=True)
print(len(r['faces']))
add('net', bm, 0, 3)

# A plate with holes, filled as one and cut into as few faces as it takes
for i, whole in enumerate((False, True)):
    bm = bmesh.new()
    for r, x, n in ((1, 0, 12), (0.3, -0.45, 5), (0.25, 0.4, 7)):
        vs = [bm.verts.new((x + r * math.cos(k * 2 * math.pi / n + 0.1), r * math.sin(k * 2 * math.pi / n + 0.1), 0)) for k in range(n)]
        for k in range(n):
            bm.edges.new((vs[k], vs[(k + 1) % n]))
    r = bmesh.ops.triangle_fill(bm, edges=bm.edges[:], use_beauty=True, use_dissolve=whole, normal=(0, 0, 1))
    print(sum(f.calc_area() for f in bm.faces) > 2.5)
    add(f'plate{i}', bm, 3 + 3 * i, 3)

# Which side of an outline is up, when nothing says it
for i, (n, start) in enumerate(((3, 0), (4, 1), (5, 0), (6, 3), (7, 5))):
    bm = bmesh.new()
    vs = [bm.verts.new(((1 + 0.3 * (k % 3 == 0)) * math.cos(k * 2 * math.pi / n), math.sin(k * 2 * math.pi / n), 0)) for k in range(n)]
    es = [bm.edges.new((vs[k], vs[(k + 1) % n])) for k in range(n)]
    bmesh.ops.triangle_fill(bm, edges=es[start:] + es[:start], use_beauty=True, use_dissolve=True)
    add(f'side{i}', bm, 3 * i, 6)

# Beams with an open rim, where faces only touch too
for i, (faces, even) in enumerate(((range(5), True), ((0, 2, 4, 6, 8), False), ((1, 3, 5, 7), True))):
    bm = waves(3)
    bm.faces.ensure_lookup_table()
    bmesh.ops.wireframe(bm, faces=[bm.faces[k] for k in faces], thickness=0.1, use_boundary=True, use_even_offset=even)
    add(f'rim{i}', bm, 3 * i, 9)

bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-331.glb")
