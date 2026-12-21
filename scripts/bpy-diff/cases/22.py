# Edit mode: mode_set, select_all, delete, edge_face_add and remove_doubles, and vertex select
import bpy
bpy.ops.mesh.primitive_uv_sphere_add(segments=12, ring_count=6, location=(0, 0, 0))
head = bpy.context.active_object
bpy.ops.object.mode_set(mode='EDIT')
bpy.ops.mesh.select_all(action='DESELECT')
bpy.ops.object.mode_set(mode='OBJECT')
for v in head.data.vertices:
    v.select = v.co.z < -1e-4
bpy.ops.object.mode_set(mode='EDIT')
bpy.ops.mesh.delete(type='VERT')
bpy.ops.mesh.select_all(action='SELECT')
print(bpy.ops.mesh.edge_face_add())
bpy.ops.object.mode_set(mode='OBJECT')
bpy.ops.object.shade_smooth()
# Blender gives the new face's corner on the UV seam either side's UVs, from run to run
head.data.uv_layers.remove(head.data.uv_layers[0])
bpy.ops.mesh.primitive_cube_add(location=(3, 0, 0))
c = bpy.context.object
bpy.ops.object.mode_set(mode='EDIT')
bpy.ops.mesh.select_all(action='TOGGLE')
bpy.ops.object.mode_set(mode='OBJECT')
print([v.select for v in c.data.vertices][:3])
c.data.polygons[0].select = False
for v in c.data.vertices: v.select = False
c.data.vertices[0].select = True; c.data.vertices[1].select = True; c.data.vertices[2].select = True; c.data.vertices[3].select = True
bpy.ops.object.mode_set(mode='EDIT')
bpy.ops.mesh.delete(type='FACE')
bpy.ops.object.mode_set(mode='OBJECT')
print(len(c.data.vertices), len(c.data.polygons), bpy.context.mode)
bpy.ops.mesh.primitive_grid_add(x_subdivisions=3, y_subdivisions=3, location=(0, 4, 0))
g = bpy.context.object
for v in g.data.vertices: v.co.x = round(v.co.x)
bpy.ops.object.mode_set(mode='EDIT')
bpy.ops.mesh.select_all(action='SELECT')
bpy.ops.mesh.remove_doubles(threshold=0.01)
bpy.ops.object.mode_set(mode='OBJECT')
print(len(g.data.vertices))
bpy.ops.export_scene.gltf(filepath="/tmp/editcase_1.glb")
