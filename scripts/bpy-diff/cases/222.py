# A script's own attributes on vertices, edges, faces and corners, through the edit mode operators and bmesh.ops
import bpy, bmesh

O, M = bpy.ops.object, bpy.ops.mesh
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
out = {}


def base(kind):
    """An uneven mesh with attributes of a script's own on all it has: a cube, a grid with a hole, or two faces and a wire"""
    if kind == 'cube':
        co, wires, faces = [(x, y, z) for x in (-1, 1) for y in (-1, 1) for z in (-1, 1)], [], [(0, 1, 3, 2), (2, 3, 7, 6), (6, 7, 5, 4), (4, 5, 1, 0), (2, 6, 4, 0), (7, 3, 1, 5)]
    elif kind == 'grid':
        co, wires = [(x - 1.5, y - 1, 0) for y in range(4) for x in range(4)], []
        faces = [(y * 4 + x, y * 4 + x + 1, y * 4 + x + 5, y * 4 + x + 4) for y in range(3) for x in range(3) if (x, y) != (1, 1)]
    else:
        co, wires, faces = [(-1, 0, 0), (0, 0, 0), (1, 0, 0), (-1, 1, 0), (0, 1, 0), (1, 1, 0), (3, 0, 0), (3, 1, .5)], [(2, 6), (6, 7)], [(0, 1, 4, 3), (1, 2, 5, 4)]
    co = [(x + i * 7 % 5 / 40, y - i * 3 % 7 / 50, z + i * 11 % 13 / 90) for i, (x, y, z) in enumerate(co)]
    me = bpy.data.meshes.new(kind)
    me.from_pydata(co, wires, faces)
    for domain, items in (('POINT', me.vertices), ('EDGE', me.edges), ('FACE', me.polygons), ('CORNER', me.loops)):
        n = len(items)
        me.attributes.new('f' + domain, 'FLOAT', domain).data.foreach_set('value', [i * 13 % 31 + 1 for i in range(n)])
        me.attributes.new('b' + domain, 'BOOLEAN', domain).data.foreach_set('value', [i % 3 == 0 for i in range(n)])
        me.attributes.new('v' + domain, 'FLOAT_VECTOR', domain).data.foreach_set('vector', [i * 7 % 23 / 3.7 for i in range(n * 3)])
    return me


def thing(kind):
    for o in list(bpy.data.objects):
        bpy.data.objects.remove(o)
    o = bpy.data.objects.new(kind, base(kind))
    scene.collection.objects.link(o)
    bpy.context.view_layer.objects.active = o
    o.select_set(True)
    return o


def told(me):
    """The sum of each attribute's values, and of the values times their places: elements can come in another order"""
    def middle(vs):
        return [sum(me.vertices[v].co[k] for v in vs) / len(vs) for k in range(3)]
    at = {'POINT': [v.co for v in me.vertices], 'EDGE': [middle(e.vertices) for e in me.edges], 'FACE': [middle(p.vertices) for p in me.polygons], 'CORNER': [me.vertices[l.vertex_index].co for l in me.loops]}
    said = {}
    for a in me.attributes:
        if a.name[1:] in at:
            values = [sum(x.vector) if a.data_type == 'FLOAT_VECTOR' else float(x.value) for x in a.data]
            said[a.name] = [round(sum(values)), round(sum(v * (p[0] + 3 * p[1] + 7 * p[2] + 1) for v, p in zip(values, at[a.domain])))]
    return dict(sorted(said.items()))


def edited(kind, name, chosen, mode, **k):
    o = thing(kind)
    items = {'FACE': o.data.polygons, 'EDGE': o.data.edges, 'VERT': o.data.vertices}[mode]
    O.mode_set(mode='EDIT')
    M.select_mode(type=mode)
    M.select_all(action='DESELECT')
    O.mode_set(mode='OBJECT')
    for i, x in enumerate(items):
        x.select = chosen is None or i in chosen
    O.mode_set(mode='EDIT')
    getattr(M, name)(**k)
    O.mode_set(mode='OBJECT')
    out[f'{kind} {name} {chosen} {k}'] = told(o.data)


def changed(kind, name, f):
    o = thing(kind)
    bm = bmesh.new()
    bm.from_mesh(o.data)
    for of in (bm.verts, bm.edges, bm.faces):
        of.ensure_lookup_table()
    f(bm)
    bm.to_mesh(o.data)
    bm.free()
    out[f'{kind} bmesh {name}'] = told(o.data)


move = {'value': (.1, .2, .5)}
for kind in ('cube', 'grid', 'wire'):
    edited(kind, 'subdivide', None, 'FACE')
    edited(kind, 'subdivide', (0, 3, 5), 'EDGE', number_cuts=2)
    edited(kind, 'extrude_region_move', (0, 1), 'FACE', TRANSFORM_OT_translate=move)
    edited(kind, 'extrude_edges_move', (0, 3, 5), 'EDGE', TRANSFORM_OT_translate=move)
    edited(kind, 'extrude_vertices_move', (0, 3, 5), 'VERT', TRANSFORM_OT_translate=move)
    edited(kind, 'inset', (0, 1), 'FACE', thickness=.1)
    edited(kind, 'inset', None, 'FACE', thickness=.1, use_individual=True)
    edited(kind, 'bevel', None, 'FACE', offset=.1, affect='EDGES')
    edited(kind, 'duplicate_move', (0, 1), 'FACE', TRANSFORM_OT_translate=move)
    edited(kind, 'split', (0,), 'FACE')
    edited(kind, 'merge', (0, 1), 'FACE', type='CENTER')
    edited(kind, 'merge', (0, 3, 5), 'EDGE', type='COLLAPSE')
    edited(kind, 'delete', (0,), 'FACE', type='FACE')
    edited(kind, 'delete', (0,), 'FACE', type='ONLY_FACE')
    edited(kind, 'dissolve_limited', None, 'FACE', angle_limit=.6)
    edited(kind, 'dissolve_edges', (3,), 'EDGE')
    edited(kind, 'quads_convert_to_tris', None, 'FACE')
    edited(kind, 'poke', None, 'FACE')
    edited(kind, 'spin', (0, 1), 'FACE', steps=3, angle=1, center=(5, 0, 0), axis=(0, 1, 0))
    edited(kind, 'bisect', None, 'FACE', plane_co=(.1, .05, 0), plane_no=(1, .3, .1))
    edited(kind, 'symmetrize', None, 'FACE', direction='NEGATIVE_X')
    edited(kind, 'solidify', None, 'FACE', thickness=.1)
    edited(kind, 'vertices_smooth', None, 'FACE')
    changed(kind, 'subdivide_edges', lambda bm: bmesh.ops.subdivide_edges(bm, edges=bm.edges[:4], cuts=2, use_grid_fill=True))
    changed(kind, 'inset_region', lambda bm: bmesh.ops.inset_region(bm, faces=bm.faces[:2], thickness=.1))
    changed(kind, 'triangulate', lambda bm: bmesh.ops.triangulate(bm, faces=bm.faces[:]))
    changed(kind, 'remove_doubles', lambda bm: bmesh.ops.remove_doubles(bm, verts=bm.verts[:], dist=1.05))
    changed(kind, 'dissolve_faces', lambda bm: bmesh.ops.dissolve_faces(bm, faces=[bm.faces[1], bm.faces[0]]))
    changed(kind, 'mirror', lambda bm: bmesh.ops.mirror(bm, geom=bm.verts[:] + bm.edges[:] + bm.faces[:], merge_dist=.2, axis='X'))
    changed(kind, 'extrude_face_region', lambda bm: bmesh.ops.extrude_face_region(bm, geom=bm.faces[:2]))
    changed(kind, 'face_split', lambda bm: bmesh.utils.face_split(bm.faces[0], bm.faces[0].verts[0], bm.faces[0].verts[2]))
    o = thing(kind)
    p = bpy.data.objects.new('P', base('cube'))
    scene.collection.objects.link(p)
    p.select_set(True)
    O.join()
    out[f'{kind} join'] = told(o.data)
scene['out'] = repr(out)
bpy.ops.export_scene.gltf(filepath='/tmp/bpy-diff-222.glb', export_extras=True)
