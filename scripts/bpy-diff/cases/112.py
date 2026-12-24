# Arguments that do little, and are to do that: transform_apply on lights, cameras and empties, properties=False, a copy
# saved, a torus without UVs, bisect_plane's use_snap_center, import_scene.gltf's own, a pose exported at the current frame
import bpy, bmesh, math, os

out = {}
D = os.environ.get("OUT", "/tmp/")
bpy.ops.wm.read_factory_settings(use_empty=True)


def held(o):
    return [round(x, 4) for x in (*o.location, *o.rotation_euler, *o.scale)]


def applied(name, add, **kw):
    add()
    o = bpy.context.object
    o.location, o.rotation_euler, o.scale = (1, 2, 3), (.1, .2, .3), (2, 3, 4)
    try:
        r = bpy.ops.object.transform_apply(**kw)
    except RuntimeError as e:
        r = str(e).strip()
    out[f'{name} {sorted(kw)}'] = [str(r), held(o), [round(getattr(o.data, k), 4) for k in ('size', 'size_y', 'energy') if hasattr(o.data, k)], round(o.empty_display_size, 4)]
    bpy.data.objects.remove(o)


for kw in ({}, dict(location=False, rotation=False), dict(properties=False), dict(location=False, rotation=False, properties=False)):
    applied('point', lambda: bpy.ops.object.light_add(type='POINT'), **kw)
    applied('area', lambda: bpy.ops.object.light_add(type='AREA'), **kw)
    applied('camera', bpy.ops.object.camera_add, **kw)
    applied('empty', bpy.ops.object.empty_add, **kw)
    applied('text', bpy.ops.object.text_add, **kw)
bpy.ops.curve.primitive_bezier_curve_add()
c = bpy.context.object
c.scale = (1, 2, 3)
bpy.ops.object.transform_apply(properties=False)
out['radius'] = [round(p.radius, 4) for p in c.data.splines[0].bezier_points]
bpy.data.objects.remove(c)

# Everything selected and its scale applied, as scripts do before they export: the camera stays
bpy.ops.object.camera_add(location=(4, -4, 3))
cam = bpy.context.object
cam.scale = (2, 2, 2)
bpy.ops.mesh.primitive_cube_add(size=1)
box = bpy.context.object
box.scale = (1, 2, 3)
bpy.ops.object.select_all(action='SELECT')
bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
out['all'] = [held(cam), held(box)]
bpy.data.objects.remove(cam)

bpy.ops.mesh.primitive_torus_add(location=(3, 0, 0), generate_uvs=False)
out['torus'] = len(bpy.context.object.data.uv_layers)
box.data.edges[0].use_edge_sharp = True
bpy.ops.object.select_all(action='DESELECT')
box.select_set(True)
bpy.context.view_layer.objects.active = box
bpy.ops.object.shade_flat(keep_sharp_edges=False)
out['sharp'] = [e.use_edge_sharp for e in box.data.edges].count(True)

bm = bmesh.new()
bmesh.ops.create_grid(bm, x_segments=4, y_segments=3, size=1)
r = bmesh.ops.bisect_plane(bm, geom=bm.verts[:] + bm.edges[:] + bm.faces[:], plane_co=(.03, 0, 0), plane_no=(1, 0, 0), dist=.05, use_snap_center=True)
out['snapped'] = sorted(tuple(round(x, 4) for x in v.co) for v in r['geom_cut'] if isinstance(v, bmesh.types.BMVert))
me = bpy.data.meshes.new('Cut')
bm.to_mesh(me)
bm.free()
o = bpy.data.objects.new('Cut', me)
o.location = (6, 0, 0)
bpy.context.collection.objects.link(o)

# What an extrusion makes comes in the order of the vertices where vertices are selected
for mode in ((True, False, False), (False, False, True)):
    bpy.ops.mesh.primitive_grid_add(x_subdivisions=3, y_subdivisions=2, location=(9, 0 if mode[0] else 3, 0))
    g = bpy.context.object
    bpy.context.tool_settings.mesh_select_mode = mode
    bpy.ops.object.mode_set(mode='EDIT')
    bpy.ops.mesh.select_all(action='SELECT')
    bpy.ops.mesh.extrude_region_move(TRANSFORM_OT_translate=dict(value=(0, 0, 1)))
    bpy.ops.object.mode_set(mode='OBJECT')
    out[f'extruded {mode}'] = [tuple(round(x, 3) + 0.0 for x in v.co) for v in g.data.vertices]

# A pose in the middle of an animation, in a file without one
bpy.ops.object.armature_add(location=(0, 5, 0))
rig = bpy.context.object
bone = rig.pose.bones[0]
bone.rotation_mode = 'XYZ'
for frame, x in ((1, 0), (30, 1.2), (60, 0)):
    bone.rotation_euler.x = x
    bone.keyframe_insert('rotation_euler', frame=frame)
bpy.context.scene.frame_set(30)
bpy.context.scene['mood'] = 'warm'
bpy.context.scene['out'] = repr(out)
for name, kw in (('112', dict(export_current_frame=True)), ('112-start', {})):
    bpy.ops.export_scene.gltf(filepath=f'{D}{name}.glb', export_format='GLB', export_extras=True, export_animations=False, export_rest_position_armature=False, export_copyright='Somebody', **kw)

# The file read again, in the ways import_scene.gltf has
read = {}
bpy.data.materials.new('Unused')
bpy.ops.mesh.primitive_cube_add()
bpy.context.object.data.materials.append(bpy.data.materials.new('Red'))
bpy.ops.export_scene.gltf(filepath=D + '112-in.glb', export_format='GLB', export_extras=True, use_selection=True)
for kw in ({}, dict(import_shading='FLAT'), dict(import_shading='SMOOTH'), dict(import_select_created_objects=False), dict(import_scene_extras=False), dict(import_scene_as_collection=False), dict(import_merge_material_slots=False)):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=D + '112-in.glb', **kw)
    s, me = bpy.context.scene, bpy.data.meshes[0]
    read[repr(kw)] = [[(o.name, o.select_get()) for o in bpy.data.objects], sorted({p.use_smooth for p in me.polygons}), me.has_custom_normals, s.get('mood'), [m.name for m in me.materials], [m.name for m in bpy.data.materials], getattr(bpy.context.view_layer.objects.active, 'name', None)]
bpy.context.scene['read'] = repr(read)
bpy.ops.export_scene.gltf(filepath=D + '112-read.glb', export_format='GLB', export_extras=True)
