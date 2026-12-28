// All of bpy's core that this part uses. The part is loaded by itself (index.ts), and has to work on the very classes of
// the core it joins: this module is then the core's own, which has it from the start (blend-door in vite.config.ts)
export { isDomain, isOwn, isType, SIZES, type Domain } from '../attributes';
export { SELECT_MODES, type SelectMode } from '../bmesh';
export { boneLength, childrenOf, INHERITED, newBone, parentOf, posedMatrix, restMatrix, type Bone, type PoseBone } from '../bones';
export { keptColor, toLinear, toSrgb } from '../colors';
export { UvLayer } from '../columns';
export { carries, CONSTRAINT_RNA, type Constraint, type ConstraintTarget } from '../constraints';
export { type CurveMapping } from '../curve-mapping';
export { AMPLITUDE, BACK, PERIOD } from '../easing';
export { handlesOf, handleType } from '../fcurve';
export { FMODIFIER_RNA } from '../fmodifiers';
export { readFont } from '../font';
export { readImage } from '../image-file';
export { at, f32v, invert, mul, transformPoint, type Mat4, type Vec3 } from '../math';
export { edgeKey, MeshData, type VertexGroup } from '../mesh';
export { isSmoothByAngle, MODIFIER_RNA, NODES } from '../modifiers';
export { hookMatrix, hookVertices } from '../mod-hook';
export { stripEnd } from '../nla';
export { holderOf, itemKind, newItem, typesOf, type NodeItems } from '../node-items';
export { fromShares, toShares } from '../normals';
export { writeExr } from '../pictures/write-exr';
export { pack, png, unpack } from '../png';
export { RENDER_RNA } from '../render-settings';
export { isWorkedOut } from '../geometry/evaluate';
export { attributesOf, inputsOf, isSocketValue, type SocketAttribute } from '../mod-nodes';
export { Action, ALIGN_X, ALIGN_Y, Armature, Blend, BpyError, BUILT_IN, Camera, Collection, COLORSPACES, Curve, DRIVER_VARIABLES, DRIVERS, EASINGS, ID, ID_KINDS, Image, INTERPOLATIONS, isObjectData, KEY_HANDLES, kindOfLetters, Lattice, Light, Material, Mesh, MetaBall, Movable, FONTS_OF_TEXT, newFormat, newMetaElement, newSpline, NLA_BLENDS, NODE_TYPES, NodeGroup, nodesOf, Obj, OVERFLOWS, Scene, ShaderNode, TextCurve, Texture, VectorFont, World, type ActionSlot, type Animation, type BezierPoint, type CharFormat, type Driver, type DriverTarget, type FCurve, type FModifier, type IdKind, type Keyed, type ImageFile, type Key, type MetaElement, type Modifier, type NlaStrip, socketClass, type GroupSocket, type NodeLink, type NodeTree, type ObjectType, type Sockets, type SocketType, type SocketValue, type Spline } from '../scene';
export { defaultSettings, type PropRna } from '../settings';
export { decimal, isRecord, plain } from '../values';
