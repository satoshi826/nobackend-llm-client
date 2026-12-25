# object.bake: what the nodes read of a turned, stretched ball (places, normals, UVs, colors, an image), and the color,
# the roughness and the light of shaders, into sRGB and Non-Color images
# Pictures within 0.5 in the mean and 2 at most
import math

import bpy

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.render.engine = "CYCLES"
scene.cycles.samples = 1


def node(nt, kind, inputs=(), **settings):
    n = nt.nodes.new("ShaderNode" + kind)
    for k, v in settings.items():
        setattr(n, k, v)
    for k, v in dict(inputs).items():
        if hasattr(v, "is_linked"):
            nt.links.new(v, n.inputs[k])
        else:
            n.inputs[k].default_value = v
    return n


def shown(nt, value, much=0.4, up=0.5):
    return node(nt, "VectorMath", {0: value, 1: (much,) * 3, 2: (up,) * 3}, operation="MULTIPLY_ADD").outputs[0]


def ball(name, y):
    """UVs that fill the image, two triangles to a tile; a second UV map; colors and an attribute"""
    bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=2, radius=0.6, location=(1.5 * len(scene.collection.all_objects), y, 0.2), rotation=(0.4, 0.7, -0.3))
    o = bpy.context.object
    o.name = name
    o.scale = (1, 1.4, 0.8)
    o.color = (0.3, 0.6, 0.9, 1)
    me = o.data
    second = me.uv_layers.new(name="Second")
    for f in me.polygons:
        f.use_smooth = f.index % 3 > 0
        square = ((0, 0), (1, 0), (1, 1), (0, 1))
        n = f.index // 2
        for loop, k in zip(f.loop_indices, (0, 1, 3) if f.index % 2 == 0 else (2, 3, 1)):
            me.uv_layers["UVMap"].data[loop].uv = ((n % 8 + square[k][0]) / 8, (n // 8 + square[k][1]) / 5)
            x, y, z = me.vertices[me.loops[loop].vertex_index].co
            second.data[loop].uv = (x * 2.3 + y * 0.7 + 0.1, z * 1.7 + x * 0.3 + 0.4)
    corner = me.color_attributes.new("Corner", "BYTE_COLOR", "CORNER")
    for i, c in enumerate(corner.data):
        c.color_srgb = (i * 37 % 256 / 255, i * 91 % 256 / 255, i * 53 % 256 / 255, 1)
    point = me.color_attributes.new("Point", "FLOAT_COLOR", "POINT")
    for i, c in enumerate(point.data):
        c.color = (0.5 + 0.5 * math.cos(i), i / 42, 0.5 + 0.5 * math.cos(1.3 * i), 0.5)
    high = me.attributes.new("High", "FLOAT", "POINT")
    for i, v in enumerate(me.vertices):
        high.data[i].value = v.co.z + 0.5
    return o


def baked(name, kind, make, space="sRGB", y=0, **options):
    """A ball whose material gives what make puts at the output's place, baked, with the image alone in a new material"""
    o = ball(name, y)
    m = bpy.data.materials.new(name + " made")
    o.data.materials.append(m)
    nt = m.node_tree
    nt.links.new(make(nt), nt.nodes["Material Output"].inputs[0])
    image = bpy.data.images.new(name, 64, 40)
    image.colorspace_settings.name = space
    nt.nodes.active = node(nt, "TexImage", image=image)
    bpy.ops.object.bake(type=kind, margin=0, use_clear=True, **options)
    plain = bpy.data.materials.new(name)
    plain.node_tree.links.new(node(plain.node_tree, "TexImage", image=image).outputs[0], plain.node_tree.nodes["Principled BSDF"].inputs["Base Color"])
    o.data.materials[0] = plain


def read(name, make, space="Non-Color", y=0):
    baked(name, "EMIT", lambda nt: node(nt, "Emission", {0: make(nt)}).outputs[0], space, y)


for out in ("Generated", "Normal", "UV", "Object"):
    read("TexCoord " + out, lambda nt, out=out: shown(nt, node(nt, "TexCoord").outputs[out], 0.6))
for out in ("Position", "Normal", "True Normal", "Tangent"):
    read("Geometry " + out, lambda nt, out=out: shown(nt, node(nt, "NewGeometry").outputs[out], 0.05 if out == "Position" else 0.4))
read("UVMap Second", lambda nt: shown(nt, node(nt, "UVMap", uv_map="Second").outputs[0], 0.2))
for name in ("Corner", "Point"):
    read("VertexColor " + name, lambda nt, name=name: node(nt, "VertexColor", layer_name=name).outputs[0], "sRGB")
read("Attribute High", lambda nt: node(nt, "Attribute", attribute_name="High").outputs["Fac"])
read("Attribute High as a color", lambda nt: node(nt, "Attribute", attribute_name="High").outputs[0])
read("ObjectInfo Color", lambda nt: node(nt, "ObjectInfo").outputs["Color"])
read("ObjectInfo Location", lambda nt: shown(nt, node(nt, "ObjectInfo").outputs["Location"], 0.02))
read("Tangent UV", lambda nt: shown(nt, node(nt, "Tangent", direction_type="UV_MAP", uv_map="Second").outputs[0]))
read("Tangent Y", lambda nt: shown(nt, node(nt, "Tangent", direction_type="RADIAL", axis="Y").outputs[0]))
read("Fresnel", lambda nt: node(nt, "Fresnel", {0: 1.8}).outputs[0])
read("LayerWeight", lambda nt: node(nt, "LayerWeight", {0: 0.3, 1: node(nt, "TexCoord").outputs["Object"]}).outputs["Facing"])
read("VectorTransform", lambda nt: shown(nt, node(nt, "VectorTransform", {"Vector": (0.3, 0.7, -0.4)}, vector_type="NORMAL", convert_from="OBJECT", convert_to="WORLD").outputs[0]))
read("Wireframe", lambda nt: node(nt, "Wireframe", {0: 0.08}).outputs[0])

picture = bpy.data.images.new("Picture", 5, 4)
picture.pixels = [v for i in range(20) for v in (i % 5 / 4, i // 5 / 3, i * 7 % 20 / 19, 1)]
picture.pack()
for smooth, past in (("Linear", "REPEAT"), ("Closest", "EXTEND"), ("Cubic", "MIRROR"), ("Linear", "CLIP")):
    read(f"Image {smooth} {past}", lambda nt, smooth=smooth, past=past: node(nt, "TexImage", {0: node(nt, "UVMap", uv_map="Second").outputs[0]}, image=picture, interpolation=smooth, extension=past).outputs[0], "sRGB")


def principled(nt, **inputs):
    n = nt.nodes["Principled BSDF"]
    for k, v in inputs.items():
        k = k.replace("_", " ")
        if hasattr(v, "is_linked"):
            nt.links.new(v, n.inputs[k])
        else:
            n.inputs[k].default_value = v
    return n.outputs[0]


wave = lambda nt: node(nt, "TexWave", {"Scale": 0.5}).outputs["Fac"]
color = lambda nt: node(nt, "TexCoord").outputs["Generated"]
SHADERS = {
    "plain": lambda nt: principled(nt, Base_Color=color(nt)),
    "metal": lambda nt: principled(nt, Base_Color=color(nt), Metallic=wave(nt), Roughness=0.3),
    "rough": lambda nt: principled(nt, Base_Color=color(nt), Roughness=wave(nt)),
    "ior": lambda nt: principled(nt, Base_Color=color(nt), IOR=1.9, Specular_IOR_Level=0.7),
    "clear": lambda nt: principled(nt, Base_Color=color(nt), Transmission_Weight=0.4, Roughness=wave(nt)),
    "coated": lambda nt: principled(nt, Base_Color=color(nt), Coat_Weight=0.8, Coat_Roughness=0.3, Coat_Tint=(0.9, 0.6, 0.3, 1), Roughness=wave(nt)),
    "glowing": lambda nt: principled(nt, Base_Color=color(nt), Emission_Color=(0.9, 0.5, 0.1, 1), Emission_Strength=wave(nt), Roughness=1.0),
    "diffuse": lambda nt: node(nt, "BsdfDiffuse", {0: color(nt), 1: 0.4}).outputs[0],
    "glossy": lambda nt: node(nt, "BsdfAnisotropic", {0: color(nt), 1: wave(nt)}).outputs[0],
    "mixed": lambda nt: node(nt, "MixShader", {0: wave(nt), 1: node(nt, "BsdfDiffuse", {0: color(nt)}).outputs[0], 2: node(nt, "Emission", {0: (0.8, 0.3, 0.1, 1), 1: 0.7}).outputs[0]}).outputs[0],
    "added": lambda nt: node(nt, "AddShader", {0: principled(nt, Base_Color=(0.1, 0.3, 0.5, 1), Roughness=0.2), 1: node(nt, "BsdfDiffuse", {0: (0.3, 0.2, 0.1, 1)}).outputs[0]}).outputs[0],
}
for name, make in SHADERS.items():
    baked(name + " color", "DIFFUSE", make, y=3, pass_filter={"COLOR"})
    baked(name + " roughness", "ROUGHNESS", make, "Non-Color", y=6)
for name in ("glowing", "mixed", "plain"):
    baked(name + " light", "EMIT", SHADERS[name], y=9)
baked("rough, sRGB", "ROUGHNESS", SHADERS["rough"], y=6)
bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-136.glb", export_attributes=False)
