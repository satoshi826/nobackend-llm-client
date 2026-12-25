# Points scattered on faces: how many, where, their ids and attributes, by chance and with a distance between them
import bpy


def case(name, make, data=None):
    """An object whose geometry nodes give what make returns: n(type, {input: value or socket}, setting=...) adds a node"""
    ob = bpy.data.objects.new(name, data or bpy.data.curves.new(name, "CURVE"))
    bpy.context.collection.objects.link(ob)
    g = bpy.data.node_groups.new(name, "GeometryNodeTree")
    g.interface.new_socket("Geometry", in_out="INPUT", socket_type="NodeSocketGeometry")
    g.interface.new_socket("Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")

    def n(kind, inputs={}, **settings):
        node = g.nodes.new(kind if "Node" in kind else "GeometryNode" + kind)
        for k, v in settings.items():
            setattr(node, k, v)
        for k, v in inputs.items():
            s = node.inputs[k] if isinstance(k, int) else next(s for s in node.inputs if s.enabled and k in (s.identifier, s.name))
            for x in v if isinstance(v, list) else [v]:
                if isinstance(x, bpy.types.Node):
                    x = x.outputs[0]
                if isinstance(x, bpy.types.NodeSocket):
                    g.links.new(x, s)
                else:
                    s.default_value = x
        return node

    out = make(n)
    g.links.new(out if isinstance(out, bpy.types.NodeSocket) else out.outputs[0], n("NodeGroupOutput").inputs[0])
    ob.modifiers.new("GN", "NODES").node_group = g
    return ob


KINDS = {"VECTOR": "FLOAT_VECTOR", "VALUE": "FLOAT", "INT": "INT", "BOOLEAN": "BOOLEAN", "ROTATION": "QUATERNION", "MATRIX": "FLOAT4X4", "RGBA": "FLOAT_COLOR"}


def stored(n, c, values, domain="POINT"):
    """Values kept under names, each of the type of its socket"""
    for name, v in values.items():
        v = v if isinstance(v, bpy.types.NodeSocket) else v.outputs[0]
        c = n("StoreNamedAttribute", {"Geometry": c, "Name": name, "Value": v}, data_type=KINDS[v.type], domain=domain)
    return c


def rand(n, a, b, seed=0, kind="FLOAT_VECTOR"):
    return n("FunctionNodeRandomValue", {"Min": a, "Max": b, "Seed": seed}, data_type=kind).outputs[0]


import random

random.seed(3)
me = bpy.data.meshes.new("Terrain")
co = [(x + random.uniform(-0.2, 0.2), y + random.uniform(-0.2, 0.2), random.uniform(-0.5, 0.5)) for x in range(5) for y in range(5)]
co += [(8 + 1.5 * x, y, 0.2 * x * y) for x, y in [(1, 0), (2, 1), (1.6, 2), (0.3, 2.2), (0, 1)]]
faces = [(x * 5 + y, x * 5 + y + 5, x * 5 + y + 6, x * 5 + y + 1) for x in range(4) for y in range(4)]
me.from_pydata(co, [], faces[:9] + [f[:3] for f in faces[9:]] + [(25, 26, 27, 28, 29)])
for i, f in enumerate(me.polygons):
    f.use_smooth = i % 2 == 0


terrain = bpy.data.objects.new("Terrain", me)
bpy.context.collection.objects.link(terrain)


def spread(name, make):
    """The points a node makes of the terrain, with its normals and rotations kept"""
    def all(n):
        d = make(n, n("ObjectInfo", {"Object": terrain}).outputs["Geometry"])
        return stored(n, d, {"normal": d.outputs[1], "turn": d.outputs[2]})
    case(name, all)


dist = lambda n, g, **more: n("DistributePointsOnFaces", {0: g, **more})
for seed in [0, 1, -3, 99999]:
    spread(f"seed_{seed}", lambda n, g: dist(n, g, Density=4.0, Seed=seed))
spread("many", lambda n, g: dist(n, g, Density=60.0, Seed=5))
spread("few", lambda n, g: dist(n, g, Density=0.7, Seed=5))
spread("legacy", lambda n, g: n("DistributePointsOnFaces", {0: g, "Density": 4.0}, use_legacy_normal=True))
smooth = lambda n, g, on: n("SetShadeSmooth", {0: g, "Shade Smooth": on})
spread("all_smooth", lambda n, g: dist(n, smooth(n, g, True), Density=4.0))
spread("all_flat", lambda n, g: dist(n, smooth(n, g, False), Density=4.0))

# Attributes of every type and domain, and how many points a density that differs from corner to corner gives
def colored(n, g):
    make = {"VALUE": rand(n, -1, 1, 1, "FLOAT"), "INT": rand(n, -9, 9, 2, "INT"), "BOOLEAN": n("FunctionNodeRandomValue", {"Seed": 3}, data_type="BOOLEAN").outputs[0], "VECTOR": rand(n, (-1, -1, -1), (1, 1, 1), 4), "ROTATION": n("FunctionNodeEulerToRotation", {0: rand(n, (-3, -3, -3), (3, 3, 3), 5)}).outputs[0]}
    for d in ["POINT", "EDGE", "FACE", "CORNER"]:
        g = stored(n, g, {f"{d}_{k}": v for k, v in make.items()}, d)
        for t in ["FLOAT_COLOR", "BYTE_COLOR", "FLOAT2", "INT8"]:
            g = n("StoreNamedAttribute", {0: g, "Name": f"{d}_{t}", "Value": rand(n, 0, 5, 6, "INT") if t == "INT8" else rand(n, (0, 0, 0), (1, 1, 1), 7)}, data_type=t, domain=d)
    return g


spread("attributes", lambda n, g: dist(n, colored(n, g), Density=3.0))
some = lambda n, seed, p=0.5: n("FunctionNodeRandomValue", {"Probability": p, "Seed": seed}, data_type="BOOLEAN")
spread("selection", lambda n, g: dist(n, g, Density=9.0, Selection=some(n, 3)))
spread("density_field", lambda n, g: dist(n, g, Density=rand(n, 0, 20, 4, "FLOAT")))
spread("density_negative", lambda n, g: dist(n, g, Density=rand(n, -20, 20, 4, "FLOAT")))
spread("density_position", lambda n, g: dist(n, g, Density=n("ShaderNodeSeparateXYZ", {0: n("InputPosition")})))
spread("density_index", lambda n, g: dist(n, g, Density=n("InputIndex")))
spread("density_stored", lambda n, g: dist(n, n("StoreNamedAttribute", {0: g, "Name": "d", "Value": rand(n, 0, 20, 4, "FLOAT")}, domain="FACE"), Density=n("InputNamedAttribute", {0: "d"})))
spread("selection_field", lambda n, g: dist(n, g, Density=9.0, Selection=n("FunctionNodeCompare", {0: n("ShaderNodeSeparateXYZ", {0: n("InputPosition")}), 1: 1.5})))

# With a distance between them
disk = lambda n, g, **more: n("DistributePointsOnFaces", {0: g, **more}, distribute_method="POISSON")
for seed in [0, 1, -3]:
    spread(f"disk_{seed}", lambda n, g: disk(n, g, Seed=seed, **{"Distance Min": 0.3, "Density Max": 30.0}))
spread("disk_none", lambda n, g: disk(n, g, **{"Density Max": 6.0}))
spread("disk_far", lambda n, g: disk(n, g, **{"Distance Min": 1.2, "Density Max": 60.0}))
spread("disk_half", lambda n, g: disk(n, g, **{"Distance Min": 0.2, "Density Max": 30.0, "Density Factor": 0.5}))
spread("disk_half_none", lambda n, g: disk(n, g, **{"Density Max": 6.0, "Density Factor": 0.5}))
spread("disk_field", lambda n, g: disk(n, g, **{"Distance Min": 0.2, "Density Max": 30.0, "Density Factor": rand(n, -0.5, 1.5, 4, "FLOAT")}))
spread("disk_selection", lambda n, g: disk(n, g, **{"Distance Min": 0.2, "Density Max": 30.0, "Selection": some(n, 3)}))
