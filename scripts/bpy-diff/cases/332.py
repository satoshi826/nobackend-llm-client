# bmesh operators that put rings of edges in, take them out again and lay strips beside edges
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


def waves(nx, ny):
    bm = bmesh.new()
    bmesh.ops.create_grid(bm, x_segments=nx, y_segments=ny, size=1, calc_uvs=True)
    for v in bm.verts:
        v.co.z = 0.2 * math.sin(v.co.x * 3 + v.co.y * 2) + 0.1 * math.cos(v.index * 1.7)
    return bm


# A column between two circles, cut four times
bm = bmesh.new()
rings = [bmesh.ops.create_circle(bm, segments=9, radius=r)['verts'] for r in (1, 0.5)]
bmesh.ops.translate(bm, verts=rings[1], vec=(0.3, 0, 2))
sides = bmesh.ops.bridge_loops(bm, edges=bm.edges[:])['edges']
r = bmesh.ops.subdivide_edgering(bm, edges=sides, cuts=4)
print(len(r['faces']), len(bm.verts))
add('column', bm, 0, 0)

for i, steps in enumerate((1, 2)):
    bm = waves(8, 6)
    bmesh.ops.unsubdivide(bm, verts=bm.verts[:], iterations=steps)
    print(len(bm.verts), len(bm.edges), len(bm.faces))
    add('coarser%d' % steps, bm, 3 + 3 * i, 0)

# The same as a modifier
bm = waves(8, 8)
add('decimated', bm, 9, 0)
m = bpy.data.objects['decimated'].modifiers.new('Decimate', 'DECIMATE')
m.decimate_type = 'UNSUBDIV'
m.iterations = 2

bm = bmesh.new()
bmesh.ops.create_icosphere(bm, subdivisions=2, radius=1)
bmesh.ops.unsubdivide(bm, verts=bm.verts[:], iterations=2)
print(len(bm.verts), len(bm.faces))

# Strips beside a line across a net, slid apart into a groove
for i, caps in enumerate((False, True)):
    bm = waves(6, 5)
    line = [e for e in bm.edges if all(abs(v.co.x) < 0.01 and v.co.y < 0.5 for v in e.verts)]
    old = {v for e in line for v in e.verts}
    r = bmesh.ops.offset_edgeloops(bm, edges=line, use_cap_endpoint=caps)
    beside = {v for e in r['edges'] for v in e.verts}
    print(len(line), len(r['edges']), len(beside))
    for v in old:
        v.co.z -= 0.3
    for v in beside:
        away = [w for e in v.link_edges for w in [e.other_vert(v)] if (w.co - v.co).length > 0.31]
        if away:
            v.co += (away[0].co - v.co) * 0.25
    add('groove%d' % caps, bm, 3 * i, 3)

bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-332.glb", export_apply=True)
