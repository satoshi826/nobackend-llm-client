# Curves with a round bevel: Bezier with auto handles (with and without caps), a poly spline, radius and tilt,
# one exported as a curve object and one converted to a mesh
import bpy
bpy.ops.wm.read_factory_settings(use_empty=True)

def curve(name, kind, pts, depth, res, caps, location, radius=None, tilt=None):
    c = bpy.data.curves.new(name, 'CURVE')
    c.dimensions = '3D'
    c.bevel_depth = depth
    c.bevel_resolution = res
    c.use_fill_caps = caps
    sp = c.splines.new(kind)
    if kind == 'BEZIER':
        sp.bezier_points.add(len(pts) - 1)
        for i, (bp, p) in enumerate(zip(sp.bezier_points, pts)):
            bp.co = p
            bp.handle_left_type = 'AUTO'
            bp.handle_right_type = 'AUTO'
            if radius: bp.radius = radius[i]
            if tilt: bp.tilt = tilt[i]
        sp.resolution_u = 6
    else:
        sp.points.add(len(pts) - 1)
        for i, (p, co) in enumerate(zip(sp.points, pts)):
            p.co = (*co, 1)
            if radius: p.radius = radius[i]
    o = bpy.data.objects.new(name, c)
    o.location = location
    bpy.context.collection.objects.link(o)
    return o

curve("Handle", 'BEZIER', [(0.04, 0, 0.08), (0.066, 0, 0.084), (0.074, 0, 0.05), (0.062, 0, 0.022), (0.04, 0, 0.025)], 0.0055, 8, True, (0, 0, 0))
curve("Wire", 'BEZIER', [(0, 0, 0), (1, 0.5, 0.2), (2, -0.3, 1), (2.5, 1, 1.5)], 0.1, 2, False, (1, 0, 0), radius=[1, 0.5, 1.5, 1], tilt=[0, 0.5, 1.0, 0])
curve("Rail", 'POLY', [(0, 0, 0), (1, 0, 0), (1, 1, 0.2), (0, 1.5, 0.5)], 0.05, 1, True, (0, 3, 0), radius=[1, 2, 1, 0.5])
o = curve("Pipe", 'BEZIER', [(0, 0, 0), (0, 1, 0), (1, 1, 1)], 0.2, 3, True, (-3, 0, 0))
bpy.ops.object.select_all(action='DESELECT')
o.select_set(True)
bpy.context.view_layer.objects.active = o
bpy.ops.object.convert(target='MESH')
bpy.ops.object.shade_smooth()
bpy.ops.export_scene.gltf(filepath="/tmp/curves_36.glb")
