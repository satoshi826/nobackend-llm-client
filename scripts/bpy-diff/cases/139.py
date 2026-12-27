# object.bake: what it refuses and what it says, and that it leaves the image alone then
import bpy

out = []


def start(uvs=True, material=True, picture=True):
    """A cube ready to be baked, but for what is left out"""
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.context.scene.render.engine = "CYCLES"
    bpy.context.scene.cycles.samples = 1
    bpy.ops.mesh.primitive_cube_add()
    o = bpy.context.object
    if not uvs:
        o.data.uv_layers.remove(o.data.uv_layers[0])
    if material:
        m = bpy.data.materials.new("M")
        o.data.materials.append(m)
        n = m.node_tree.nodes.new("ShaderNodeTexImage")
        m.node_tree.nodes.active = n
        if picture:
            n.image = bpy.data.images.new("I", 16, 16)
    return o


def bake(name, type="DIFFUSE", **options):
    if type == "DIFFUSE":
        options = {"pass_filter": {"COLOR"}, **options}
    try:
        said = sorted(bpy.ops.object.bake(type=type, **options))
    except Exception as e:
        # Of an argument refused before the operator runs, the kind of error
        said = e.__class__.__name__ + ("" if "Converting py args" in str(e) else f": {e}".rstrip())
    out.append(repr([name, said, [i.is_dirty for i in bpy.data.images]]))


start()
bake("fine", margin=0)
start(uvs=False)
bake("no UVs")
bake("no UVs, a named one", uv_layer="UVMap")
start(material=False)
bake("no material")
start(picture=False)
bake("no image in the node")
start().data.materials[0].node_tree.nodes.clear()
bake("no nodes")
start().data.materials[0] = None
bake("an empty slot")

for engine in ("BLENDER_EEVEE", "BLENDER_WORKBENCH"):
    start()
    bpy.context.scene.render.engine = engine
    bake(engine)
o = start()
o.select_set(False)
bake("not selected")
o = start()
o.hide_render = True
bake("hidden from render")
o.hide_render = False
o.hide_viewport = True
bake("hidden from view")
o = start()
o.hide_set(True)
bake("hidden by hide_set")
start()
bpy.context.view_layer.objects.active = None
bake("none active")
start()
bpy.ops.object.empty_add()
bake("an empty")
o = start()
bpy.ops.object.empty_add()
o.select_set(True)
bake("an empty active, a cube selected")
bpy.context.view_layer.objects.active = o
bake("an empty selected beside the cube")
o = start()
bpy.ops.mesh.primitive_plane_add()
bpy.context.object.data.materials.append(o.data.materials[0])
o.select_set(True)
o.data.uv_layers.remove(o.data.uv_layers[0])
bake("one of two without UVs")

start()
bake("no pass", pass_filter=set())
bake("a pass alone", "DIFFUSE", pass_filter={"EMIT"})
bake("a pass that is none", pass_filter={"COLOUR"})
bake("passes as text", pass_filter="COLOR")
bake("an unknown UV map", uv_layer="Other")
bake("an unknown type", "BASE_COLOR")
bake("an unknown space", "NORMAL", normal_space="WORLD")
bake("an unknown axis", "NORMAL", normal_r="X")
bake("an unknown way to fill", margin_type="NONE")
bake("an argument that is none", samples=4)
bake("a margin that is no number", margin="4")
bake("a margin below 0", margin=-3)
bake("a margin with a part", margin=2.5)

bpy.context.scene["out"] = out
bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-139.glb", export_extras=True, export_image_format="NONE")
