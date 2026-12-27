# Curves with what comes from outside the curve nodes: joined ones, moved ones, sharp edges of their meshes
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


def points(n, c, mode="EVALUATED", **more):
    p = n("CurveToPoints", {"Curve": O(c), **more}, mode=mode)
    return stored(n, p, tangent=p.outputs["Tangent"], normal=p.outputs["Normal"], rotation=p.outputs["Rotation"])


def spline(n, kind, c, handle="AUTO", resolution=4):
    c = n("CurveSplineType", {"Curve": O(c)}, spline_type=kind)
    if kind == "BEZIER":
        c = n("CurveSetHandles", {"Curve": O(c)}, handle_type=handle)
    return n("SetSplineResolution", {"Geometry": O(c), "Resolution": resolution})


def pts(n, ps, cyc=False):
    m = n("MeshLine", {"Count": len(ps)})
    c = n("MeshToCurve", {"Mesh": O(m)})
    i = O(n("InputIndex"))
    for k, p in enumerate(ps):
        eq = n("FunctionNodeCompare", {0: i, 1: k}, data_type="INT", operation="EQUAL")
        c = n("SetPosition", {"Geometry": O(c), "Selection": O(eq), "Position": O(n("ShaderNodeCombineXYZ", {0: p[0], 1: p[1], 2: p[2]}))})
    return n("SetSplineCyclic", {"Geometry": O(c), "Cyclic": cyc})


def attrs(n, c):
    """The points' numbers kept as a number, a whole number and a switch, the curves' as well, and the points' radius"""
    i = O(n("InputIndex"))
    f = O(n("ShaderNodeMath", {0: i, 1: 0.17}, operation="MULTIPLY"))
    c = stored(n, c, f=f, i=i, b=O(n("FunctionNodeCompare", {0: i, 1: 2.5})))
    c = stored(n, c, "CURVE", cf=f, ci=i)
    return n("SetCurveRadius", {"Curve": O(c), "Radius": O(n("ShaderNodeMath", {0: f, 1: 0.2}))})




def joined(n, *cs):
    j = n("JoinGeometry")
    for c in cs:
        j.id_data.links.new(O(c), j.inputs[0])
    return j




circle = lambda n, count=5, r=0.2: n("CurvePrimitiveCircle", {"Resolution": count, "Radius": r})
poly = lambda n: mapped(n, n("CurveSpiral", {"Resolution": 5, "Rotations": 1.4}))
bezier = lambda n: spline(n, "BEZIER", poly(n), resolution=3)
two = lambda n: joined(n, poly(n), bezier(n), n("CurvePrimitiveCircle", {"Resolution": 6}))
tube = lambda n, c, profile, caps=False: n("CurveToMesh", {"Curve": O(c), "Profile Curve": O(profile), "Fill Caps": caps})

# Sharp edges: around the caps, and along a Bézier profile's corners
case("caps", lambda n: tube(n, poly(n), circle(n), True))
case("caps_line", lambda n: tube(n, poly(n), n("CurvePrimitiveLine", {"End": (0.2, 0, 0)}), True))
case("caps_loop", lambda n: tube(n, n("CurvePrimitiveCircle", {"Resolution": 6}), circle(n), True))
case("corners", lambda n: tube(n, poly(n), spline(n, "BEZIER", circle(n), "VECTOR")))
# Joined curves: their order, and what each has where only another gives it
case("joined", two)
case("joined_drawn", lambda n: points(n, two(n)))
case("joined_mesh", lambda n: tube(n, attrs(n, two(n)), circle(n)))
case("joined_length", lambda n: n("ResampleCurve", {"Curve": O(two(n)), "Mode": "Length", "Length": 0.7}))
# Automatic handles follow points that are moved
case("moved", lambda n: points(n, n("SetPosition", {"Geometry": O(bezier(n)), "Offset": O(n("InputPosition"))})))
