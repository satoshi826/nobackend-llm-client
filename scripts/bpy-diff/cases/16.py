# Modifiers and bmesh ops, checked against Blender: ops.create_circle ops.create_uvsphere ops.delete ops.edgeloop_fill
import bpy, math, bmesh
bpy.ops.object.select_all(action="SELECT"); bpy.ops.object.delete()
bm=bmesh.new(); bmesh.ops.create_uvsphere(bm, u_segments=8, v_segments=5, radius=1)
bmesh.ops.delete(bm, geom=[v for v in bm.verts if v.co.z < -0.01], context="VERTS")
b=[e for e in bm.edges if e.is_boundary]
bmesh.ops.edgeloop_fill(bm, edges=b)
bm2=bmesh.new(); bmesh.ops.create_circle(bm2, segments=6, radius=1); bmesh.ops.edgeloop_fill(bm2, edges=bm2.edges[:])
me=bpy.data.meshes.new("M"); bm.to_mesh(me); o=bpy.data.objects.new("M", me); bpy.context.collection.objects.link(o)
me2=bpy.data.meshes.new("C"); bm2.to_mesh(me2); o2=bpy.data.objects.new("C", me2); bpy.context.collection.objects.link(o2)
bpy.ops.export_scene.gltf(filepath="/tmp/modcase_16.glb", export_apply=True)