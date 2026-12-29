# Refreshes src/lib/bpy/rna.json from Blender: the names it has, so that bpy can tell a name it does not support from
# one Blender does not have either. Run: Blender -b --factory-startup --python scripts/bpy-diff/rna.py
import json
import os
import re

import bmesh
import bpy

# The types a script reaches in bpy, and those they inherit from. A type here that bpy has no table for costs a few
# bytes and nothing else; one bpy has and this lacks fails src/lib/bpy/rna.test.ts
TYPES = """ID Object Mesh Material Curve TextCurve Camera Light PointLight SunLight SpotLight AreaLight World Texture BlendTexture CloudsTexture DistortedNoiseTexture ImageTexture MagicTexture MarbleTexture MusgraveTexture NoiseTexture StucciTexture VoronoiTexture WoodTexture Collection Scene
TextBox TextCharacterFormat BlendDataFonts
Image PackedFile ColorManagedInputColorspaceSettings
Action AnimData AnimDataDrivers NlaTracks NlaTrack NlaStrips NlaStrip ActionSlot ActionLayer ActionStrip ActionKeyframeStrip ActionChannelbag ActionSlots ActionLayers
ActionStrips ActionChannelbags ActionChannelbagFCurves FCurve FCurveKeyframePoints FCurveModifiers FModifier FModifierCycles FModifierNoise FModifierGenerator FModifierFunctionGenerator FModifierLimits FModifierStepped FModifierEnvelope FModifierEnvelopeControlPoints FModifierEnvelopeControlPoint FModifierSmooth Keyframe Preferences PreferencesEdit
BlendDataNodeTrees NodeTreeInterface NodeTreeInterfaceItem NodeTreeInterfaceSocket NodeTreeInterfaceSocketFloat NodeTreeInterfaceSocketColor NodeTreeInterfaceSocketVector NodeTreeInterfaceSocketInt NodeTreeInterfaceSocketBool NodeTreeInterfaceSocketString NodeTreeInterfaceSocketMenu NodeTreeInterfaceSocketShader NodeTreeInterfaceSocketGeometry NodeTreeInterfaceSocketObject NodeTreeInterfaceSocketRotation NodeTreeInterfacePanel
ActionGroup Armature Bone EditBone Pose PoseBone ArmatureBones ArmatureEditBones Lattice MetaBall MetaElement MetaBallElements BlendDataMetaBalls VectorFont NodeTree
MaterialSlot MeshVertex MeshEdge MeshPolygon MeshLoop MeshUVLoopLayer MeshUVLoop MeshSkinVertexLayer MeshSkinVertex MeshLoopTriangle MeshNormalValue Float2AttributeValue Attribute FloatAttribute FloatAttributeValue
ByteColorAttribute FloatColorAttribute FloatColorAttributeValue ByteColorAttributeValue VertexGroup VertexGroupElement Key ShapeKey ShapeKeyPoint
ShaderNodeTree GeometryNodeTree Node NodeInternal ShaderNode NodeReroute NodeFrame NodeGroupInput NodeGroupOutput NodeSocket NodeLink ColorRamp ColorRampElement CurveMapping CurveMap CurveMapPoint
Spline BezierSplinePoint SplinePoint RenderSettings UnitSettings ToolSettings View3DCursor ViewLayer Depsgraph Modifier NodesModifier
BlendData Context
BlendDataObjects BlendDataMeshes BlendDataCurves BlendDataMaterials BlendDataCameras BlendDataLights BlendDataWorlds
BlendDataCollections BlendDataScenes BlendDataImages BlendDataTextures BlendDataActions BlendDataArmatures
MeshVertices MeshEdges MeshPolygons MeshLoops UVLoopLayers IDMaterials ObjectModifiers AttributeGroupMesh VertexGroups
CollectionObjects CollectionChildren SceneObjects LayerObjects Nodes NodeLinks ColorRampElements CurveMapPoints CurveSplines
SplineBezierPoints SplinePoints ObjectConstraints PoseBoneConstraints Constraint KinematicConstraint CopyLocationConstraint CopyRotationConstraint CopyScaleConstraint
CopyTransformsConstraint LimitLocationConstraint LimitRotationConstraint LimitScaleConstraint DampedTrackConstraint TrackToConstraint LockedTrackConstraint StretchToConstraint
ChildOfConstraint FollowPathConstraint FloorConstraint LimitDistanceConstraint MaintainVolumeConstraint PivotConstraint ShrinkwrapConstraint TransformConstraint ClampToConstraint SplineIKConstraint ArmatureConstraint ArmatureConstraintTargets ConstraintTarget ConstraintTargetBone
ActionConstraint LatticePoint BlendDataLattices Driver ChannelDriverVariables DriverVariable DriverTarget LayerCollection BakeSettings CyclesRenderSettings CameraDOFSettings""".split()
# The modules of operators a script that makes things calls: a wrong name in the others is said to be unsupported
OPS = "armature constraint curve export_scene font import_scene material mball mesh nla object pose transform uv wm".split()


def own(cls):
    rna = cls.bl_rna
    names = {p.identifier for p in rna.properties} | {f.identifier for f in rna.functions} | {n for n in dir(cls) if not n.startswith("_")}
    return names - {"rna_type", "bl_rna", "bl_rna_get_subclass", "bl_rna_get_subclass_py"}


def words(names):
    return " ".join(sorted(names))


types = {}
for name in TYPES:
    cls = type(bpy.context.scene.cycles) if name == "CyclesRenderSettings" else getattr(bpy.types, name)
    names = own(cls)
    if name == "Context":
        names |= {n for n in dir(bpy.context) if not n.startswith("_")}
    base = next((b.__name__ for b in cls.__mro__[1:] if b.__name__ in TYPES), None)
    if base:
        names -= own(getattr(bpy.types, base))
    elif name != "ID":
        names -= set(dir(bpy.types.bpy_struct))
        base = "bpy_struct"
    types[name] = [base or "", words(names)]

bm = bmesh.new()
bm.faces.new([bm.verts.new((x, y, 0)) for x, y in ((0, 0), (1, 0), (1, 1))])
bm.faces.ensure_lookup_table()
face = bm.faces[0]
for name, o in {"BMesh": bm, "BMVert": face.verts[0], "BMEdge": face.edges[0], "BMFace": face, "BMLoop": face.loops[0], "BMVertSeq": bm.verts, "BMEdgeSeq": bm.edges, "BMFaceSeq": bm.faces, "BMLoopSeq": bm.faces.layers and bm.loops, "BMLayerAccessLoop": bm.loops.layers, "BMLayerAccessVert": bm.verts.layers}.items():
    types[name] = ["", words(n for n in dir(o) if not n.startswith("_"))]

# The shader nodes' own names, which differ from node to node
for name in dir(bpy.types):
    cls = getattr(bpy.types, name)
    if name.startswith("ShaderNode") and "ShaderNode" in [b.__name__ for b in cls.__mro__[1:]]:
        names = own(cls) - own(bpy.types.ShaderNode)
        if names:
            types[name] = ["ShaderNode", words(names)]

# Classes that scripts test for or read: not those of Blender's interface
INTERFACE = re.compile(r"_(OT|PT|MT|HT|UL|AST|FH|GT|GGT|KSI)_|^[a-z]|^GreasePencil.")


def base_of(name):
    rna = getattr(getattr(bpy.types, name), "bl_rna", None)
    return rna.base.identifier if rna and rna.base else ""


# The properties that are floats, and those of the same name that are whole numbers
numbers = [(name, p.identifier, p.type) for name in types if hasattr(bpy.types, name) for p in getattr(bpy.types, name).bl_rna.properties if p.type in ("FLOAT", "INT")]
floats = {p for _, p, kind in numbers if kind == "FLOAT"}

# The numbers and switches that take no keys, by the type that has them
still = {}
for name in [*types, *(n for n in dir(bpy.types) if n.endswith("Modifier"))]:
    rna = getattr(getattr(bpy.types, name, None), "bl_rna", None)
    if rna:
        had = rna.base.properties if rna.base else {}
        names = [p.identifier for p in rna.properties if p.type in ("FLOAT", "INT", "BOOLEAN") and not p.is_animatable and not p.is_readonly and p.identifier not in had]
        if names:
            still[name] = words(names)

modifiers = bpy.types.Modifier.bl_rna.properties["type"].enum_items
data = {
    "types": types,
    "still": still,
    "floats": words(floats),
    "ints": words(f"{name}.{p}" for name, p, kind in numbers if kind == "INT" and p in floats),
    "classes": words(n for n in dir(bpy.types) if not INTERFACE.search(n) and base_of(n) in ("ID", "Modifier", "Constraint", "Light", "Texture", "NodeTree", "Curve")),
    "modifiers": words(m.identifier for m in modifiers if not m.identifier.startswith("GREASE_PENCIL") and m.identifier != "LINEART"),
    "constraints": words(c.identifier for c in bpy.types.Constraint.bl_rna.properties["type"].enum_items),
    "ops": {m: words(n for n in dir(getattr(bpy.ops, m)) if not n.startswith("_")) for m in OPS},
    "bmesh": words(n for n in dir(bmesh.ops) if not n.startswith("_")),
}
types["bpy_struct"] = ["", words(n for n in dir(bpy.types.bpy_struct) if not n.startswith("_"))]
path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "src", "lib", "bpy", "rna.json")
with open(path, "w") as f:
    json.dump(data, f, separators=(",", ":"), sort_keys=True)
    f.write("\n")
print("rna.json", os.path.getsize(path))
