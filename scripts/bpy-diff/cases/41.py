# Copies of cameras, lights, worlds and collections; the render method by its two names; what a flag and a count take
import bpy
bpy.ops.wm.read_factory_settings(use_empty=True)
out = {}
cam = bpy.data.cameras.new("Cam")
cam.lens = 70
c2 = cam.copy()
c2.clip_end = 55
lamp = bpy.data.lights.new("Lamp", "SPOT")
lamp.energy = 120
lamp.color = (1, 0.5, 0.2)
lamp.spot_size = 0.9
l2 = lamp.copy()
l2.energy = 60
for i, d in enumerate((cam, c2, lamp, l2)):
    o = bpy.data.objects.new(f"o{i}", d)
    o.location.x = i
    bpy.context.collection.objects.link(o)
world = bpy.data.worlds.new("W")
w2 = world.copy()
col = bpy.data.collections.new("Col")
bpy.context.scene.collection.children.link(col)
me = bpy.data.meshes.new("m")
me.from_pydata([(0, 0, 0), (1, 0, 0), (0, 1, 0)], [], [(0, 1, 2)])
ob = bpy.data.objects.new("tri", me)
col.objects.link(ob)
col2 = col.copy()
out["names"] = [c2.name, l2.name, w2.name, col2.name, str(col2.users), str(len(col2.objects)), str(ob.users)]
mat = bpy.data.materials.new("m")
me.materials.append(mat)
seen = []
for v in ("OPAQUE", "CLIP", "HASHED", "BLEND"):
    mat.blend_method = v
    seen.append(mat.blend_method + " " + mat.surface_render_method)
for v in ("DITHERED", "BLENDED"):
    mat.surface_render_method = v
    seen.append(mat.blend_method + " " + mat.surface_render_method)
out["render"] = seen


def tried(f):
    try:
        f()
        return "fine"
    except Exception as e:
        return f"{type(e).__name__}: {e}"


def put(o, name, v):
    return tried(lambda: setattr(o, name, v))


p = me.polygons[0]
out["flags"] = [put(p, "use_smooth", v) for v in (1, 0, True, 2, 1.0, 0.5, None, "a")]
out["counts"] = [put(p, "material_index", v) for v in (1, 0, True, 1.0, "a", None)]
out["readonly"] = [put(p, "normal", (0, 0, 1)), put(p, "area", 1), put(me.vertices[0], "index", 2), put(mat, "users", 2)]
out["enums"] = [put(cam, "type", "FOO"), put(mat, "blend_method", "FOO")]
out["unknown"] = [tried(lambda: p.foo), tried(lambda: me.foo), tried(lambda: cam.foo), tried(lambda: bpy.data.foo), tried(lambda: bpy.data.meshes.foo), put(ob, "foo", 1), tried(lambda: ob.modifiers.foo)]
for k, v in out.items():
    ob[k] = v
bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-41.glb", export_extras=True, export_cameras=True, export_lights=True)
