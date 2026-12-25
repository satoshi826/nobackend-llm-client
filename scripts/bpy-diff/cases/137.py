# object.bake, NORMAL: what a Bump and a Normal Map node do, in the space of the UVs and of the object, with the axes
# laid otherwise; linked through a Normal Map node in the export
# Pictures within 1 in the mean and 2 at most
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


def shape(kind, name, x, y):
    """A cube with a third of the image's width for each side, or a turned, stretched, smooth hill with the whole image"""
    if kind == "cube":
        bpy.ops.mesh.primitive_cube_add(size=1, location=(x, y, 0))
        o = bpy.context.object
        for f in o.data.polygons:
            for loop, (u, v) in zip(f.loop_indices, ((0, 0), (1, 0), (1, 1), (0, 1))):
                o.data.uv_layers.active.data[loop].uv = ((f.index % 3 + u) / 3, (f.index // 3 + v) / 2)
    else:
        bpy.ops.mesh.primitive_grid_add(x_subdivisions=7, y_subdivisions=5, size=1.2, location=(x, y, 0), rotation=(0.4, 0.7, -0.3))
        o = bpy.context.object
        o.scale = (1, 1.4, 0.8)
        for v in o.data.vertices:
            v.co.z = 0.2 * math.sin(4 * v.co.x + 1) * math.cos(3 * v.co.y)
        bpy.ops.object.shade_smooth()
    o.name = name
    return o


def waves(nt, scale=0.6):
    return node(nt, "TexWave", {"Scale": scale}, wave_type="RINGS", rings_direction="SPHERICAL").outputs["Fac"]


def bent(nt):
    """The color of a normal map that leans both ways, by the place in the image"""
    at = node(nt, "SeparateXYZ", {0: node(nt, "UVMap").outputs[0]}).outputs
    lean = lambda v: node(nt, "Math", {0: node(nt, "Math", {0: v, 1: 21.0}, operation="MULTIPLY_ADD").outputs[0]}, operation="SINE").outputs[0]
    part = lambda v: node(nt, "Math", {0: lean(v), 1: 0.17, 2: 0.5}, operation="MULTIPLY_ADD").outputs[0]
    return node(nt, "CombineColor", {0: part(at[0]), 1: part(at[1]), 2: 0.95}).outputs[0]


NORMALS = {
    "none": lambda nt: None,
    "bump": lambda nt: node(nt, "Bump", {"Height": waves(nt), "Distance": 0.02}).outputs[0],
    "bump inverted": lambda nt: node(nt, "Bump", {"Height": waves(nt), "Distance": 0.04, "Strength": 0.5}, invert=True).outputs[0],
    "map": lambda nt: node(nt, "NormalMap", {"Color": bent(nt)}).outputs[0],
    "map at half": lambda nt: node(nt, "NormalMap", {"Color": bent(nt), "Strength": 0.5}, uv_map="UVMap").outputs[0],
    "bump over map": lambda nt: node(nt, "Bump", {"Height": waves(nt), "Distance": 0.01, "Normal": node(nt, "NormalMap", {"Color": bent(nt), "Strength": 0.6}).outputs[0]}).outputs[0],
}
TANGENT = {"normal_space": "TANGENT"}
WAYS = {
    "tangent": TANGENT,
    "tangent, green down": {**TANGENT, "normal_g": "NEG_Y"},
    "object": {"normal_space": "OBJECT"},
    "object, Y up": {"normal_space": "OBJECT", "normal_r": "POS_X", "normal_g": "POS_Z", "normal_b": "NEG_Y"},
}
y = 0
for kind in ("cube", "hill"):
    for way, options in WAYS.items():
        for x, (name, make) in enumerate(NORMALS.items()):
            if "," in way and name not in ("bump", "map"):
                continue
            o = shape(kind, f"{kind} {name} {way}", 2 * x, y)
            m = bpy.data.materials.new(o.name)
            o.data.materials.append(m)
            nt = m.node_tree
            to = nt.nodes["Principled BSDF"].inputs["Normal"]
            normal = make(nt)
            if normal:
                nt.links.new(normal, to)
            tex = node(nt, "TexImage", image=bpy.data.images.new(m.name, *((48, 32) if kind == "cube" else (48, 40))))
            tex.image.colorspace_settings.name = "Non-Color"
            nt.nodes.active = tex
            bpy.ops.object.bake(type="NORMAL", use_clear=True, margin=0, **options)
            nt.links.new(node(nt, "NormalMap", {"Color": tex.outputs[0], "Strength": 0.8}, space=options["normal_space"]).outputs[0], to)
        y += 2
bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-137.glb")
