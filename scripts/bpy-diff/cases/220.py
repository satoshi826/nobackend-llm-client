# What convert makes of curves: the name of the mesh, and that every object with the curve has it
import bpy
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
out = []


def curve(name, bevel=0, users=1, text=False):
    if text:
        data = bpy.data.curves.new(name, 'FONT')
        data.body = ''
    else:
        data = bpy.data.curves.new(name, 'CURVE')
        data.dimensions = '3D'
        s = data.splines.new('POLY')
        s.points.add(3)
        for p, c in zip(s.points, [(0, 0, 0), (1, 0, 0), (1, 1, 0), (0, 1, 0)]):
            p.co = (*c, 1)
    data.bevel_depth = bevel
    objects = [bpy.data.objects.new(name, data) for _ in range(users)]
    for o in objects:
        scene.collection.objects.link(o)
    return objects


def convert(*chosen, shown=()):
    bpy.ops.object.select_all(action='DESELECT')
    for o in chosen:
        o.select_set(True)
    bpy.context.view_layer.objects.active = chosen[0]
    bpy.ops.object.convert(target='MESH')
    out.append([(o.name, o.data.name, len(o.data.vertices), len(o.data.polygons), [m.type for m in o.modifiers]) for o in shown or chosen])


convert(*curve('Line'))
convert(*curve('One'), *curve('Two'))
convert(*curve('Tube', bevel=.1))
convert(*curve('Nothing', text=True))
# The text is left a curve of its outlines, without a font
out.append([(type(c).__name__, c.users) for c in [bpy.data.curves['Nothing']]] + [f.users for f in bpy.data.fonts])
o, = curve('Repeated')
o.modifiers.new('Array', 'ARRAY')
convert(o)
o, = curve('Hidden')
o.modifiers.new('Array', 'ARRAY').show_viewport = False
convert(o)
convert(*curve('Shared', users=2))
# The first chosen of a curve's objects says what the mesh is; one that is not chosen keeps its modifiers
a, b = curve('First', users=2)
b.modifiers.new('Array', 'ARRAY')
convert(a, b)
a, b = curve('Order', users=2)
a.modifiers.new('Array', 'ARRAY')
b.modifiers.new('Screw', 'SCREW')
convert(b, a)
a, b = curve('Left', users=2)
a.modifiers.new('Array', 'ARRAY')
convert(b, shown=(a, b))
bpy.data.meshes.new('Taken')
convert(*curve('Taken', bevel=.1))
out.append(sorted(m.name for m in bpy.data.meshes))
scene['out'] = repr(out)
bpy.ops.export_scene.gltf(filepath='/tmp/bpy-diff-220.glb', export_extras=True)
