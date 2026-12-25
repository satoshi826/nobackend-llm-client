# object.bake, EMIT: the nodes that work out numbers, vectors and colors, each with a square of one image; the values
# they are given go below 0 and above 1
# Pictures within 0.1 in the mean and 1 at most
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


def shown(nt, value, much=0.22, up=0.4):
    """A number or vector that may be below 0 or above 1, brought between them"""
    return node(nt, "VectorMath", {0: value, 1: (much,) * 3, 2: (up,) * 3}, operation="MULTIPLY_ADD").outputs[0]


def across(nt):
    """What goes from side to side of a square and what from its foot to its head: numbers, a vector and two colors"""
    uv = node(nt, "UVMap", uv_map="Own").outputs[0]
    at = node(nt, "SeparateXYZ", {0: node(nt, "VectorMath", {0: uv, 1: (3.1, 2.3, 0), 2: (-1.17, -0.93, 0)}, operation="MULTIPLY_ADD").outputs[0]})
    x, y = at.outputs[0], at.outputs[1]
    u = node(nt, "SeparateXYZ", {0: uv}).outputs
    return {
        "x": x, "y": y, "u": u[0], "v": u[1], "uv": uv,
        "way": node(nt, "CombineXYZ", {0: x, 1: y, 2: 0.6}).outputs[0],
        "a": node(nt, "CombineColor", {0: u[0], 1: u[1], 2: 0.3}).outputs[0],
        "b": node(nt, "CombineColor", {0: 0.7, 1: node(nt, "Math", {0: 1.0, 1: u[0]}, operation="SUBTRACT").outputs[0], 2: u[1]}).outputs[0],
    }


OPS = {}
for op in ("ADD SUBTRACT MULTIPLY DIVIDE MULTIPLY_ADD POWER LOGARITHM SQRT INVERSE_SQRT ABSOLUTE EXPONENT MINIMUM MAXIMUM LESS_THAN GREATER_THAN SIGN COMPARE SMOOTH_MIN SMOOTH_MAX "
           "ROUND FLOOR CEIL TRUNC FRACT MODULO FLOORED_MODULO WRAP SNAP PINGPONG SINE COSINE TANGENT ARCSINE ARCCOSINE ARCTANGENT ARCTAN2 SINH COSH TANH RADIANS DEGREES").split():
    OPS["Math " + op] = lambda nt, g, op=op: shown(nt, node(nt, "Math", {0: g["x"], 1: g["y"], 2: 0.35}, operation=op).outputs[0], 0.005 if op == "DEGREES" else 0.1)
OPS["Math clamped"] = lambda nt, g: node(nt, "Math", {0: g["x"], 1: g["y"]}, operation="ADD", use_clamp=True).outputs[0]
for op in ("ADD SUBTRACT MULTIPLY DIVIDE MULTIPLY_ADD CROSS_PRODUCT PROJECT REFLECT REFRACT FACEFORWARD DOT_PRODUCT DISTANCE LENGTH SCALE NORMALIZE ABSOLUTE MINIMUM MAXIMUM FLOOR CEIL "
           "FRACTION MODULO WRAP SNAP SINE COSINE TANGENT POWER SIGN").split():
    OPS["VectorMath " + op] = lambda nt, g, op=op: shown(nt, node(nt, "VectorMath", {0: g["way"], 1: (0.7, -0.45, 1.3), 2: (0.31, 0.21, -0.4), 3: 0.8}, operation=op).outputs[int(op in ("DOT_PRODUCT", "DISTANCE", "LENGTH"))], 0.12)
for kind in ("LINEAR", "STEPPED", "SMOOTHSTEP", "SMOOTHERSTEP"):
    OPS["MapRange " + kind] = lambda nt, g, kind=kind: node(nt, "MapRange", {"Value": g["x"], "From Min": -0.6, "From Max": 1.3, "To Min": 0.9, "To Max": 0.2, **({"Steps": 3.0} if kind == "STEPPED" else {})}, interpolation_type=kind).outputs[0]
OPS["MapRange free"] = lambda nt, g: shown(nt, node(nt, "MapRange", {"Value": g["x"], "From Min": 0.0, "From Max": 0.8, "To Min": g["y"], "To Max": 1.2}, clamp=False).outputs[0])
OPS["Clamp"] = lambda nt, g: node(nt, "Clamp", {0: g["x"], 1: 0.2, 2: 0.7}).outputs[0]
OPS["Clamp RANGE"] = lambda nt, g: node(nt, "Clamp", {0: g["x"], 1: 0.7, 2: 0.2}, clamp_type="RANGE").outputs[0]
for kind in ("POINT", "TEXTURE", "VECTOR", "NORMAL"):
    OPS["Mapping " + kind] = lambda nt, g, kind=kind: shown(nt, node(nt, "Mapping", {"Vector": g["way"], **({"Location": (0.2, -0.3, 0.4)} if kind in ("POINT", "TEXTURE") else {}), "Rotation": (0.3, 0.5, -0.7), "Scale": (1.2, 0.8, 1.6)}, vector_type=kind).outputs[0], 0.15)
for kind in ("AXIS_ANGLE", "X_AXIS", "Y_AXIS", "Z_AXIS", "EULER_XYZ"):
    OPS["VectorRotate " + kind] = lambda nt, g, kind=kind: shown(nt, node(nt, "VectorRotate", {"Vector": g["way"], "Center": (0.1, 0.2, 0.3), **({"Rotation": (0.3, 0.5, -0.7)} if kind == "EULER_XYZ" else {"Angle": 0.8}), **({"Axis": (1, 2, 0.5)} if kind == "AXIS_ANGLE" else {})}, rotation_type=kind, invert=kind == "Y_AXIS").outputs[0], 0.15)

for mode in "MIX DARKEN MULTIPLY BURN LIGHTEN SCREEN DODGE ADD OVERLAY SOFT_LIGHT LINEAR_LIGHT DIFFERENCE EXCLUSION SUBTRACT DIVIDE HUE SATURATION COLOR VALUE".split():
    OPS["Mix " + mode] = lambda nt, g, mode=mode: shown(nt, node(nt, "Mix", {0: 0.7, 6: g["a"], 7: g["b"]}, data_type="RGBA", blend_type=mode).outputs[2], 0.4, 0.2)
OPS["Mix clamped"] = lambda nt, g: node(nt, "Mix", {0: g["x"], 6: g["a"], 7: g["b"]}, data_type="RGBA", blend_type="ADD", clamp_result=True).outputs[2]
OPS["Mix FLOAT"] = lambda nt, g: node(nt, "Mix", {0: g["x"], 2: 0.2, 3: 0.9}, data_type="FLOAT").outputs[0]
OPS["Mix VECTOR"] = lambda nt, g: node(nt, "Mix", {1: g["uv"], 4: (0.1, 0.5, 0.9), 5: (0.8, 0.2, 0.4)}, data_type="VECTOR", factor_mode="NON_UNIFORM").outputs[1]
OPS["MixRGB"] = lambda nt, g: node(nt, "MixRGB", {0: g["u"], 1: g["a"], 2: g["b"]}, blend_type="OVERLAY").outputs[0]


def ramp(mode, colors="RGB"):
    def make(nt, g):
        n = node(nt, "ValToRGB", {0: g["u"]})
        r = n.color_ramp
        r.color_mode = colors
        if colors == "RGB":
            r.interpolation = mode
        r.elements[0].position, r.elements[0].color = 0.1, (0.05, 0.1, 0.4, 1)
        r.elements[1].position, r.elements[1].color = 0.85, (0.9, 0.6, 0.2, 1)
        r.elements.new(0.35).color = (0.2, 0.7, 0.3, 1)
        r.elements.new(0.5).color = (0.8, 0.1, 0.5, 1)
        return n.outputs[0]
    return make


for mode in ("LINEAR", "EASE", "CONSTANT", "CARDINAL", "B_SPLINE"):
    OPS["Ramp " + mode] = ramp(mode)
for colors in ("HSV", "HSL"):
    OPS["Ramp " + colors] = ramp("LINEAR", colors)
OPS["Gamma"] = lambda nt, g: node(nt, "Gamma", {0: g["a"], 1: 2.2}).outputs[0]
OPS["BrightContrast"] = lambda nt, g: node(nt, "BrightContrast", {0: g["a"], 1: 0.1, 2: 0.4}).outputs[0]
OPS["HueSaturation"] = lambda nt, g: node(nt, "HueSaturation", {"Hue": 0.65, "Saturation": 1.3, "Value": 0.8, "Fac": 0.9, "Color": g["a"]}).outputs[0]
OPS["Invert"] = lambda nt, g: node(nt, "Invert", {0: 0.8, 1: g["a"]}).outputs[0]
OPS["RGBToBW"] = lambda nt, g: node(nt, "RGBToBW", {0: g["a"]}).outputs[0]
OPS["a color as a number"] = lambda nt, g: node(nt, "Math", {0: g["a"], 1: 0.0}, operation="ADD").outputs[0]
OPS["a vector as a number"] = lambda nt, g: node(nt, "Math", {0: g["way"], 1: 0.0}, operation="ADD").outputs[0]
for mode in ("RGB", "HSV", "HSL"):
    OPS["SeparateColor " + mode] = lambda nt, g, mode=mode: node(nt, "CombineXYZ", dict(enumerate(node(nt, "SeparateColor", {0: g["a"]}, mode=mode).outputs))).outputs[0]
    OPS["CombineColor " + mode] = lambda nt, g, mode=mode: node(nt, "CombineColor", {0: g["u"], 1: g["v"], 2: 0.6}, mode=mode).outputs[0]
OPS["Blackbody"] = lambda nt, g: shown(nt, node(nt, "Blackbody", {0: node(nt, "Math", {0: g["u"], 1: 9000.0, 2: 900.0}, operation="MULTIPLY_ADD").outputs[0]}).outputs[0], 0.2, 0.1)
OPS["Wavelength"] = lambda nt, g: shown(nt, node(nt, "Wavelength", {0: node(nt, "Math", {0: g["u"], 1: 380.0, 2: 390.0}, operation="MULTIPLY_ADD").outputs[0]}).outputs[0], 0.4, 0.3)

ACROSS, SIDE = 12, 10
up = -(-len(OPS) // ACROSS)
image = bpy.data.images.new("Values", ACROSS * SIDE, up * SIDE)
image.colorspace_settings.name = "Non-Color"
square = ((0, 0), (1, 0), (1, 1), (0, 1))
me = bpy.data.meshes.new("Squares")
places = [(i % ACROSS, i // ACROSS) for i in range(len(OPS))]
me.from_pydata([(x + a, y + b, 0) for x, y in places for a, b in square], [], [range(4 * i, 4 * i + 4) for i in range(len(OPS))])
whole, own = me.uv_layers.new(name="Whole"), me.uv_layers.new(name="Own")
for i, (x, y) in enumerate(places):
    for k, (a, b) in enumerate(square):
        whole.data[4 * i + k].uv = ((x + a) / ACROSS, (y + b) / up)
        own.data[4 * i + k].uv = (a, b)
o = bpy.data.objects.new("Squares", me)
scene.collection.objects.link(o)
bpy.context.view_layer.objects.active = o
o.select_set(True)
for i, (name, make) in enumerate(OPS.items()):
    m = bpy.data.materials.new(name)
    me.materials.append(m)
    me.polygons[i].material_index = i
    nt = m.node_tree
    glow = node(nt, "Emission", {0: make(nt, across(nt))})
    nt.links.new(glow.outputs[0], nt.nodes["Material Output"].inputs[0])
    nt.nodes.active = node(nt, "TexImage", image=image)
bpy.ops.object.bake(type="EMIT", margin=0, use_clear=True)

m = bpy.data.materials.new("Values")
m.node_tree.links.new(node(m.node_tree, "TexImage", image=image).outputs[0], m.node_tree.nodes["Principled BSDF"].inputs["Base Color"])
me.materials.clear()
me.materials.append(m)
for f in me.polygons:
    f.material_index = 0
scene["order"] = list(OPS)
bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-135.glb", export_extras=True)
