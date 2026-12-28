# Edges on no face through Subdivision Surface, Decimate on few faces, sharp and seam edges extruded, faces dissolved in
# the order given, which UV map is the one to render, and id_data of what a script reaches from an object
import bpy, bmesh

O, M = bpy.ops.object, bpy.ops.mesh
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
out = {}
QUAD = [(-1, -1, 0), (1, -1, 0), (1, 1, 0), (-1, 1, 0)]


def mesh(name, co, edges, faces):
    for o in scene.objects:
        o.select_set(False)
    me = bpy.data.meshes.new(name)
    me.from_pydata(co, edges, faces)
    o = bpy.data.objects.new(name, me)
    scene.collection.objects.link(o)
    bpy.context.view_layer.objects.active = o
    o.select_set(True)
    return o


def shown(o):
    return o.evaluated_get(bpy.context.evaluated_depsgraph_get()).data


for name, co, edges, faces in (
    ('Chain', [(0, 0, 0), (1, 0, 0), (1, 1, 0), (2, 1, 1)], [(0, 1), (1, 2), (2, 3)], []),
    ('Loop', [(0, 0, 0), (1, 0, 0), (1, 1, 0), (0, 1, 1)], [(0, 1), (1, 2), (2, 3), (3, 0)], []),
    ('Branch', [(0, 0, 0), (1, 0, 0), (1, 1, 0), (2, 1, 1), (1, 0, 2)], [(0, 1), (1, 2), (2, 3), (1, 4)], []),
    ('Leaf', QUAD + [(2, 2, 0), (3, 2, 1)], [(2, 4), (4, 5)], [(0, 1, 2, 3)]),
):
    for settings in ({}, {'levels': 2}, {'subdivision_type': 'SIMPLE'}):
        o = mesh(name, co, edges, faces)
        o.data.attributes.new('point', 'FLOAT', 'POINT').data.foreach_set('value', [i * i + 1. for i in range(len(co))])
        o.data.attributes.new('edge', 'FLOAT', 'EDGE').data.foreach_set('value', [i * i + 1. for i in range(len(o.data.edges))])
        m = o.modifiers.new('M', 'SUBSURF')
        for k, v in settings.items():
            setattr(m, k, v)
        me = shown(o)
        own = [x.value for x in me.attributes['point'].data]
        out[f'{name} {settings}'] = [sorted((*(round(c, 3) + 0. for c in v.co), round(x, 3)) for v, x in zip(me.vertices, own)), sorted((round(x.value, 3), *sorted(own[v] for v in e.vertices)) for x, e in zip(me.attributes['edge'].data, me.edges))]

for n in (3, 4):
    for kind in ('COLLAPSE', 'DISSOLVE'):
        o = mesh('Strip', [(x, y, 0) for y in (0, 1) for x in range(n + 1)], [], [(x, x + 1, x + n + 2, x + n + 1) for x in range(n)])
        m = o.modifiers.new('M', 'DECIMATE')
        m.decimate_type, m.ratio = kind, .3
        out[f'{n} {kind}'] = [len(shown(o).vertices), len(shown(o).polygons)]

o = mesh('Marked', [(x, y, 0) for y in (0, 1) for x in range(3)], [], [(0, 1, 4, 3), (1, 2, 5, 4)])
for e in o.data.edges:
    e.use_edge_sharp = e.use_seam = sorted(e.vertices) == [1, 4]
bm = bmesh.new()
bm.from_mesh(o.data)
bm.faces.ensure_lookup_table()
bmesh.ops.extrude_face_region(bm, geom=[bm.faces[0]])
bm.to_mesh(o.data)
bm.free()
out['extruded'] = sorted((e.use_edge_sharp, e.use_seam, *(round(sum(o.data.vertices[v].co[k] for v in e.vertices), 3) for k in range(3))) for e in o.data.edges)

for order in ((0, 1, 2), (2, 1, 0)):
    o = mesh('Row', [(x, y, 0) for y in (0, 1) for x in range(4)], [], [(x, x + 1, x + 5, x + 4) for x in range(3)])
    for i in range(3):
        o.data.materials.append(bpy.data.materials.new('M'))
        o.data.polygons[i].material_index = i
    bm = bmesh.new()
    bm.from_mesh(o.data)
    bm.faces.ensure_lookup_table()
    bmesh.ops.dissolve_faces(bm, faces=[bm.faces[i] for i in order])
    out[f'dissolved {order}'] = [f.material_index for f in bm.faces]
    bm.free()


def rendered(me):
    return [(u.name, u.active, u.active_render) for u in me.uv_layers]


# Added by the operator in object mode, the first UV map is not the one to render
o = mesh('Mapped', QUAD, [], [(0, 1, 2, 3)])
M.uv_texture_add()
told = [rendered(o.data)]
M.uv_texture_add()
told.append(rendered(o.data))
for kind in ('ARRAY', 'TRIANGULATE', 'SUBSURF'):
    m = o.modifiers.new('M', kind)
    told.append((kind, rendered(shown(o))))
    o.modifiers.remove(m)
O.mode_set(mode='EDIT')
O.mode_set(mode='OBJECT')
told.append(rendered(o.data))
M.uv_texture_remove()
told.append(rendered(o.data))
o = mesh('Made', QUAD, [], [(0, 1, 2, 3)])
o.data.uv_layers.new(name='A')
o.data.uv_layers.new(name='B')
told.append(rendered(o.data))
o.data.uv_layers.remove(o.data.uv_layers['A'])
told.append(rendered(o.data))
out['maps'] = told

O.armature_add()
rig = bpy.context.object
bone = rig.pose.bones[0]
bone.constraints.new('COPY_LOCATION').target = o
o.modifiers.new('M', 'ARRAY')
out['id_data'] = [x.id_data.name for x in (bone, rig.pose, rig.data.bones[0], bone.constraints[0], o.modifiers[0])]
scene['out'] = repr(out)
bpy.ops.export_scene.gltf(filepath='/tmp/bpy-diff-224.glb', export_extras=True)
