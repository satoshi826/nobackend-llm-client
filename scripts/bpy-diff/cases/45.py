# Images made by the script and the materials that show them: every input that takes one, what the exporter makes of
# channels, factors and nodes between, UV maps and Mapping nodes, and the pixels themselves
import array

import bpy

bpy.ops.wm.read_factory_settings(use_empty=True)
K = (0.5, 0.6, 0.7, 1.0)


def image(name, alpha=False, seed=1, size=(5, 3), **options):
    img = bpy.data.images.new(name, size[0], size[1], alpha=alpha, **options)
    img.pixels.foreach_set(array.array("f", [(i * 37 + seed * 11) % 101 / 100 for i in range(size[0] * size[1] * 4)]))
    return img


def plain(name="Plane", layers=("A", "B")):
    me = bpy.data.meshes.new(name)
    me.from_pydata([(0, 0, 0), (1, 0, 0), (1, 1, 0), (0, 1, 0)], [], [(0, 1, 2, 3)])
    for n, layer in enumerate(layers):
        uv = me.uv_layers.new(name=layer)
        for i, d in enumerate(uv.data):
            d.uv = (i / 4 + n / 8, i * i / 16)
    return me


class Shader:
    """A material being built: its nodes, and short ways to link them"""

    def __init__(self, name, alpha=False):
        self.mat = bpy.data.materials.new(name)
        self.tree = self.mat.node_tree
        self.bsdf = self.tree.nodes["Principled BSDF"]
        self.tex = self.node("ShaderNodeTexImage")
        self.tex.image = image("I " + name, alpha)
        self.color, self.alpha = self.tex.outputs["Color"], self.tex.outputs["Alpha"]
        self.noise = self.node("ShaderNodeTexNoise").outputs[0]

    def node(self, kind, **settings):
        n = self.tree.nodes.new(kind)
        for k, v in settings.items():
            setattr(n, k, v)
        return n

    def link(self, a, b):
        self.tree.links.new(a, b)

    def to(self, name, a):
        self.link(a, self.bsdf.inputs[name])

    def set(self, name, v):
        self.bsdf.inputs[name].default_value = v

    def mix(self, a, b, factor=1.0, blend="MULTIPLY"):
        n = self.node("ShaderNodeMix", data_type="RGBA", blend_type=blend)
        n.inputs[0].default_value = factor
        for s, v in ((n.inputs[6], a), (n.inputs[7], b)):
            if isinstance(v, tuple):
                s.default_value = v
            else:
                self.link(v, s)
        return n.outputs[2]

    def math(self, a, c, operation="MULTIPLY"):
        n = self.node("ShaderNodeMath", operation=operation)
        self.link(a, n.inputs[0])
        n.inputs[1].default_value = c
        return n.outputs[0]

    def separate(self, a, channel):
        n = self.node("ShaderNodeSeparateColor")
        self.link(a, n.inputs[0])
        return n.outputs[channel]

    def normal(self, strength=1.0):
        n = self.node("ShaderNodeNormalMap")
        n.inputs["Strength"].default_value = strength
        self.link(self.color, n.inputs["Color"])
        return n.outputs[0]

    def bump(self):
        n = self.node("ShaderNodeBump")
        n.inputs["Strength"].default_value = 0.3
        self.link(self.color, n.inputs["Height"])
        return n.outputs[0]

    def other(self, **options):
        return self.node("ShaderNodeTexImage", image=image("J " + self.mat.name, seed=5, **options))

    def ramp(self, a):
        n = self.node("ShaderNodeValToRGB")
        self.link(a, n.inputs[0])
        return n.outputs[0]

    def mapped(self, kind="POINT", loc=(0, 0, 0), turn=0.0, scale=(1, 1, 1), layer=None):
        n = self.node("ShaderNodeMapping", vector_type=kind)
        n.inputs["Location"].default_value = loc
        n.inputs["Rotation"].default_value = (0, 0, turn)
        n.inputs["Scale"].default_value = scale
        if layer:
            self.link(self.node("ShaderNodeUVMap", uv_map=layer).outputs[0], n.inputs[0])
        self.link(n.outputs[0], self.tex.inputs[0])
        self.to("Base Color", self.color)

    def emitter(self):
        n = self.node("ShaderNodeEmission")
        self.link(n.outputs[0], self.tree.nodes["Material Output"].inputs[0])
        return n


def both(*steps):
    def run(s):
        for step in steps:
            step(s)

    return run


BASE = lambda s: s.to("Base Color", s.color)
CASES = {
    "base": BASE,
    "base extend": both(BASE, lambda s: setattr(s.tex, "extension", "EXTEND")),
    "base clip": both(BASE, lambda s: setattr(s.tex, "extension", "CLIP")),
    "base mirror": both(BASE, lambda s: setattr(s.tex, "extension", "MIRROR")),
    "base closest": both(BASE, lambda s: setattr(s.tex, "interpolation", "Closest")),
    "base times": lambda s: s.to("Base Color", s.mix(s.color, K)),
    "base times half": lambda s: s.to("Base Color", s.mix(s.color, K, 0.5)),
    "base mixed": lambda s: s.to("Base Color", s.mix(s.color, K, 0.5, "MIX")),
    "base ramp": lambda s: s.to("Base Color", s.ramp(s.color)),
    "base twice": lambda s: s.to("Base Color", s.mix(s.mix(s.color, (0.5, 0.5, 0.5, 1)), (0.2, 0.3, 0.4, 1))),
    "base constants": lambda s: s.to("Base Color", s.mix(s.mix(K, (0.5, 0.5, 0.5, 1)), s.color)),
    "base green": lambda s: s.to("Base Color", s.separate(s.color, 1)),
    "no image": both(BASE, lambda s: setattr(s.tex, "image", None)),
    "alpha same": both(BASE, lambda s: s.to("Alpha", s.alpha)),
    "alpha only": lambda s: s.to("Alpha", s.alpha),
    "alpha other": both(BASE, lambda s: s.to("Alpha", s.other(alpha=True).outputs["Alpha"])),
    "alpha times": both(BASE, lambda s: s.to("Alpha", s.math(s.alpha, 0.4))),
    "alpha noise": lambda s: s.to("Alpha", s.noise),
    "alpha noise times": lambda s: s.to("Alpha", s.math(s.noise, 0.4)),
    "alpha constant": both(BASE, lambda s: s.set("Alpha", 0.5)),
    "alpha into color": lambda s: s.to("Base Color", s.alpha),
    "rough": lambda s: s.to("Roughness", s.color),
    "rough blue": lambda s: s.to("Roughness", s.separate(s.color, 2)),
    "rough times": lambda s: s.to("Roughness", s.math(s.color, 0.4)),
    "rough noise": lambda s: s.to("Roughness", s.math(s.noise, 0.4)),
    "rough noise add": lambda s: s.to("Roughness", s.math(s.noise, 0.4, "ADD")),
    "metal": lambda s: s.to("Metallic", s.color),
    "metal red": lambda s: s.to("Metallic", s.separate(s.color, 0)),
    "metal and rough": both(lambda s: s.to("Metallic", s.separate(s.color, 2)), lambda s: s.to("Roughness", s.separate(s.color, 1))),
    "metal and rough swapped": both(lambda s: s.to("Metallic", s.separate(s.color, 1)), lambda s: s.to("Roughness", s.separate(s.color, 2))),
    "metal and rough of two": both(lambda s: s.to("Metallic", s.other().outputs[0]), lambda s: s.to("Roughness", s.color)),
    "glow": both(lambda s: s.to("Emission Color", s.color), lambda s: s.set("Emission Strength", 1.0)),
    "glow off": both(lambda s: s.to("Emission Color", s.color), lambda s: s.set("Emission Strength", 0.0)),
    "glow strong": both(lambda s: s.to("Emission Color", s.mix(s.color, K)), lambda s: s.set("Emission Strength", 3.0)),
    "glow plain": both(lambda s: s.set("Emission Color", K), lambda s: s.set("Emission Strength", 1.2)),
    "glow plain strong": both(lambda s: s.set("Emission Color", K), lambda s: s.set("Emission Strength", 2.0)),
    "glow noise strength": both(lambda s: s.set("Emission Color", K), lambda s: s.to("Emission Strength", s.math(s.noise, 0.4))),
    "emission": lambda s: s.link(s.color, s.emitter().inputs[0]),
    "emission plain": lambda s: setattr(s.emitter().inputs[1], "default_value", 1.7),
    "normal": lambda s: s.to("Normal", s.normal()),
    "normal weak": lambda s: s.to("Normal", s.normal(0.4)),
    "bump": lambda s: s.to("Normal", s.bump()),
    "coat": both(lambda s: s.to("Coat Weight", s.color), lambda s: s.set("Coat Roughness", 0.3)),
    "coat times": lambda s: s.to("Coat Weight", s.math(s.color, 0.4)),
    "transmission": lambda s: s.to("Transmission Weight", s.color),
    "transmission noise": lambda s: s.to("Transmission Weight", s.math(s.noise, 0.4)),
    "specular": lambda s: s.to("Specular IOR Level", s.color),
    "specular tinted": both(lambda s: s.to("Specular IOR Level", s.color), lambda s: s.set("Specular Tint", K)),
    "map moved": lambda s: s.mapped(loc=(0.2, 0.3, 0)),
    "map scaled": lambda s: s.mapped(scale=(2, 3, 1)),
    "map turned": lambda s: s.mapped(turn=0.5),
    "map all": lambda s: s.mapped(loc=(0.2, 0.3, 0), turn=0.5, scale=(2, 3, 1), layer="B"),
    "map none": lambda s: s.mapped(),
    "map texture": lambda s: s.mapped(kind="TEXTURE", loc=(0.2, 0.3, 0), scale=(2, 3, 1)),
    "uv missing": both(BASE, lambda s: s.link(s.node("ShaderNodeUVMap", uv_map="Nothing").outputs[0], s.tex.inputs[0])),
    "uv by attribute": both(BASE, lambda s: s.link(s.node("ShaderNodeAttribute", attribute_name="B").outputs["Vector"], s.tex.inputs[0])),
    "uv of coordinates": both(BASE, lambda s: s.link(s.node("ShaderNodeTexCoord").outputs["UV"], s.tex.inputs[0])),
    "object coordinates": both(BASE, lambda s: s.link(s.node("ShaderNodeTexCoord").outputs["Object"], s.tex.inputs[0])),
}
for name, build in CASES.items():
    shader = Shader(name, name.startswith("alpha"))
    build(shader)
    me = plain("Mesh " + name)
    me.materials.append(shader.mat)
    bpy.context.collection.objects.link(bpy.data.objects.new(name, me))

# One material on meshes whose maps are in another order, and one image in two materials
shared = Shader("Shared")
BASE(shared)
shared.link(shared.node("ShaderNodeUVMap", uv_map="B").outputs[0], shared.tex.inputs[0])
again = Shader("Again")
again.tex.image = shared.tex.image
BASE(again)
for name, mat, layers in (("S1", shared, ("A", "B")), ("S2", shared, ("B", "A")), ("S3", shared, ("A", "B")), ("S4", again, ("A",))):
    me = plain(name, layers)
    me.materials.append(mat.mat)
    bpy.context.collection.objects.link(bpy.data.objects.new(name, me))
bpy.ops.export_scene.gltf(filepath="/tmp/images.glb")

# Pixels by index, slice and whole, clamped and kept with 8 bits; copies; what a removed image leaves
bpy.ops.wm.read_factory_settings(use_empty=True)
img = bpy.data.images.new("Written", width=4, height=2, alpha=True)
assert len(img.pixels) == 32 and img.pixels[:4] == (0.0, 0.0, 0.0, 1.0) and tuple(img.size) == (4, 2) and img.channels == 4
img.pixels[0] = 0.5
img.pixels[4:8] = (0.1, 2.0, -1.0, 0.25)
assert abs(img.pixels[0] - 128 / 255) < 1e-6, img.pixels[0]
buffer = [0.0] * 32
img.pixels.foreach_get(buffer)
assert abs(buffer[7] - 64 / 255) < 1e-6 and buffer[5:7] == [1.0, 0.0]
other = img.copy()
assert other.pixels[:5] == (0.0, 0.0, 0.0, 1.0, 0.0)  # a copy has only what was packed
other.colorspace_settings.name = "Non-Color"
other.pixels = [i / 32 for i in range(32)]
other.update()
other.pack()
assert other.name == "Written.001" and other.packed_file is not None and img.packed_file is None
packed = image("Packed")
packed.pack()
changed = image("Changed")
changed.pack()
changed.pixels[0] = 0.9
gone = bpy.data.images.new("Gone", 1, 1)
for name, use in (("One", img), ("Two", other), ("Three", gone), ("Four", packed), ("Five", changed)):
    s = Shader(name)
    s.tex.image = use
    BASE(s)
    me = plain(name)
    me.materials.append(s.mat)
    bpy.context.collection.objects.link(bpy.data.objects.new(name, me))
assert img.users == 1
bpy.data.images.remove(gone)
bpy.ops.export_scene.gltf(filepath="/tmp/pixels.glb")
