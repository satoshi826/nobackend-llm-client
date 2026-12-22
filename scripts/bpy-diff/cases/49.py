# Icospheres: the points, their order (a seeded random moves them one by one) and the UVs, which only a mesh with a
# UV map gets from bmesh.ops
import bpy, bmesh, os, random
out = os.environ.get("OUT", "/tmp/")
bpy.ops.wm.read_factory_settings(use_empty=True)
for n in range(1, 6):
    bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=n, radius=0.8, location=(n * 2, 0, 0))
    random.seed(n)
    for v in bpy.context.object.data.vertices:
        v.co *= 1 + random.uniform(-0.1, 0.1)
bpy.ops.mesh.primitive_ico_sphere_add(calc_uvs=False, location=(0, 0, 0))
makers = {
    "create_cube": dict(size=1), "create_grid": dict(x_segments=2, y_segments=3, size=1), "create_circle": dict(segments=5, radius=1, cap_ends=True),
    "create_cone": dict(segments=5, radius1=1, radius2=0.5, depth=1, cap_ends=True), "create_uvsphere": dict(u_segments=5, v_segments=4, radius=1),
    "create_icosphere": dict(subdivisions=3, radius=1),
}
for i, (name, args) in enumerate(makers.items()):
    for mapped in (False, True):
        bm = bmesh.new()
        if mapped:
            bm.loops.layers.uv.new("Map")
        getattr(bmesh.ops, name)(bm, calc_uvs=True, **args)
        me = bpy.data.meshes.new(f"{name} {mapped}")
        bm.to_mesh(me)
        bm.free()
        o = bpy.data.objects.new(me.name, me)
        o.location = (i * 3, 3 + mapped * 3, 0)
        bpy.context.scene.collection.objects.link(o)
bpy.ops.export_scene.gltf(filepath=out + "icospheres.glb")
