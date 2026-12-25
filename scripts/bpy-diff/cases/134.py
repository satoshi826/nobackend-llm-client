# object.bake: the color of a Principled material made by each pattern, on a cube and on a turned, stretched ball, into
# sRGB images linked in the pattern's place
# Pictures within 0.1 in the mean and 1 at most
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


def ramp(nt, fac, mode="LINEAR"):
    n = node(nt, "ValToRGB", {"Fac": fac})
    n.color_ramp.interpolation = mode
    n.color_ramp.elements[0].color = (0.05, 0.1, 0.4, 1)
    n.color_ramp.elements[1].color = (0.9, 0.6, 0.2, 1)
    n.color_ramp.elements.new(0.4).color = (0.2, 0.7, 0.3, 1)
    return n.outputs["Color"]


def pattern(kind, inputs=(), out=None, **settings):
    """The color a texture node gives, or a ramp over one of its numbers"""
    def make(nt):
        n = node(nt, "Tex" + kind, inputs, **settings)
        return ramp(nt, n.outputs[out]) if out else n.outputs["Color"]
    return make


# A place between the borders of squares that a flat side would lie on
def moved(make, **values):
    def f(nt):
        at = node(nt, "Mapping", {"Vector": node(nt, "TexCoord").outputs["Generated"], "Location": (0.03, 0.05, 0.07), **values})
        return make(nt, at.outputs[0])
    return f


PATTERNS = {
    "checker": moved(lambda nt, at: node(nt, "TexChecker", {"Vector": at, "Color1": (0.8, 0.2, 0.1, 1), "Color2": (0.1, 0.3, 0.7, 1), "Scale": 4}).outputs["Color"]),
    "checker at home": pattern("Checker", {"Scale": 3}),
    "brick": moved(lambda nt, at: node(nt, "TexBrick", {"Vector": at, "Color1": (0.6, 0.2, 0.1, 1), "Color2": (0.6, 0.2, 0.1, 1), "Mortar": (0.7, 0.7, 0.6, 1), "Scale": 3, "Mortar Size": 0.06, "Mortar Smooth": 1.0}).outputs["Color"]),
    "brick shifted": moved(lambda nt, at: ramp(nt, node(nt, "TexBrick", {"Vector": at, "Scale": 2, "Mortar Size": 0.08, "Mortar Smooth": 0.8}, offset=0.3, offset_frequency=3, squash=0.6, squash_frequency=2).outputs["Fac"])),
    "magic": pattern("Magic", {"Scale": 1.5, "Distortion": 1.3}, turbulence_depth=3),
    "magic deep": pattern("Magic", {"Scale": 0.7, "Distortion": 0.6}, turbulence_depth=6),
    "voronoi": pattern("Voronoi", {"Scale": 3, "Randomness": 0}, "Distance"),
    "voronoi edges": pattern("Voronoi", {"Scale": 3, "Randomness": 0}, "Distance", feature="DISTANCE_TO_EDGE"),
}
for kind in ("LINEAR", "QUADRATIC", "EASING", "DIAGONAL", "RADIAL", "QUADRATIC_SPHERE", "SPHERICAL"):
    PATTERNS["gradient " + kind] = moved(lambda nt, at, kind=kind: ramp(nt, node(nt, "TexGradient", {"Vector": at}, gradient_type=kind).outputs["Fac"], "EASE"), Location=(-0.5, -0.45, -0.4))
for kind, way, profile in (("BANDS", "X", "SIN"), ("BANDS", "DIAGONAL", "TRI"), ("RINGS", "Z", "SIN"), ("RINGS", "SPHERICAL", "TRI")):
    PATTERNS[f"wave {kind} {way} {profile}"] = pattern("Wave", {"Scale": 0.7, "Phase Offset": 0.6}, "Fac", wave_type=kind, wave_profile=profile, **{kind.lower() + "_direction": way})



def tiled(me, across, up):
    """UVs that fill the image, one square or two triangles to a tile: every pixel's middle lies in one face, and none is partly covered"""
    uv = me.uv_layers.active.data
    for f in me.polygons:
        n = f.index if len(f.vertices) == 4 else f.index // 2
        square = ((0, 0), (1, 0), (1, 1), (0, 1))
        corners = square if len(f.vertices) == 4 else (square[0], square[1], square[3]) if f.index % 2 == 0 else (square[2], square[3], square[1])
        for loop, (x, y) in zip(f.loop_indices, corners):
            uv[loop].uv = ((n % across + x) / across, (n // across + y) / up)


for shape in ("cube", "ball"):
    for i, (name, make) in enumerate(PATTERNS.items()):
        if shape == "cube":
            bpy.ops.mesh.primitive_cube_add(size=1, location=(2 * i, 0, 0))
        else:
            bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=2, radius=0.6, location=(2 * i, 3, 0), rotation=(0.4, 0.7, -0.3))
            bpy.context.object.scale = (1, 1.4, 0.8)
        o = bpy.context.object
        tiles = (3, 2) if shape == "cube" else (8, 5)
        tiled(o.data, *tiles)
        m = bpy.data.materials.new(f"{shape} {name}")
        o.data.materials.append(m)
        nt = m.node_tree
        base = nt.nodes["Principled BSDF"].inputs["Base Color"]
        nt.links.new(make(nt), base)
        tex = node(nt, "TexImage", image=bpy.data.images.new(m.name, *((48, 32) if shape == "cube" else (64, 40))))
        nt.nodes.active = tex
        bpy.ops.object.bake(type="DIFFUSE", pass_filter={"COLOR"}, use_clear=True, margin=0)
        nt.links.new(tex.outputs["Color"], base)
bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-134.glb")
