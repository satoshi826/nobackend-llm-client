# Objects and collections of the scene as instances, and what the nodes that change geometry do inside instances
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


import bmesh
from mathutils import Euler, Matrix

MATS = [bpy.data.materials.new(x) for x in ["Red", "Green", "Blue"]]


def thing(name, make, place, turn, size, mats=(), smooth=False):
    me = bpy.data.meshes.new(name)
    bm = bmesh.new()
    make(bm)
    for i, f in enumerate(bm.faces):
        f.smooth = smooth
        f.material_index = i % max(1, len(mats))
    bm.to_mesh(me)
    bm.free()
    for m in mats:
        me.materials.append(m)
    ob = bpy.data.objects.new(name, me)
    ob.location, ob.rotation_euler, ob.scale = place, turn, size
    return ob


box = thing("Box", lambda bm: bmesh.ops.create_cube(bm, size=1), (1, 2, 3), (0.3, 0.2, 1), (1, 2, 0.5), MATS[:2])
cone = thing("Cone", lambda bm: bmesh.ops.create_cone(bm, segments=5, radius1=1, radius2=0, depth=2), (-1, 0.5, 0), (0, 0, 0.7), (0.5, 0.5, 1.5), MATS[2:], True)
tile = thing("Tile", lambda bm: bmesh.ops.create_grid(bm, x_segments=2, y_segments=1, size=0.5), (0, -2, 1), (1.2, 0, 0), (-1, 1, 1))
for ob in [box, cone, tile]:
    bpy.context.collection.objects.link(ob)
parts, deeper = bpy.data.collections.new("Parts"), bpy.data.collections.new("Deeper")
bpy.context.scene.collection.children.link(parts)
parts.children.link(deeper)
parts.objects.link(box)
parts.objects.link(cone)
deeper.objects.link(tile)

# Names in Blender's order, which is not that of their letters
order = bpy.data.collections.new("Order")
bpy.context.scene.collection.children.link(order)
for i, name in enumerate(["item10", "Item3", "item2", "Zed", "a_1", "a.1", "a 1", "a1", "aB", "ac2", "a01", "a-1", "rock.002", "rock.001", "rock"]):
    order.objects.link(thing(name, lambda bm: bm.verts.new((0, 0, 0)), (i, 0, 0), (0, 0, 0), (1, 1, 1)))


def moved(name, make):
    """The object with the modifier stands somewhere too"""
    ob = case(name, make)
    ob.location, ob.rotation_euler, ob.scale = (2, 1, -1), (0.4, 0, 0.9), (1.5, 1, 0.8)


def real(n, c):
    return n("RealizeInstances", {0: c})


def info(n, ob, out="Geometry", space="ORIGINAL", **more):
    return n("ObjectInfo", {"Object": ob, **more}, transform_space=space).outputs[out]


for space in ["ORIGINAL", "RELATIVE"]:
    for ob in [box, tile]:
        w = f"{space}_{ob.name}"
        moved("object_" + w, lambda n: info(n, ob, space=space))
        moved("object_instance_" + w, lambda n: info(n, ob, space=space, **{"As Instance": True}))
        moved("object_values_" + w, lambda n: stored(n, n("Points", {"Count": 1}), {o: info(n, ob, o, space) for o in ["Transform", "Location", "Rotation", "Scale"]}))
    for separate in [False, True]:
        for reset in [False, True]:
            w = f"{space}_{'separate' if separate else 'whole'}{'_reset' if reset else ''}"
            col = lambda n: n("CollectionInfo", {"Collection": parts, "Separate Children": separate, "Reset Children": reset}, transform_space=space)
            moved("collection_" + w, col)
            moved("collection_real_" + w, lambda n: real(n, col(n)))
moved("collection_order", lambda n: n("CollectionInfo", {"Collection": order, "Separate Children": True}))
moved("no_object", lambda n: n("JoinGeometry", {0: [n("ObjectInfo").outputs["Geometry"], n("CollectionInfo"), n("MeshLine", {"Count": 2})]}))


def grid(n, x, y, size=1):
    return n("MeshGrid", {"Size X": size, "Size Y": size, "Vertices X": x, "Vertices Y": y})


def some(n, seed, p=0.5):
    return n("FunctionNodeRandomValue", {"Probability": p, "Seed": seed}, data_type="BOOLEAN")


picks = lambda n: n("CollectionInfo", {"Collection": parts, "Separate Children": True, "Reset Children": True})
scatter = lambda n, what, **more: n("InstanceOnPoints", {"Points": grid(n, 3, 3, 9), "Instance": what, "Rotation": rand(n, (0, 0, 0), (0, 0, 6), 4), "Scale": rand(n, 0.5, 1.5, 5, "FLOAT"), **more})
moved("scatter_object", lambda n: scatter(n, info(n, box)))
moved("scatter_object_instance", lambda n: scatter(n, info(n, box, **{"As Instance": True})))
moved("scatter_picked", lambda n: scatter(n, picks(n), **{"Pick Instance": True, "Instance Index": rand(n, 0, 2, 6, "INT")}))
moved("scatter_picked_real", lambda n: real(n, scatter(n, picks(n), **{"Pick Instance": True})))
moved("scatter_whole", lambda n: real(n, scatter(n, n("CollectionInfo", {"Collection": parts}))))

# Materials: of all faces, of some, after a join, and inside instances
mat = lambda n, c, m, **more: n("SetMaterial", {0: c, "Material": MATS[m] if m is not None else None, **more})
both = lambda n: n("JoinGeometry", {0: [info(n, box), info(n, cone), info(n, tile), grid(n, 3, 3)]})
moved("materials_joined", both)
moved("materials_joined_back", lambda n: n("JoinGeometry", {0: [grid(n, 3, 3), info(n, tile), info(n, cone), info(n, box)]}))
moved("material_all", lambda n: mat(n, both(n), 1))
moved("material_some", lambda n: mat(n, both(n), 1, Selection=some(n, 3)))
moved("material_none", lambda n: mat(n, both(n), 1, Selection=False))
moved("material_empty", lambda n: mat(n, both(n), None, Selection=some(n, 3)))
moved("material_twice", lambda n: mat(n, mat(n, grid(n, 4, 4), 0), 2, Selection=some(n, 3)))
moved("material_joined", lambda n: n("JoinGeometry", {0: [mat(n, grid(n, 2, 2), 0), mat(n, grid(n, 3, 2), 1), grid(n, 2, 3), mat(n, grid(n, 3, 3), 0)]}))
moved("material_index", lambda n: stored(n, both(n), {"slot": n("InputMaterialIndex")}, "FACE"))
moved("material_inside", lambda n: mat(n, scatter(n, info(n, box, **{"As Instance": True})), 2, Selection=some(n, 3)))
moved("material_inside_picked", lambda n: mat(n, scatter(n, picks(n), **{"Pick Instance": True}), 2))
moved("material_inside_whole", lambda n: mat(n, n("CollectionInfo", {"Collection": parts}), 2))

smooth = lambda n, c, **more: n("SetShadeSmooth", {0: c, **more})
moved("smooth_all", lambda n: smooth(n, both(n)))
moved("flat_all", lambda n: smooth(n, both(n), **{"Shade Smooth": False}))
moved("smooth_some", lambda n: smooth(n, both(n), Selection=some(n, 3)))
moved("smooth_by", lambda n: smooth(n, both(n), **{"Shade Smooth": some(n, 3), "Selection": some(n, 4)}))
for value in [True, False]:
    moved(f"smooth_edges_{value}", lambda n: n("SetShadeSmooth", {0: both(n), "Selection": some(n, 3), "Shade Smooth": value}, domain="EDGE"))
moved("smooth_inside", lambda n: smooth(n, scatter(n, picks(n))))
moved("smooth_read", lambda n: stored(n, both(n), {"smooth": n("InputShadeSmooth")}, "FACE"))

# The other nodes, inside instances and beside them
mixed = lambda n: n("JoinGeometry", {0: [grid(n, 3, 2), scatter(n, n("JoinGeometry", {0: [grid(n, 2, 3), n("Points", {"Count": 3, "Position": rand(n, (0, 0, 0), (1, 1, 1), 7)})]})), n("Points", {"Count": 4, "Position": rand(n, (0, 0, 0), (1, 1, 1), 8)}), n("CurvePrimitiveCircle", {"Resolution": 6})]})
moved("mixed_position", lambda n: n("SetPosition", {0: mixed(n), "Selection": some(n, 3, 0.7), "Offset": rand(n, (0, 0, 0), (1, 1, 1), 9)}))
moved("mixed_place", lambda n: n("SetPosition", {0: mixed(n), "Position": rand(n, (0, 0, 0), (1, 1, 1), 9), "Offset": (0, 0, 1)}))
moved("mixed_id", lambda n: n("SetID", {0: mixed(n), "Selection": some(n, 3, 0.7), "ID": rand(n, 0, 99, 9, "INT")}))
moved("mixed_radius", lambda n: n("SetPointRadius", {0: mixed(n), "Radius": rand(n, 0, 1, 9, "FLOAT")}))
moved("mixed_to_points", lambda n: n("MeshToPoints", {0: mixed(n)}))
moved("mixed_to_vertices", lambda n: n("PointsToVertices", {0: mixed(n)}))
moved("mixed_instances", lambda n: real(n, n("InstanceOnPoints", {0: mixed(n), "Instance": grid(n, 2, 2, 0.1)})))
moved("mixed_moved", lambda n: n("Transform", {0: mixed(n), "Translation": (1, 2, 3), "Rotation": (0.1, 0.2, 0.3)}))
moved("mixed_as_instance", lambda n: n("GeometryToInstance", {0: [mixed(n), grid(n, 2, 2), info(n, box, **{"As Instance": True})]}))
for d in ["POINT", "EDGE", "FACE", "CORNER", "CURVE", "INSTANCE"]:
    moved("mixed_store_" + d, lambda n: n("StoreNamedAttribute", {0: mixed(n), "Name": "x", "Value": rand(n, 0, 1, 9, "FLOAT")}, domain=d))
    if d != "CORNER":
        for out in [0, 1]:
            moved(f"mixed_separate_{d}_{out}", lambda n: n("SeparateGeometry", {0: mixed(n), "Selection": some(n, 13)}, domain=d).outputs[out])
        moved("mixed_delete_" + d, lambda n: n("DeleteGeometry", {0: mixed(n), "Selection": some(n, 13)}, domain=d))
for part in ["Mesh", "Curve", "Point Cloud", "Instances"]:
    moved("mixed_only_" + part, lambda n: n("SeparateComponents", {0: mixed(n)}).outputs[part])


def sizes(n):
    out = {}
    for kind, names in {"MESH": ["Point Count", "Edge Count", "Face Count", "Face Corner Count"], "POINTCLOUD": ["Point Count"], "CURVE": ["Point Count", "Spline Count"], "INSTANCES": ["Instance Count"]}.items():
        for name in names:
            out[f"{kind} {name}"] = n("AttributeDomainSize", {0: mixed(n)}, component=kind).outputs[name]
            out[f"none {kind} {name}"] = n("AttributeDomainSize", component=kind).outputs[name]
    return stored(n, n("Points", {"Count": 1}), out)


moved("sizes", sizes)
moved("numbers_by_math", lambda n: n("Transform", {0: n("MeshGrid", {"Vertices X": 2, "Vertices Y": 2, "Size Y": n("ShaderNodeMath", {0: 1.5, 1: 2.0}, operation="MULTIPLY")}), "Scale": n("ShaderNodeVectorMath", {0: (1, 2, 3), 1: (0, 0, 5)})}))
moved("switch_by_math", lambda n: n("Switch", {"Switch": n("FunctionNodeCompare", {"A": n("ShaderNodeMath", {0: 1.5, 1: 2.0}, operation="MULTIPLY"), "B": 2.0}), "False": grid(n, 2, 2), "True": grid(n, 3, 3)}, input_type="GEOMETRY"))
moved("switch_geometry", lambda n: n("Switch", {"Switch": True, "False": grid(n, 2, 2), "True": grid(n, 3, 3)}, input_type="GEOMETRY"))
moved("switch_material", lambda n: n("SetMaterial", {0: grid(n, 2, 2), "Material": n("Switch", {"Switch": True, "False": MATS[0], "True": MATS[1]}, input_type="MATERIAL")}))
moved("switch_object", lambda n: n("ObjectInfo", {"Object": n("Switch", {"Switch": True, "False": tile, "True": box}, input_type="OBJECT")}).outputs["Geometry"])
