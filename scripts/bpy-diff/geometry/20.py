# The nodes that make a curve from nothing, with their settings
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


case("line", lambda n: n("CurvePrimitiveLine", {"Start": (1, 2, 3), "End": (-1, 0.5, 2)}))
case("line_direction", lambda n: n("CurvePrimitiveLine", {"Start": (1, 2, 3), "Direction": (1, 2, -2), "Length": 4.5}, mode="DIRECTION"))
case("line_no_direction", lambda n: n("CurvePrimitiveLine", {"Start": (1, 2, 3), "Direction": (0, 0, 0), "Length": 4.5}, mode="DIRECTION"))
case("circle", lambda n: n("CurvePrimitiveCircle", {"Resolution": 11, "Radius": 1.7}))
case("circle_points", lambda n: n("CurvePrimitiveCircle", {"Resolution": 9, "Point 1": (-1, 0.2, 0.3), "Point 2": (0.4, 1, 1), "Point 3": (1.5, 0, -0.5)}, mode="POINTS"))
case("circle_in_line", lambda n: n("CurvePrimitiveCircle", {"Resolution": 5, "Point 1": (-1, 0, 0), "Point 2": (0, 0, 0), "Point 3": (1, 0, 0)}, mode="POINTS"))
case("circle_small", lambda n: n("CurvePrimitiveCircle", {"Resolution": 2}))
case("rectangle", lambda n: n("CurvePrimitiveQuadrilateral", {"Width": 3, "Height": 1.5}))
case("parallelogram", lambda n: n("CurvePrimitiveQuadrilateral", {"Width": 3, "Height": 1.5, "Offset": 0.7}, mode="PARALLELOGRAM"))
case("trapezoid", lambda n: n("CurvePrimitiveQuadrilateral", {"Bottom Width": 3, "Height": 1.5, "Top Width": 1.1, "Offset": 0.7}, mode="TRAPEZOID"))
case("kite", lambda n: n("CurvePrimitiveQuadrilateral", {"Width": 3, "Bottom Height": 1.5, "Top Height": 0.7}, mode="KITE"))
case("four_points", lambda n: n("CurvePrimitiveQuadrilateral", {"Point 1": (0, 0, 1), "Point 2": (2, 0, 1), "Point 3": (2, 2, 3), "Point 4": (0, 1, 1)}, mode="POINTS"))
case("spiral", lambda n: n("CurveSpiral", {"Resolution": 9, "Rotations": 2.3, "Start Radius": 0.5, "End Radius": 1.7, "Height": 2.2}))
case("spiral_reverse", lambda n: n("CurveSpiral", {"Resolution": 7, "Rotations": 1.25, "Start Radius": 1.5, "End Radius": 0.7, "Height": -1, "Reverse": True}))
case("star", lambda n: n("CurveStar", {"Points": 5, "Inner Radius": 0.6, "Outer Radius": 1.4, "Twist": 0.3}))


def star_radius(n):
    star = n("CurveStar", {"Points": 4})
    return n("SetCurveRadius", {"Curve": star.outputs[0], "Selection": star.outputs["Outer Points"], "Radius": 0.25})


case("star_selection", star_radius)
case("arc", lambda n: n("CurveArc", {"Resolution": 7, "Radius": 1.5, "Start Angle": 0.4, "Sweep Angle": 2.5}))
case("arc_center", lambda n: n("CurveArc", {"Resolution": 7, "Radius": 1.5, "Start Angle": 0.4, "Sweep Angle": 2.5, "Connect Center": True}))
case("arc_invert", lambda n: n("CurveArc", {"Resolution": 7, "Radius": 1.5, "Start Angle": 0.4, "Sweep Angle": 2.5, "Invert Arc": True}))
case("arc_invert_center", lambda n: n("CurveArc", {"Resolution": 6, "Sweep Angle": -1.2, "Connect Center": True, "Invert Arc": True}))
case("arc_round", lambda n: n("CurveArc", {"Resolution": 5, "Sweep Angle": 6.283185307}))
case("arc_points", lambda n: n("CurveArc", {"Resolution": 7, "Start": (-1, 0.2, 0.3), "Middle": (0.4, 1, 1), "End": (1.5, 0, -0.5)}, mode="POINTS"))
case("arc_points_center", lambda n: n("CurveArc", {"Resolution": 6, "Start": (-1, 0, 0), "Middle": (0, 1, 0), "End": (0.5, 0, 0), "Offset Angle": 0.4, "Connect Center": True}, mode="POINTS"))
case("arc_points_invert", lambda n: n("CurveArc", {"Resolution": 6, "Start": (-1, 0, 0), "Middle": (0, 1, 0), "End": (0.5, 0, 0), "Offset Angle": 0.4, "Invert Arc": True}, mode="POINTS"))
case("arc_points_line", lambda n: n("CurveArc", {"Resolution": 4, "Start": (-1, 0, 0), "Middle": (0, 0, 0), "End": (0.5, 0, 0)}, mode="POINTS"))
case("segment", lambda n: n("CurvePrimitiveBezierSegment", {"Resolution": 5, "Start": (-1, 0, 0), "Start Handle": (-0.5, 1, 0.3), "End Handle": (0.2, 0, 1), "End": (1, 0.3, 0)}))
case("segment_offset", lambda n: n("CurvePrimitiveBezierSegment", {"Resolution": 5, "Start": (-1, 0, 0), "Start Handle": (-0.5, 1, 0.3), "End Handle": (0.2, 0, 1), "End": (1, 0.3, 0)}, mode="OFFSET"))
case("quadratic", lambda n: n("CurveQuadraticBezier", {"Resolution": 6, "Start": (-1, 0, 0), "Middle": (-0.5, 1, 0.3), "End": (1, 0.3, 0)}))
