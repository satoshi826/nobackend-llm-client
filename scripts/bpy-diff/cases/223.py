# Several vertex colors, vertex groups, materials and UV maps through the Bevel, Boolean and Screw modifiers
import bpy

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
materials = [bpy.data.materials.new(f'M{i}') for i in range(3)]
out = {}


def solid(name, at=(0, 0, 0), uv=True, other=False):
    """A block narrower at its top, so its sides are trapezoids"""
    co = [(x * (1 - .3 * (z > 0)), y * (1 - .2 * (z > 0)), z) for x in (-1, 1) for y in (-1, 1) for z in (-1, 1)]
    me = bpy.data.meshes.new(name)
    me.from_pydata(co, [], [(0, 1, 3, 2), (2, 3, 7, 6), (6, 7, 5, 4), (4, 5, 1, 0), (2, 6, 4, 0), (7, 3, 1, 5)])
    if uv:
        for i, n in enumerate(('U', 'V')):
            me.uv_layers.new(name=n).data.foreach_set('uv', [c * (1 + i / 3) for p in me.polygons for k in range(4) for c in ((k in (1, 2)) * 1., (k > 1) * 1.)])
    for m in materials:
        me.materials.append(m)
    me.polygons.foreach_set('material_index', [i % 3 for i in range(6)])
    colors = [('Point', 'FLOAT_COLOR', 'POINT'), ('Corner', 'FLOAT_COLOR', 'CORNER'), ('Byte', 'BYTE_COLOR', 'CORNER')] if not other else [('Point', 'FLOAT_COLOR', 'POINT'), ('Other', 'FLOAT_COLOR', 'CORNER')]
    for n, type, domain in colors:
        a = me.color_attributes.new(n, type, domain)
        a.data.foreach_set('color', [i * 7 % 19 / 20.7 for i in range(len(a.data) * 4)])
    me.attributes.new('own' if not other else 'its', 'FLOAT', 'FACE').data.foreach_set('value', [i * 13 % 31 + 1 for i in range(6)])
    me.attributes.new('corners', 'FLOAT', 'CORNER').data.foreach_set('value', [i * 11 % 29 / 3.7 for i in range(24)])
    o = bpy.data.objects.new(name, me)
    o.location = at
    scene.collection.objects.link(o)
    for i, n in enumerate('GH'):
        g = o.vertex_groups.new(name=n)
        for v in range(i, 8, 2):
            g.add([v], .1 + (v % 5) / 6, 'REPLACE')
    return o


def told(o):
    """What is on the mesh by place: elements can come in another order"""
    me = o.evaluated_get(bpy.context.evaluated_depsgraph_get()).data
    def sums(values, places):
        return [round(sum(values)), round(sum(v * (p[0] + 3 * p[1] + 7 * p[2] + 1) for v, p in zip(values, places)))]
    points = [v.co for v in me.vertices]
    corners = [points[l.vertex_index] for l in me.loops]
    faces = [p.center for p in me.polygons]
    said = {'faces': len(faces), 'materials': sums([p.material_index for p in me.polygons], faces)}
    for a in me.color_attributes:
        # Bytes are rounded, so their sums are off a little
        said[a.name] = sums([sum(x.color) / (10 if a.data_type == 'BYTE_COLOR' else 1) for x in a.data], points if a.domain == 'POINT' else corners)
    for u in me.uv_layers:
        said[u.name] = sums([x.uv[0] + 2 * x.uv[1] for x in u.data], corners)
    for n, places in (('own', faces), ('its', faces), ('corners', corners)):
        if n in me.attributes:
            said[n] = sums([x.value for x in me.attributes[n].data], places)
    for g in o.vertex_groups:
        said[g.name] = sums([next((x.weight for x in v.groups if x.group == g.index), 0) for v in me.vertices], points)
    return dict(sorted(said.items()))


for uv in (True, False):
    for k in ({}, {'segments': 2}, {'segments': 3}, {'affect': 'VERTICES'}, {'affect': 'VERTICES', 'segments': 2}):
        o = solid('Bevel', uv=uv)
        m = o.modifiers.new('M', 'BEVEL')
        m.width = .1
        for a, v in k.items():
            setattr(m, a, v)
        out[f'bevel {uv} {k}'] = told(o)
    for solver in ('EXACT', 'FLOAT', 'MANIFOLD'):
        for operation in ('DIFFERENCE', 'UNION', 'INTERSECT'):
            o, cutter = solid('Cut', uv=uv), solid('Cutter', (.83, .71, .62), uv=uv, other=True)
            m = o.modifiers.new('M', 'BOOLEAN')
            m.object, m.operation, m.solver = cutter, operation, solver
            out[f'boolean {uv} {solver} {operation}'] = told(o)
            if not uv:
                # What only corners have goes another way where no mesh has colors of corners
                for c in (o, cutter):
                    for n in [a.name for a in c.data.color_attributes if a.domain == 'CORNER']:
                        c.data.color_attributes.remove(c.data.color_attributes[n])
                out[f'boolean plain {solver} {operation}'] = told(o)
    o = solid('Screw', uv=uv)
    m = o.modifiers.new('M', 'SCREW')
    m.steps = m.render_steps = 4
    m.screw_offset = 1
    out[f'screw {uv}'] = told(o)
# Blender gives the colors only the cutter has a place of its own among the others
for o in list(bpy.data.objects):
    if o.name.startswith('Cut'):
        bpy.data.objects.remove(o)
scene['out'] = repr(out)
bpy.ops.export_scene.gltf(filepath='/tmp/bpy-diff-223.glb', export_extras=True)
