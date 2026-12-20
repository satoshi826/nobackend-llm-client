# Modifiers and bmesh ops, checked against Blender: ops.bevel ops.create_cube
import bpy, math, bmesh
bpy.ops.object.select_all(action="SELECT"); bpy.ops.object.delete()
bm=bmesh.new(); bmesh.ops.create_cube(bm, size=2)
r=bmesh.ops.bevel(bm, geom=list(bm.edges), offset=0.2, affect="EDGES", segments=2)
print(len(r["faces"]), len(r["verts"]))
me=bpy.data.meshes.new("M"); bm.to_mesh(me); o=bpy.data.objects.new("M", me); bpy.context.collection.objects.link(o)
bpy.ops.export_scene.gltf(filepath="/tmp/modcase_15.glb", export_apply=True)