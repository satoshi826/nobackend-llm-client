# Whole scatter trees as scripts write them: a meadow, a street with lamps, a facade with windows, and Realize Instances' settings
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


import math

import bmesh


def mat(name):
    return bpy.data.materials.new(name)


def obj(name, make, *mats, smooth=False):
    me = bpy.data.meshes.new(name)
    bm = bmesh.new()
    make(bm)
    for f in bm.faces:
        f.smooth = smooth
    bm.to_mesh(me)
    bm.free()
    for m in mats:
        me.materials.append(m)
    return bpy.data.objects.new(name, me)


ground = obj("Ground", lambda bm: bmesh.ops.create_grid(bm, x_segments=8, y_segments=8, size=5), mat("Soil"), smooth=True)
for v in ground.data.vertices:
    v.co.z = 0.4 * math.sin(v.co.x) * math.cos(v.co.y)
blade = obj("Blade", lambda bm: bm.faces.new([bm.verts.new(c) for c in [(-0.02, 0, 0), (0.02, 0, 0), (0, 0.05, 0.4)]]), mat("Grass"))
rocks = bpy.data.collections.new("Rocks")
bpy.context.scene.collection.children.link(rocks)
for i in range(3):
    rock = obj(f"Rock.{i:03}", lambda bm: bmesh.ops.create_icosphere(bm, subdivisions=1, radius=0.1 + 0.05 * i), mat(f"Stone {i}"))
    rock.location = (20 + i, 0, 0)
    rock.scale.z = 0.6
    rocks.objects.link(rock)
for ob in [ground, blade]:
    bpy.context.collection.objects.link(ob)
info = lambda n, ob, **more: n("ObjectInfo", {"Object": ob, **more}).outputs["Geometry"]
math_ = lambda n, op, a, b: n("ShaderNodeMath", {0: a, 1: b}, operation=op)
compare = lambda n, a, b, op="GREATER_THAN", kind="FLOAT": n("FunctionNodeCompare", {"A": a, "B": b}, operation=op, data_type=kind)
part = lambda n, v, i: n("ShaderNodeSeparateXYZ", {0: v}).outputs[i]
join = lambda n, *g: n("JoinGeometry", {0: list(g)})
turn = lambda n, r, by: n("FunctionNodeRotateRotation", {0: r, 1: by}, rotation_space="LOCAL")


def meadow(n, real):
    g = info(n, ground)
    steep = compare(n, part(n, n("InputNormal").outputs[0], 2), 0.93)
    d = n("DistributePointsOnFaces", {0: g, "Density": 6.0, "Seed": 2, "Selection": steep})
    grass = n("InstanceOnPoints", {"Points": d, "Instance": info(n, blade, **{"As Instance": True}), "Rotation": turn(n, d.outputs[2], n("FunctionNodeEulerToRotation", {0: rand(n, (-0.2, -0.2, 0), (0.2, 0.2, 6.283), 1)})), "Scale": rand(n, 0.6, 1.4, 2, "FLOAT")})
    s = n("DistributePointsOnFaces", {0: g, "Distance Min": 0.8, "Density Max": 3.0, "Density Factor": 0.7, "Seed": 9}, distribute_method="POISSON")
    kept = n("DeleteGeometry", {0: s, "Selection": compare(n, part(n, n("InputPosition"), 0), 3.0)}, domain="POINT")
    stones = n("InstanceOnPoints", {"Points": kept, "Instance": n("CollectionInfo", {"Collection": rocks, "Separate Children": True, "Reset Children": True}), "Pick Instance": True, "Instance Index": rand(n, 0, 2, 3, "INT"), "Rotation": n("FunctionNodeAlignRotationToVector", {"Vector": s.outputs[1]}, axis="Z"), "Scale": rand(n, (0.5, 0.5, 0.5), (1.5, 1.5, 1), 4)})
    stones = n("TranslateInstances", {0: stones, "Translation": (0, 0, -0.03)})
    stones = stored(n, stones, {"tint": rand(n, 0, 1, 5, "FLOAT")}, "INSTANCE")
    all = join(n, g, grass, stones)
    return n("RealizeInstances", {0: all}) if real else all


case("meadow", lambda n: meadow(n, False))
case("meadow_real", lambda n: meadow(n, True))


def street(n):
    line = n("MeshLine", {"Count": 9, "Start Location": (-8, 0, 0), "Offset": (2, 0, 0)})
    side = n("Switch", {"Switch": compare(n, n("FunctionNodeIntegerMath", {0: n("InputIndex"), 1: 2}, operation="MODULO"), 0, "EQUAL", "INT"), "False": -1.5, "True": 1.5}, input_type="FLOAT")
    line = n("SetPosition", {0: line, "Offset": n("ShaderNodeCombineXYZ", {1: side})})
    pole = n("SetMaterial", {0: n("Transform", {0: n("MeshCylinder", {"Vertices": 8, "Radius": 0.05, "Depth": 3}), "Translation": (0, 0, 1.5)}), "Material": mat("Iron")})
    head = n("SetMaterial", {0: n("SetShadeSmooth", {0: n("Transform", {0: n("MeshUVSphere", {"Segments": 8, "Rings": 6, "Radius": 0.2}), "Translation": (0, 0.6, 3), "Scale": (1, 1, 0.5)})}), "Material": mat("Glow")})
    lamps = n("InstanceOnPoints", {"Points": line, "Instance": join(n, pole, head)})
    lamps = n("RotateInstances", {0: lamps, "Rotation": n("ShaderNodeCombineXYZ", {2: math_(n, "MULTIPLY", compare(n, part(n, n("InputPosition"), 1), 0.0), math.pi)}), "Local Space": True})
    return n("RealizeInstances", {0: lamps})


case("street", street)


def facade(n):
    cells = n("MeshGrid", {"Size X": 8, "Size Y": 12, "Vertices X": 5, "Vertices Y": 7})
    cells = n("Transform", {0: cells, "Translation": (0, 0, 6), "Rotation": (math.pi / 2, 0, 0)})
    points = n("MeshToPoints", {0: cells}, mode="FACES")
    frame = n("SetMaterial", {0: n("MeshCube", {"Size": (1.2, 0.15, 1.4)}), "Material": mat("Frame")})
    glass = n("SetMaterial", {0: n("Transform", {0: n("MeshCube", {"Size": (1, 0.1, 1.2)}), "Translation": (0, -0.05, 0)}), "Material": mat("Glass")})
    window = n("GeometryToInstance", {0: join(n, frame, glass)})
    blind = n("GeometryToInstance", {0: n("SetMaterial", {0: n("MeshCube", {"Size": (1, 0.05, 1)}), "Material": mat("Blind")})})
    shown = n("InstanceOnPoints", {"Points": points, "Instance": n("JoinGeometry", {0: [window, blind]}), "Pick Instance": True, "Instance Index": n("FunctionNodeRandomValue", {"Probability": 0.3, "Seed": 6}, data_type="BOOLEAN")})
    lit = stored(n, shown, {"lit": n("FunctionNodeRandomValue", {"Probability": 0.4, "Seed": 1}, data_type="BOOLEAN").outputs[0]}, "INSTANCE")
    lit = n("ScaleInstances", {0: lit, "Selection": compare(n, part(n, n("InputPosition"), 2), 10.0), "Scale": (1, 1, 0.5)})
    return n("RealizeInstances", {0: join(n, cells, lit)})


case("facade", facade)

# Scattered on what instances show
tiles = lambda n: n("InstanceOnPoints", {"Points": n("MeshGrid", {"Size X": 6, "Size Y": 6, "Vertices X": 2, "Vertices Y": 2}), "Instance": info(n, ground, **{"As Instance": True}), "Scale": rand(n, 0.1, 0.5, 2, "FLOAT")})
case("scatter_inside", lambda n: n("DistributePointsOnFaces", {0: tiles(n), "Density": 1.0}))
case("scatter_inside_disk", lambda n: n("DistributePointsOnFaces", {0: tiles(n), "Density Max": 1.0, "Distance Min": 0.5}, distribute_method="POISSON"))
case("scatter_beside", lambda n: n("DistributePointsOnFaces", {0: join(n, tiles(n), info(n, ground)), "Density": 1.0}))
case("scatter_real", lambda n: n("DistributePointsOnFaces", {0: n("RealizeInstances", {0: tiles(n)}), "Density": 1.0}))
