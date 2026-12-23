# Sharp edges by angle: Mesh.set_sharp_from_angle and shade_smooth_by_angle, with what was marked before
import bpy, math
bpy.ops.wm.read_factory_settings(use_empty=True)


def note(ob, key):
    ob[key] = ["".join(str(int(e.use_edge_sharp)) for e in ob.data.edges), "".join(str(int(p.use_smooth)) for p in ob.data.polygons)]


for i, deg in enumerate((0, 10, 30, 44, 46, 89, 91, 180)):
    bpy.ops.mesh.primitive_cylinder_add(vertices=8, location=(i * 3, 0, 0))
    ob = bpy.context.object
    ob.data.edges[3].use_edge_sharp = True
    ob.data.shade_smooth()
    note(ob, "smooth")
    ob.data.set_sharp_from_angle(angle=math.radians(deg))
    note(ob, "sharp")
    ob.data.edges[1].use_edge_sharp = True
    bpy.ops.object.shade_smooth_by_angle(angle=math.radians(deg), keep_sharp_edges=i % 2 == 0)
    note(ob, "by_angle")
bpy.ops.mesh.primitive_uv_sphere_add(segments=16, ring_count=8, location=(0, 4, 0))
bpy.ops.object.shade_smooth_by_angle()
note(bpy.context.object, "sphere")
bpy.ops.mesh.primitive_torus_add(location=(5, 5, 0))
bpy.context.object.data.set_sharp_from_angle(angle=0.4)
note(bpy.context.object, "torus")
# Named after its mesh: the first one's keeps "Torus" when the object is renamed
bpy.context.object.name = "Ring"
bpy.ops.mesh.primitive_torus_add(location=(9, 5, 0))
# A fan of three faces, a pair wound against each other, one folded on another, and a loose edge
for name, verts, edges, faces in (
    ("fan", [(0, 0, 0), (1, 0, 0), (0, 1, 0), (0, 0, 1), (0, -1, 0)], [(0, 3)], [(0, 1, 2), (0, 1, 3), (0, 1, 4)]),
    ("against", [(0, 0, 0), (1, 0, 0), (0, 1, 0), (0, -1, 0)], [], [(0, 1, 2), (0, 1, 3)]),
    ("folded", [(0, 0, 0), (1, 0, 0), (0, 1, 0), (1, 1, 0)], [], [(0, 1, 2), (0, 1, 3)]),
):
    me = bpy.data.meshes.new(name)
    me.from_pydata(verts, edges, faces)
    ob = bpy.data.objects.new(name, me)
    ob.location = (len(name) * 2, 9, 0)
    bpy.context.collection.objects.link(ob)
    me.set_sharp_from_angle(angle=2)
    note(ob, "sharp")
bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-42.glb", export_extras=True)
