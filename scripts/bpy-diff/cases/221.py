# A script's own attributes on vertices, edges, faces and corners, through every modifier that makes another mesh
import bpy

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


def shown(o):
    return o.evaluated_get(bpy.context.evaluated_depsgraph_get()).data


def through(kind, type, **settings):
    o = thing(kind)
    m = o.modifiers.new('M', type)
    for k, v in settings.items():
        setattr(m, k, v)
    out[f'{kind} {type} {settings}'] = told(shown(o))


for kind in ('cube', 'grid', 'wire'):
    through(kind, 'MIRROR')
    through(kind, 'MIRROR', use_axis=(True, True, False))
    through(kind, 'MIRROR', use_bisect_axis=(True, False, False))
    through(kind, 'ARRAY', count=3)
    through(kind, 'ARRAY', use_merge_vertices=True, merge_threshold=.3)
    through(kind, 'SOLIDIFY')
    through(kind, 'SOLIDIFY', thickness=.2, use_even_offset=True)
    through(kind, 'SOLIDIFY', use_rim_only=True)
    through(kind, 'BEVEL', width=.1)
    through(kind, 'BEVEL', width=.1, limit_method='NONE')
    if kind != 'wire':
        through(kind, 'BEVEL', width=.1, affect='VERTICES')
    through(kind, 'TRIANGULATE')
    through(kind, 'WELD', merge_threshold=1.05)
    through(kind, 'SUBSURF')
    through(kind, 'SUBSURF', levels=2)
    through(kind, 'SUBSURF', subdivision_type='SIMPLE')
    through(kind, 'DECIMATE', decimate_type='DISSOLVE', angle_limit=.6)
    through(kind, 'EDGE_SPLIT', split_angle=.2)
    through(kind, 'WIREFRAME', thickness=.1)
    through(kind, 'SCREW', steps=4, render_steps=4)
    through(kind, 'BUILD', frame_start=-10, frame_duration=20)
    through(kind, 'DISPLACE', strength=.2)
    o = thing(kind)
    o.vertex_groups.new(name='G').add([v.index for v in o.data.vertices if v.index % 4], 1, 'REPLACE')
    o.modifiers.new('M', 'MASK').vertex_group = 'G'
    out[f'{kind} MASK'] = told(shown(o))
scene['out'] = repr(out)
bpy.ops.export_scene.gltf(filepath='/tmp/bpy-diff-221.glb', export_extras=True)
