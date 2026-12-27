# Curve nodes on instances: each changes what the instances show, as it changes a curve given to it straight
import bpy


def case(name, node, settings=(), inputs=(), source="GeometryNodeCurvePrimitiveCircle"):
    """A curve (or a grid, for Mesh to Curve) as three instances, through one node, then made real"""
    ob = bpy.data.objects.new(name, bpy.data.curves.new(name, "CURVE"))
    bpy.context.collection.objects.link(ob)
    g = bpy.data.node_groups.new(name, "GeometryNodeTree")
    g.interface.new_socket("Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")
    out = g.nodes.new("NodeGroupOutput")
    made, points, inst, n, real = [g.nodes.new(t) for t in (source, "GeometryNodeMeshLine", "GeometryNodeInstanceOnPoints", node, "GeometryNodeRealizeInstances")]
    points.inputs["Count"].default_value = 3
    points.inputs["Offset"].default_value = (3, 0, 0)
    if source == "GeometryNodeCurvePrimitiveCircle":
        made.inputs["Resolution"].default_value = 6
    for k, v in settings:
        setattr(n, k, v)
    for k, v in inputs:
        n.inputs[k].default_value = v
    g.links.new(points.outputs[0], inst.inputs["Points"])
    g.links.new(made.outputs[0], inst.inputs["Instance"])
    g.links.new(inst.outputs[0], n.inputs[0])
    g.links.new(n.outputs[0], real.inputs[0])
    g.links.new(real.outputs[0], out.inputs[0])
    ob.modifiers.new("Nodes", "NODES").node_group = g


case("resample", "GeometryNodeResampleCurve", inputs=(("Count", 5),))
case("subdivide", "GeometryNodeSubdivideCurve", inputs=(("Cuts", 2),))
case("reverse", "GeometryNodeReverseCurve")
case("trim", "GeometryNodeTrimCurve", inputs=(("End", 0.5),))
case("fillet", "GeometryNodeFilletCurve", inputs=(("Radius", 0.2),))
case("type", "GeometryNodeCurveSplineType", settings=(("spline_type", "BEZIER"),))
case("radius", "GeometryNodeSetCurveRadius", inputs=(("Radius", 0.3),))
case("tilt", "GeometryNodeSetCurveTilt", inputs=(("Tilt", 0.4),))
case("cyclic", "GeometryNodeSetSplineCyclic", inputs=(("Cyclic", False),))
case("resolution", "GeometryNodeSetSplineResolution", inputs=(("Resolution", 3),))
case("to_mesh", "GeometryNodeCurveToMesh")
case("from_mesh", "GeometryNodeMeshToCurve", source="GeometryNodeMeshGrid")
