# Curves made into meshes, and meshes into curves
import bpy


def case(name, make):
    """An object whose geometry nodes give what make returns: n(type, {input: value or socket}, setting=...) adds a node"""
    ob = bpy.data.objects.new(name, bpy.data.curves.new(name, "CURVE"))
    bpy.context.collection.objects.link(ob)
    g = bpy.data.node_groups.new(name, "GeometryNodeTree")
    g.interface.new_socket("Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")

    def n(kind, inputs={}, **settings):
        node = g.nodes.new(kind if "Node" in kind else "GeometryNode" + kind)
        for k, v in settings.items():
            setattr(node, k, v)
        for k, v in inputs.items():
            s = node.inputs[k] if isinstance(k, int) else next(s for s in node.inputs if s.enabled and k in (s.identifier, s.name))
            if isinstance(v, bpy.types.NodeSocket):
                g.links.new(v, s)
            else:
                s.default_value = v
        return node

    g.links.new(make(n).outputs[0], g.nodes.new("NodeGroupOutput").inputs[0])
    ob.modifiers.new("GN", "NODES").node_group = g


O = lambda x: x.outputs[0]


def mapped(n, c, k=(1.3, 0.7, 2.1), amount=1.0):
    """The points moved about by sines of their index, so that nothing is in one plane"""
    i = O(n("InputIndex"))
    v = n("ShaderNodeVectorMath", {0: O(n("ShaderNodeCombineXYZ", {j: O(n("ShaderNodeMath", {0: i, 1: k[j]}, operation="MULTIPLY")) for j in range(3)}))}, operation="SINE")
    return n("SetPosition", {"Geometry": O(c), "Offset": O(n("ShaderNodeVectorMath", {0: O(v), "Scale": amount}, operation="SCALE"))})


def stored(n, c, domain="POINT", **values):
    """Values kept under names: a vector, a number, a whole number or a switch, by the kind of the socket"""
    kinds = {"VECTOR": "FLOAT_VECTOR", "VALUE": "FLOAT", "INT": "INT", "BOOLEAN": "BOOLEAN", "ROTATION": "QUATERNION"}
    for name, v in values.items():
        c = n("StoreNamedAttribute", {"Geometry": O(c), "Name": name, "Value": v}, data_type=kinds[v.type], domain=domain)
    return c


def spline(n, kind, c, handle="AUTO", resolution=4):
    c = n("CurveSplineType", {"Curve": O(c)}, spline_type=kind)
    if kind == "BEZIER":
        c = n("CurveSetHandles", {"Curve": O(c)}, handle_type=handle)
    return n("SetSplineResolution", {"Geometry": O(c), "Resolution": resolution})


def attrs(n, c):
    """The points' numbers kept as a number, a whole number and a switch, the curves' as well, and the points' radius"""
    i = O(n("InputIndex"))
    f = O(n("ShaderNodeMath", {0: i, 1: 0.17}, operation="MULTIPLY"))
    c = stored(n, c, f=f, i=i, b=O(n("FunctionNodeCompare", {0: i, 1: 2.5})))
    c = stored(n, c, "CURVE", cf=f, ci=i)
    return n("SetCurveRadius", {"Curve": O(c), "Radius": O(n("ShaderNodeMath", {0: f, 1: 0.2}))})




nth = lambda n, k: O(n("FunctionNodeCompare", {0: O(n("InputIndex")), 1: k}, data_type="INT", operation="EQUAL"))
circle = lambda n, count=5, r=0.2: n("CurvePrimitiveCircle", {"Resolution": count, "Radius": r})
poly = lambda n: mapped(n, n("CurveSpiral", {"Resolution": 5, "Rotations": 1.4}))
loop = lambda n: mapped(n, n("CurvePrimitiveCircle", {"Resolution": 6}))
tube = lambda n, c, profile=None, **more: n("CurveToMesh", {"Curve": O(c), **({"Profile Curve": O(profile)} if profile else {}), **{k.replace("_", " "): v for k, v in more.items()}})


def grid(n):
    """A bent grid with numbers on its points, edges and faces"""
    c = mapped(n, n("MeshGrid", {"Vertices X": 4, "Vertices Y": 3}), amount=0.3)
    i = O(n("InputIndex"))
    f = O(n("ShaderNodeMath", {0: i, 1: 0.17}, operation="MULTIPLY"))
    c = stored(n, c, pf=f, pi=i)
    c = stored(n, c, "EDGE", ef=f, ei=i)
    return stored(n, c, "FACE", ff=f, fi=i)


def several(n):
    c = n("MeshToCurve", {"Mesh": O(grid(n))}, mode="FACES")
    return n("SetSplineCyclic", {"Geometry": O(c), "Cyclic": nth(n, 1)})


def open_profile(n):
    return mapped(n, n("CurvePrimitiveLine", {"Start": (-0.2, 0, 0), "End": (0.2, 0.1, 0)}), amount=0.1)


MAINS = {
    "poly": poly,
    "loop": loop,
    "several": several,
    "bezier": lambda n: spline(n, "BEZIER", poly(n)),
    "bezier_loop": lambda n: spline(n, "BEZIER", loop(n), resolution=3),
    "catmull": lambda n: spline(n, "CATMULL_ROM", poly(n)),
    "nurbs": lambda n: spline(n, "NURBS", poly(n)),
}
PROFILES = {
    "none": lambda n: None,
    "circle": circle,
    "open": open_profile,
    "several": lambda n: n("Transform", {"Geometry": O(several(n)), "Scale": (0.1, 0.1, 0.1)}),
    "bezier": lambda n: spline(n, "BEZIER", circle(n), resolution=3),
}
for a, main in MAINS.items():
    for b, profile in PROFILES.items():
        case(f"{a}_by_{b}", lambda n: tube(n, attrs(n, main(n)), profile(n)))
    case(f"{a}_scale", lambda n: tube(n, attrs(n, main(n)), circle(n), Scale=O(n("ShaderNodeMath", {0: O(n("InputIndex")), 1: 0.4}, operation="MULTIPLY"))))
    case(f"{a}_tilt", lambda n: tube(n, n("SetCurveTilt", {"Curve": O(main(n)), "Tilt": O(n("InputIndex"))}), circle(n, 4)))
case("attributes", lambda n: tube(n, stored(n, poly(n), u=O(n("InputIndex")), both=O(n("InputIndex"))), stored(n, circle(n), v=O(n("InputIndex")), both=O(n("InputPosition")))))
case("one_point", lambda n: tube(n, n("ResampleCurve", {"Curve": O(poly(n)), "Count": 1}), circle(n)))
case("one_point_profile", lambda n: tube(n, poly(n), n("ResampleCurve", {"Curve": O(circle(n)), "Count": 1})))

for of, source in {"grid": grid, "line": lambda n: mapped(n, n("MeshLine", {"Count": 5}))}.items():
    case(f"edges_{of}", lambda n: n("MeshToCurve", {"Mesh": O(source(n))}))
    case(f"edges_some_{of}", lambda n: n("MeshToCurve", {"Mesh": O(source(n)), "Selection": O(n("FunctionNodeCompare", {0: O(n("InputIndex")), 1: 2.5}))}))
case("faces", lambda n: several(n))
case("faces_one", lambda n: n("MeshToCurve", {"Mesh": O(grid(n)), "Selection": nth(n, 2)}, mode="FACES"))
case("tube_edges", lambda n: n("MeshToCurve", {"Mesh": O(tube(n, poly(n), circle(n)))}))
