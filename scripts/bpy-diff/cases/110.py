# A curve with another curve's shape along it (bevel_object), thickness from a third (taper_object), and only a part beveled
import bpy, os

scene = bpy.context.scene
for o in list(bpy.data.objects):
    bpy.data.objects.remove(o)
out = {}


def curve(name, pts, kind='BEZIER', flat=False, cyclic=False, res=4, radii=(), tilts=()):
    cu = bpy.data.curves.new(name, 'CURVE')
    cu.dimensions = '2D' if flat else '3D'
    s = cu.splines.new(kind)
    points = s.bezier_points if kind == 'BEZIER' else s.points
    points.add(len(pts) - 1)
    for i, (p, c) in enumerate(zip(points, pts)):
        if kind == 'BEZIER':
            p.co = c
            p.handle_left_type = p.handle_right_type = 'AUTO'
        else:
            p.co = (*c, 1)
        if radii:
            p.radius = radii[i]
        if tilts:
            p.tilt = tilts[i]
    s.use_cyclic_u = cyclic
    if kind == 'NURBS':
        s.use_endpoint_u = True
    cu.resolution_u = res
    return bpy.data.objects.new(name, cu)


def placed(o, i):
    scene.collection.objects.link(o)
    o.location = (4 * (i % 5), 4 * (i // 5), 0)
    return o.data


WAY = [(0, 0, 0), (1, 1, 0), (2, 0, 1), (3, .5, 1)]
square = curve('Square', [(.1, -.1, 0), (.1, .1, 0), (-.1, .1, 0), (-.1, -.1, 0)], 'POLY', flat=True, cyclic=True)
gutter = curve('Gutter', [(-.2, .1, 0), (-.1, -.1, 0), (.1, -.1, 0), (.2, .1, 0)], 'POLY')
drop = curve('Drop', [(0, .2, 0), (.1, 0, 0), (0, -.1, 0), (-.1, 0, 0)], cyclic=True)
two = curve('Two', [(-.2, 0, 0), (-.1, .1, 0)], 'POLY')
more = two.data.splines.new('POLY')
more.points.add(2)
for p, c in zip(more.points, [(.1, 0, 0), (.2, 0, 0), (.15, .1, 0)]):
    p.co = (*c, 1)
more.use_cyclic_u = True
square.scale = (3, 3, 3)
n = 0
for profile in (square, gutter, drop, two):
    for cyclic in (False, True):
        cu = placed(curve(f'{profile.name} {cyclic}', WAY, cyclic=cyclic, radii=(1, .5, 1.5, 1), tilts=(0, .3, .6, 0)), n)
        cu.bevel_mode = 'OBJECT'
        cu.bevel_object = profile
        n += 1

leaf = curve('Leaf', [(0, 0, 0), (1, 1, 0), (3, .2, 0)], res=6)
for i, (kind, mode, cyclic) in enumerate([('BEZIER', 'OVERRIDE', False), ('POLY', 'MULTIPLY', False), ('NURBS', 'ADD', False), ('POLY', 'OVERRIDE', True)]):
    cu = placed(curve(f'Leaf {i}', WAY, kind, cyclic=cyclic, radii=(1, .5, 1.5, 1)), n)
    cu.bevel_depth = .1
    cu.bevel_resolution = 1
    cu.taper_object = leaf
    cu.taper_radius_mode = mode
    n += 1

for mapping in ('RESOLUTION', 'SEGMENTS', 'SPLINE'):
    for kind in ('BEZIER', 'NURBS', 'POLY'):
        cu = placed(curve(f'{mapping} {kind}', WAY, kind, radii=(1, .5, 1.5, 1), tilts=(0, .3, .6, 0)), n)
        cu.bevel_depth = .1
        cu.bevel_resolution = 0
        cu.bevel_factor_mapping_start = cu.bevel_factor_mapping_end = mapping
        cu.bevel_factor_start = .1
        cu.bevel_factor_end = .55
        if kind != 'POLY':
            cu.taper_object = leaf
            cu.use_map_taper = kind == 'BEZIER'
        n += 1

cu = placed(curve('Growing', WAY), n)
cu.bevel_depth = .1
out['set'] = [cu.bevel_mode, cu.taper_radius_mode, cu.use_map_taper, cu.bevel_factor_mapping_start]
cu.bevel_factor_end = 0
bpy.context.view_layer.update()
out['none'] = len(bpy.data.objects['Growing'].evaluated_get(bpy.context.evaluated_depsgraph_get()).to_mesh().vertices)
cu.bevel_factor_end = .5
cu.bevel_object = bpy.data.objects.new('Mesh', bpy.data.meshes.new('Mesh'))
out['not a curve'] = cu.bevel_object is None
bpy.data.objects.remove(square)
out['removed'] = bpy.data.objects['Square False'].data.bevel_object is None
bpy.data.objects['Square False'].data.bevel_object = curve('Bar', [(-.1, 0, 0), (.1, 0, 0)], 'POLY')
# Blender's exporter leaves out the mesh of a curve with a bevel object: made a mesh first
for o in bpy.data.objects:
    o.select_set(o.name in scene.objects)
bpy.context.view_layer.objects.active = bpy.data.objects['Growing']
bpy.ops.object.convert(target='MESH')
scene['out'] = repr(out)
bpy.ops.export_scene.gltf(filepath=os.environ.get("OUT", "/tmp/") + "110.glb", export_format="GLB", export_extras=True)
