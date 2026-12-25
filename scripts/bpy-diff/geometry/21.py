# The nodes that change, read and sample curves, on every kind of curve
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




poly = lambda n: mapped(n, n("CurveSpiral", {"Resolution": 5, "Rotations": 1.4}))
loop = lambda n: mapped(n, n("CurvePrimitiveCircle", {"Resolution": 6}))
nth = lambda n, k: O(n("FunctionNodeCompare", {0: O(n("InputIndex")), 1: k}, data_type="INT", operation="EQUAL"))


def several(n):
    """Four curves of four points, the second closed"""
    c = n("MeshToCurve", {"Mesh": O(mapped(n, n("MeshGrid", {"Vertices X": 5, "Vertices Y": 2}), amount=0.3))}, mode="FACES")
    return n("SetSplineCyclic", {"Geometry": O(c), "Cyclic": nth(n, 1)})


def fields(n, c):
    p = n("SplineParameter")
    c = stored(n, c, factor=p.outputs["Factor"], length=p.outputs["Length"], index=p.outputs["Index"], tangent=O(n("InputTangent")), normal=O(n("InputNormal")), tilt_read=O(n("InputCurveTilt")))
    size = n("SplineLength")
    return stored(n, c, "CURVE", c_length=size.outputs[0], c_count=size.outputs[1], c_factor=p.outputs["Factor"], c_before=p.outputs["Length"], c_tangent=O(n("InputTangent")), c_normal=O(n("InputNormal")), c_cyclic=O(n("InputSplineCyclic")), all=O(n("CurveLength", {"Curve": O(c)})))


SOURCES = {
    "poly": poly,
    "loop": loop,
    "several": several,
    "bezier": lambda n: spline(n, "BEZIER", poly(n)),
    "bezier_loop": lambda n: spline(n, "BEZIER", loop(n), resolution=3),
    "vector": lambda n: spline(n, "BEZIER", loop(n), "VECTOR"),
    "align": lambda n: spline(n, "BEZIER", poly(n), "ALIGN"),
    "bezier_several": lambda n: spline(n, "BEZIER", several(n)),
    "catmull": lambda n: spline(n, "CATMULL_ROM", poly(n)),
    "catmull_loop": lambda n: spline(n, "CATMULL_ROM", loop(n)),
    "nurbs": lambda n: spline(n, "NURBS", poly(n)),
    "nurbs_loop": lambda n: spline(n, "NURBS", loop(n)),
    "nurbs_of_bezier": lambda n: spline(n, "NURBS", spline(n, "BEZIER", poly(n))),
}
tilted = lambda n, c: n("SetCurveTilt", {"Curve": O(c), "Tilt": O(n("ShaderNodeMath", {0: O(n("InputIndex")), 1: 0.3}, operation="MULTIPLY"))})
resample = lambda n, c, **more: n("ResampleCurve", {"Curve": O(c), **more})
trim = lambda n, c, start, end, **more: n("TrimCurve", {"Curve": O(c), "Start": start, "End": end}, **more)
WAYS = {
    "drawn": lambda n, c: c,
    "tilt": tilted,
    "count": lambda n, c: resample(n, c, Count=7),
    "count_1": lambda n, c: resample(n, c, Count=1),
    "count_field": lambda n, c: resample(n, c, Count=O(n("InputIndex"))),
    "length": lambda n, c: resample(n, c, Mode="Length", Length=0.7),
    "evaluated": lambda n, c: resample(n, c, Mode="Evaluated"),
    "reverse": lambda n, c: n("ReverseCurve", {"Curve": O(c), "Selection": nth(n, 0)}),
    "cut": lambda n, c: n("SubdivideCurve", {"Curve": O(c), "Cuts": 2}),
    "cut_field": lambda n, c: n("SubdivideCurve", {"Curve": O(c), "Cuts": O(n("InputIndex"))}),
    "trim": lambda n, c: trim(n, c, 0.23, 0.71),
    "trim_through": lambda n, c: trim(n, c, 0.8, 0.3),
    "trim_length": lambda n, c: trim(n, c, 0.4, 1.3, mode="LENGTH"),
    "trim_whole": lambda n, c: trim(n, c, 0, 1),
    "z_up": lambda n, c: n("SetCurveNormal", {"Curve": O(c), "Mode": "Z Up"}),
    "free": lambda n, c: n("SetCurveNormal", {"Curve": O(c), "Mode": "Free", "Normal": (0.3, 1, 0.2)}),
    "opened": lambda n, c: n("SetSplineCyclic", {"Geometry": O(c), "Cyclic": False}),
    "closed": lambda n, c: n("SetSplineCyclic", {"Geometry": O(c), "Cyclic": True}),
    "resolution": lambda n, c: n("SetSplineResolution", {"Geometry": O(c), "Resolution": 2}),
    "fillet": lambda n, c: n("FilletCurve", {"Curve": O(c), "Radius": 0.2, "Mode": "Poly", "Count": 3}),
    "fillet_limit": lambda n, c: n("FilletCurve", {"Curve": O(c), "Radius": 2, "Mode": "Poly", "Count": 2, "Limit Radius": True}),
    "fillet_smooth": lambda n, c: n("FilletCurve", {"Curve": O(c), "Radius": 0.2, "Mode": "Bézier"}),
}
# Left out: where Blender's own directions come from rounding, as points of two arcs that meet are in one place or almost,
# and handles of zeros that Blender keeps on a NURBS curve made from a Bézier one
NOISE = {"fields_nurbs_of_bezier", "fillet_nurbs_of_bezier", "fillet_catmull", "fillet_catmull_loop", "fillet_smooth_catmull"}
# Every way of changing a curve on every kind of curve, then drawn as points, so that handles and settings count too
for of, source in SOURCES.items():
    if "fields_" + of not in NOISE:
        case("fields_" + of, lambda n: fields(n, source(n)))
    for way, change in WAYS.items():
        if way == "fillet_limit":
            case(way + "_" + of, lambda n: change(n, attrs(n, source(n))))
        elif way + "_" + of not in NOISE:
            case(way + "_" + of, lambda n: points(n, change(n, attrs(n, source(n)))))
    for kind in ("POLY", "CATMULL_ROM", "NURBS", "BEZIER"):
        # A NURBS curve as a Bézier one is left out
        if kind != "BEZIER" or "nurbs" not in of:
            case(kind.lower() + "_from_" + of, lambda n: points(n, n("CurveSplineType", {"Curve": O(attrs(n, source(n)))}, spline_type=kind)))
    case("points_count_" + of, lambda n: points(n, attrs(n, source(n)), "COUNT", Count=5))
    case("points_length_" + of, lambda n: points(n, attrs(n, source(n)), "LENGTH", Length=0.4))


def sample(n, c, mode, everywhere, kind="FLOAT", value=None):
    """What is at places along other curves, on the points of a line"""
    far = O(n("ShaderNodeMath", {0: O(n("InputIndex")), 1: 0.17, 2: -0.1}, operation="MULTIPLY_ADD"))
    more = {} if everywhere else {"Curve Index": 1}
    s = n("SampleCurve", {"Curves": O(c)}, mode=mode, use_all_curves=everywhere, data_type=kind)
    for name, v in {"Value": value or O(n("InputIndex")), "Factor" if mode == "FACTOR" else "Length": far}.items():
        s.id_data.links.new(v, next(x for x in s.inputs if x.enabled and x.name == name))
    for name, v in more.items():
        s.inputs[name].default_value = v
    line = n("CurvePrimitiveLine", {"End": (0, 0, 1)})
    return stored(n, points(n, line, "COUNT", Count=9), v=s.outputs[0], at=s.outputs["Position"], along=s.outputs["Tangent"], across=s.outputs["Normal"])


for of in ("several", "bezier_several"):
    for mode in ("FACTOR", "LENGTH"):
        for everywhere in (False, True):
            case(f"sample_{of}_{mode}_{everywhere}", lambda n: sample(n, SOURCES[of](n), mode, everywhere))
case("sample_vector", lambda n: sample(n, several(n), "FACTOR", False, "FLOAT_VECTOR", O(n("InputPosition"))))
case("sample_int", lambda n: sample(n, several(n), "FACTOR", False, "INT"))
case("sample_missing", lambda n: sample(n, poly(n), "FACTOR", False))

case("ends", lambda n: stored(n, several(n), s=O(n("CurveEndpointSelection", {"Start Size": 2, "End Size": 1}))))
case("some_radius", lambda n: points(n, n("SetCurveRadius", {"Curve": O(several(n)), "Selection": nth(n, 1), "Radius": -1})))
case("some_tilt", lambda n: points(n, n("SetCurveTilt", {"Curve": O(several(n)), "Selection": nth(n, 1), "Tilt": 1})))
case("some_resolution", lambda n: points(n, n("SetSplineResolution", {"Geometry": O(spline(n, "BEZIER", several(n))), "Selection": nth(n, 1), "Resolution": 0})))
case("some_resampled", lambda n: points(n, n("ResampleCurve", {"Curve": O(attrs(n, spline(n, "BEZIER", several(n)))), "Selection": nth(n, 1), "Count": 3})))
case("some_trimmed", lambda n: points(n, n("TrimCurve", {"Curve": O(attrs(n, spline(n, "BEZIER", several(n)))), "Selection": nth(n, 1), "Start": 0.1, "End": 0.6})))
case("some_kind", lambda n: points(n, n("CurveSplineType", {"Curve": O(several(n)), "Selection": nth(n, 1)}, spline_type="CATMULL_ROM")))
case("handle_offset", lambda n: points(n, n("SetCurveHandlePositions", {"Curve": O(spline(n, "BEZIER", poly(n))), "Selection": nth(n, 1), "Offset": (0.1, 0.2, 0.3)})))
case("handle_place", lambda n: points(n, n("SetCurveHandlePositions", {"Curve": O(spline(n, "BEZIER", poly(n), "ALIGN")), "Selection": nth(n, 1), "Position": O(n("ShaderNodeCombineXYZ", {0: 3}))}, mode="RIGHT")))
case("handles_free", lambda n: points(n, n("CurveSetHandles", {"Curve": O(spline(n, "BEZIER", poly(n), "VECTOR"))}, handle_type="FREE", mode={"LEFT"})))


def handles(n, relative):
    h = n("InputCurveHandlePositions", {"Relative": relative})
    return stored(n, spline(n, "BEZIER", poly(n)), left=h.outputs[0], right=h.outputs[1], auto=O(n("CurveHandleTypeSelection", handle_type="AUTO", mode={"LEFT"})))


case("handles", lambda n: handles(n, False))
case("handles_relative", lambda n: handles(n, True))
for name, end in {"x": (1, 0, 0), "back": (-1, 0, 0), "up": (0, 0, 1), "steep": (0.00007, 0.00007, 1)}.items():
    case("line_" + name, lambda n: points(n, n("CurvePrimitiveLine", {"End": end})))
corners = lambda n, *ps: n("CurvePrimitiveQuadrilateral", {f"Point {i + 1}": p for i, p in enumerate(ps)}, mode="POINTS")
opened = lambda n, c: n("SetSplineCyclic", {"Geometry": O(c), "Cyclic": False})
case("there_and_back", lambda n: points(n, corners(n, (0, 0, 0), (1, 0, 0.2), (0, 0, 0), (0, 1, 1))))
case("twice", lambda n: points(n, corners(n, (0, 0, 0), (1, 0, 0.2), (1, 0, 0.2), (0, 1, 1))))
case("twice_open", lambda n: points(n, opened(n, corners(n, (0, 0, 0), (0, 0, 0), (1, 0, 0.2), (0, 1, 1)))))
case("one_place", lambda n: points(n, opened(n, corners(n, *[(1, 0, 0)] * 4))))
