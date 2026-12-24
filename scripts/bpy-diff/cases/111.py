# bmesh.ops that make faces within faces and join them: inset_individual, inset_region, poke, extrude_discrete_faces,
# dissolve_verts, dissolve_edges, dissolve_faces, split_edges, mirror
import bpy, bmesh, math, os
from mathutils import Matrix

scene = bpy.context.scene
for o in list(bpy.data.objects):
    bpy.data.objects.remove(o)
out = {}


def shape(kind):
    bm = bmesh.new()
    bm.loops.layers.uv.new('UVMap')
    if kind == 'ball':
        # Made here: create_uvsphere gives its elements in another order each time Blender runs
        rings = [[bm.verts.new((math.sin(t) * math.cos(a), math.sin(t) * math.sin(a), -math.cos(t))) for a in (math.tau * i / 10 for i in range(10))] for t in (math.pi * j / 6 for j in range(1, 6))]
        ends = [bm.verts.new((0, 0, z)) for z in (-1, 1)]
        for a, b in zip(rings, rings[1:]):
            for i in range(10):
                bm.faces.new((a[i - 1], a[i], b[i], b[i - 1]))
        for i in range(10):
            bm.faces.new((ends[0], rings[0][i], rings[0][i - 1]))
            bm.faces.new((ends[1], rings[-1][i - 1], rings[-1][i]))
        uv = bm.loops.layers.uv.active
        for f in bm.faces:
            for l in f.loops:
                l[uv].uv = (l.vert.co.x / 2 + .5, l.vert.co.y / 2 + .5)
    elif kind == 'box':
        bmesh.ops.create_cube(bm, size=1.6, calc_uvs=True)
        bmesh.ops.scale(bm, vec=(1.4, 1, .7), verts=bm.verts)
    else:
        bmesh.ops.create_grid(bm, x_segments=5, y_segments=4, size=1.2, calc_uvs=True)
        for v in bm.verts:
            v.co.z = .3 * math.sin(2.1 * v.co.x) * math.cos(1.7 * v.co.y)
    bm.normal_update()
    bm.faces.ensure_lookup_table()
    bm.verts.ensure_lookup_table()
    bm.edges.ensure_lookup_table()
    return bm


def made(name, bm, i):
    me = bpy.data.meshes.new(name)
    bm.normal_update()
    out[name] = [len(bm.verts), len(bm.edges), len(bm.faces), round(sum(f.calc_area() for f in bm.faces), 3)]
    bm.to_mesh(me)
    bm.free()
    for k in range(2):
        me.materials.append(bpy.data.materials.get(f'M{k}') or bpy.data.materials.new(f'M{k}'))
    o = bpy.data.objects.new(name, me)
    o.location = (3.5 * (i % 6), 3.5 * (i // 6), 0)
    scene.collection.objects.link(o)


n = 0
for kind in ('ball', 'box', 'sheet'):
    for k, o in enumerate([dict(thickness=.1), dict(thickness=.08, depth=.1, use_even_offset=True, use_interpolate=True), dict(thickness=.2, depth=-.1, use_relative_offset=True)]):
        bm = shape(kind)
        faces = bm.faces[:][1::2]
        for f in faces:
            f.material_index = 1
            f.smooth = True
        out[f'{kind} {k} individual'] = len(bmesh.ops.inset_individual(bm, faces=faces, **o)['faces'])
        made(f'Each {kind} {k}', bm, n)
        n += 1
        bm = shape(kind)
        faces = bm.faces[2:9] if kind != 'box' else bm.faces[3:6]
        for f in faces:
            f.material_index = 1
        out[f'{kind} {k} region'] = len(bmesh.ops.inset_region(bm, faces=faces, use_boundary=k > 0, use_edge_rail=k == 2, **(o | dict(depth=0 if k == 2 else .1, use_interpolate=False) if kind == 'sheet' else o))['faces'])
        made(f'Region {kind} {k}', bm, n)
        n += 1

bm = shape('box')
bmesh.ops.inset_region(bm, faces=[bm.faces[5]], thickness=.15, use_even_offset=True, use_outset=True)
made('Outset', bm, n)

# A window: the frame goes out, the pane in
bm = shape('box')
pane = bm.faces[3]
frame = bmesh.ops.inset_individual(bm, faces=[pane], thickness=.12, use_even_offset=True)['faces']
bmesh.ops.inset_region(bm, faces=frame, thickness=.02, depth=.06, use_even_offset=True)
bmesh.ops.translate(bm, vec=pane.normal * -.05, verts=pane.verts)
made('Window', bm, n + 1)

for k, mode in enumerate(('MEAN_WEIGHTED', 'MEAN', 'BOUNDS')):
    bm = shape('sheet')
    r = bmesh.ops.poke(bm, faces=bm.faces[3:12], offset=.2, center_mode=mode, use_relative_offset=k == 1)
    out[f'poke {mode}'] = [len(r['verts']), len(r['faces'])]
    made(f'Poke {mode}', bm, n + 2 + k)

bm = shape('ball')
tops = bmesh.ops.extrude_discrete_faces(bm, faces=bm.faces[10:30])['faces']
for f in tops:
    bmesh.ops.translate(bm, vec=f.normal * .2, verts=f.verts)
made('Discrete', bm, n + 5)

bm = shape('sheet')
bmesh.ops.dissolve_verts(bm, verts=[bm.verts[k] for k in (6, 15, 20, 3)])
made('Verts', bm, n + 6)
bm = shape('sheet')
inside = [e for e in bm.edges if len(e.link_faces) == 2 and abs(e.verts[0].co.x - e.verts[1].co.x) < .01]
bmesh.ops.dissolve_edges(bm, edges=inside[:9], use_verts=True)
made('Edges', bm, n + 7)
bm = shape('ball')
out['joined'] = [len(f.verts) for f in bmesh.ops.dissolve_faces(bm, faces=[f for f in bm.faces if f.normal.z > .5 or f.index in (20, 21)], use_verts=False)['region']]
made('Faces', bm, n + 8)
bm = shape('sheet')
rows = sorted({round(v.co.y, 3) for v in bm.verts})
cut = [e for e in bm.edges if all(abs(v.co.y - rows[2]) < .01 for v in e.verts)]
bmesh.ops.split_edges(bm, edges=cut)
for v in bm.verts:
    if v.co.y > rows[2] or (abs(v.co.y - rows[2]) < .01 and all(f.calc_center_median().y > rows[2] for f in v.link_faces)):
        v.co.y += .2
made('Split', bm, n + 9)

bm = shape('sheet')
bmesh.ops.translate(bm, vec=(1.2, 0, 0), verts=bm.verts)
r = bmesh.ops.mirror(bm, geom=bm.verts[:] + bm.edges[:] + bm.faces[:], axis='X', merge_dist=.001, mirror_u=True)
out['mirror'] = [len(r['geom'])]
bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
made('Mirror', bm, n + 10)
bm = shape('box')
bmesh.ops.translate(bm, vec=(0, 0, 2), verts=bm.verts)
bmesh.ops.mirror(bm, geom=bm.verts[:] + bm.edges[:] + bm.faces[:], axis='Z', matrix=Matrix.Translation((0, 0, -1)))
made('Two', bm, n + 11)

scene['out'] = repr(out)
bpy.ops.export_scene.gltf(filepath=os.environ.get("OUT", "/tmp/") + "111.glb", export_format="GLB", export_extras=True)
