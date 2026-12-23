// The names Blender 5.3 has (scripts/bpy-diff/rna.py writes rna.json from Blender): one that this bpy lacks fails as
// not supported, saying what to use, any other with Blender's own error
import names from './rna.json';
import { BpyError, unsupported } from './scene';

const list = (s: string | undefined): string[] => (s ? s.split(' ') : []);
/** Each type's names, after the type it takes the rest from */
const TYPES: Record<string, string[] | undefined> = names.types;
const OPS: Record<string, string | undefined> = names.ops;

/** Whether Blender has this name on a type, there or on a type it inherits from */
export function blenderHas(type: string, name: string): boolean {
  for (let t = type; t; ) {
    const own = TYPES[t] ?? (t.startsWith('ShaderNode') ? ['ShaderNode', ''] : t.startsWith('NodeSocket') ? ['NodeSocket', ''] : t.endsWith('Modifier') ? ['Modifier', ''] : undefined);
    if (!own) return false;
    if (list(own[1]).includes(name)) return true;
    t = own[0] ?? '';
  }
  return false;
}
const FLOATS = new Set(list(names.floats));
const INTS = new Set(list(names.ints));
/** Whether a type's number is a float */
export const isFloat = (type: string, name: string): boolean => FLOATS.has(name) && !INTS.has(`${type}.${name}`);
/** A type of Blender's as its classes spell it: POINT, PointLight */
export const titled = (type: string): string => type.charAt(0) + type.slice(1).toLowerCase();
export const isBlenderType = (name: string): boolean => list(names.classes).includes(name) || TYPES[name] !== undefined || name.startsWith('ShaderNode');
export const isBlenderModifier = (type: string): boolean => list(names.modifiers).includes(type);
export const isBlenderBmeshOp = (name: string): boolean => list(names.bmesh).includes(name);
/** Whether bpy.ops has the operator; undefined for a module whose operators are not listed */
export function isBlenderOp(id: string): boolean | undefined {
  const [module = '', name = ''] = id.split('.');
  const of = OPS[module];
  return of === undefined ? undefined : list(of).includes(name);
}

/** What to use instead, for the names most scripts would reach for */
const INSTEAD: Record<string, string | undefined> = {
  'Object.constraints': 'Set the location and rotation the constraint would give: direction.to_track_quat("-Z", "Y").to_euler() aims a camera or light.',
  'Object.shape_key_add': 'Write the final vertex positions into the mesh.',
  'Scene.ray_cast': 'Use Object.ray_cast on each object, with the ray in its own space (obj.matrix_world.inverted() @ point).',
  'Object.closest_point_on_mesh': 'Use mathutils.bvhtree: BVHTree.FromObject(obj, depsgraph).find_nearest(point).',
  'Object.particle_systems': 'Place linked copies in a loop: bpy.data.objects.new(name, mesh).',
  'Object.instance_type': 'Place linked copies in a loop: bpy.data.objects.new(name, mesh).',
  'Object.instance_collection': 'Link copies of the objects instead: obj.copy().',
  keyframe_insert: 'glTF holds only the movement of objects and bones: key their location, rotation and scale.',
  'Mesh.vertex_colors': 'Use mesh.color_attributes.',
  'Mesh.normals_split_custom_set': 'Use shade_smooth, set_sharp_from_angle or edge.use_edge_sharp.',
  'Mesh.normals_split_custom_set_from_vertices': 'Use shade_smooth, set_sharp_from_angle or edge.use_edge_sharp.',
  'Mesh.shape_keys': 'Write the final vertex positions into the mesh.',
  'Context.temp_override': 'Set what the operator reads instead: view_layer.objects.active and select_set.',
  'NodesModifier.properties': 'Set the angle with bpy.ops.object.shade_auto_smooth(angle=…): called again, it changes the modifier that is there.',
  'NodesModifier.node_group': 'Geometry nodes are not evaluated here: build the shape with bmesh.',
  'AnimData.nla_tracks': 'Give each object one action.',
  'AnimData.drivers': 'Work out the values in the script and key them.',
  'Object.driver_add': 'Work out the values in the script and key them.',
  'PoseBone.constraints': "Work the pose out in the script and key it: bone.rotation_euler, then bone.keyframe_insert('rotation_euler', frame=…).",
  'PoseBone.custom_shape': "Leave it out: it only shows in Blender's window.",
  'PoseBone.color': "Leave it out: it only shows in Blender's window.",
  'Bone.color': "Leave it out: it only shows in Blender's window.",
  'EditBone.color': "Leave it out: it only shows in Blender's window.",
  'Armature.collections': "Leave them out: they only sort the bones in Blender's window.",
  'BlendData.node_groups': 'Build the shape with bmesh or modifiers, and put the nodes in the material itself.',
  'BlendData.fonts': 'Leave out loading a font: text is drawn in the one font here, Inter.',
  'TextCurve.font': 'Leave it out: text is drawn in the one font here, Inter.',
  'TextCurve.text_boxes': 'Break the lines with \\n in curve.body.',
  'TextCurve.body_format': 'Make a text object for each part that looks different.',
  'BlendData.metaballs': 'Join spheres with a Boolean union, or shape one mesh with a Subdivision Surface modifier.',
  'BlendData.lattices': 'Move the vertices with bmesh.',
  'BlendData.libraries': 'Open glTF files with bpy.ops.import_scene.gltf.'
};

/**
 * The error for a name a type lacks here: not supported when Blender 5.3 has it, with what there is instead, and
 * Blender's own AttributeError when it does not
 */
export function missing(type: string, name: string, supported: string[] = []): BpyError {
  if (!blenderHas(type, name)) return new BpyError('AttributeError', `'${type}' object has no attribute '${name}'`);
  return unsupported(`${type}.${name}`, INSTEAD[`${type}.${name}`] ?? INSTEAD[name] ?? (supported.length ? `${type} has here: ${[...supported].sort().join(', ')}.` : 'Reach the same result another way.'));
}

/** Blender's type of a collection, by what holds it */
const COLLECTIONS: Record<string, string | undefined> = {
  'Mesh.vertices': 'MeshVertices', 'Mesh.edges': 'MeshEdges', 'Mesh.polygons': 'MeshPolygons', 'Mesh.loops': 'MeshLoops', 'Mesh.uv_layers': 'UVLoopLayers', 'Mesh.materials': 'IDMaterials',
  'Curve.materials': 'IDMaterials', 'Curve.splines': 'CurveSplines', 'Spline.bezier_points': 'SplineBezierPoints', 'Spline.points': 'SplinePoints',
  'Object.modifiers': 'ObjectModifiers', 'Collection.objects': 'CollectionObjects', 'Collection.children': 'CollectionChildren', 'Scene.objects': 'SceneObjects', 'ViewLayer.objects': 'LayerObjects',
  'NodeTree.nodes': 'Nodes', 'NodeTree.links': 'NodeLinks', 'ColorRamp.elements': 'ColorRampElements', 'Mesh.color_attributes': 'AttributeGroupMesh',
  'Object.vertex_groups': 'VertexGroups', 'Armature.bones': 'ArmatureBones', 'Armature.edit_bones': 'ArmatureEditBones'
};
/** The same for a collection, whose own errors Blender words differently */
export function missingOp(owner: string, name: string, op: string, supported: string[]): BpyError {
  const type = owner === 'BlendData' ? `BlendData${name.charAt(0).toUpperCase()}${name.slice(1)}` : (COLLECTIONS[`${owner}.${name}`] ?? '');
  if (!blenderHas(type, op)) return new BpyError('AttributeError', `bpy_prop_collection: attribute "${op}" not found`);
  return unsupported(`${type}.${op}`, INSTEAD[`${type}.${op}`] ?? `${type} has here: ${supported.length ? supported.join(', ') : 'only its items'}.`);
}
