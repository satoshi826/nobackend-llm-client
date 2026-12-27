// The differences between our .blend files and Blender's that are known: any other is new
import { SAME_SURFACE } from './compare';

export interface Known {
  /** The cases that have it; where not given it may be in any, and is not counted */
  in?: string[];
  what: RegExp;
  why: string;
}

/** What Blender exports of our file and of its own, of the same script */
export const OURS: Known[] = [
  { in: ['45', '64', '90', '95', '134', '135', '136', '137', '138', '140', '141', '142'], what: /\.picture: /, why: 'Blender does not save the pixels a script gave an image that is neither packed nor saved; ours holds them' },
  { in: ['60'], what: /^(node|mesh) Text\b/, why: 'bpy lays out and fills text a little apart from Blender, with letters of another font' },
  { in: ['69', '76'], what: new RegExp(SAME_SURFACE.replace(/[()]/g, '\\$&')), why: 'Boolean cuts its faces into other triangles' },
];

/** What is in a file of Blender's, and in that file read and written by us; and what Blender exports of both */
export const ROUND: Known[] = [
  { what: /^scenes:[^/]*\/(sequence_editor|tool_settings\/gpencil_(vertex_)?paint\/palette):/, why: 'bpy has no video sequencer and no drawing' },
  { what: /\/(is_)?active:|\/active_shape_key:/, why: 'bpy does not have which modifier, constraint, track or shape key is the active one' },
  { what: /^(worlds|lights|materials):[^/]*\/node_tree\/name:/, why: 'The node tree of an ID has no name in bpy' },
  { what: /^lights:[^/]*\/node_tree\/nodes\//, why: 'bpy has no nodes of lights: they are written as those of a new one' },
  { what: /\/(sun_shadow_jitter_overblur|visible_camera|is_shadow_catcher|lock_rotations_4d|lineart\/crease_threshold|alpha_threshold|line_color|use_backface_culling_lightprobe_volume):/, why: 'Blender’s startup file has these otherwise than a new object, material or world, and bpy does not have them' },
  { what: /^objects:[^/]*\/(field|collision):/, why: 'bpy has no physics; the startup file’s objects have settings of it that do nothing' },
  { what: /^images:.*\/(generated_\w+|is_generated_tile):/, why: 'What an image is generated from does not show when it has a picture of its own' },
  { what: /\/(auto_texspace|use_auto_texspace|texspace_\w+):/, why: 'bpy has no texture space' },
  { what: /^node_groups:[^/]*\/interface\/(active_index|.*\/select):/, why: 'bpy does not have which socket of a group is selected in the list of them' },
  { what: /\/channelbags\/\d+\/groups:|\/fcurves\/\d+\/color_mode:|\/use_sync_length:/, why: 'bpy has no groups and colors of F-curves, and no strips that keep the length of their action' },
  { what: /\/collections(_all)?:/, why: 'bpy has no collections of bones' },
  { what: /\/(bbone_[xz]|custom_shape_scale_xyz|use_custom_shape_bone_size|relation_line_position|show_in_front):/, why: 'How bones are drawn in Blender’s window' },
  { what: /\/pose\/bones\/\d+\/child:/, why: 'Blender sets it when it first works a pose out; the evaluated bones are the same' },
  { what: /^curves:.*\/(point_count_v|order_v|weight_softbody|points\/\d+\/select):/, why: 'Not in bpy, and not in the shape of the curve' },
  { what: /^meshes:.*\/attribute position: added, \["POINT","FLOAT_VECTOR",\[\]\]/, why: 'A mesh without vertices has places for none, or none, by how it was made' },
  { in: ['45', '90', '95', ...Array.from({ length: 9 }, (_, i) => `${134 + i}`), '145'], what: /^images:|Texture: /, why: 'An image Blender generates anew, having saved no pixels of it, is written with those pixels as its file' },
  { in: ['46', '99'], what: /\/keyframe_points\/\d+\/handle_(left|right):/, why: 'The outer handles of the first and last key are placed anew, a third of the way to the next key; the curve between is the same' },
  { in: ['60'], what: /^curves:.*\/fill_rule:/, why: 'bpy has the fill rule of a new curve alone' },
  { in: ['62'], what: /\/mesh\/uv:/, why: 'No UV map is the one to render: bpy takes the first' },
  { in: ['66'], what: /^node_groups:Smooth by Angle\//, why: 'The nodes of this modifier are our own, which do the same' },
  { in: ['80'], what: /\/mesh\/color:/, why: 'The name of the active color is that of none the mesh has' },
  { in: ['97'], what: /\/active_shape_key_index:/, why: 'The index left on an object whose mesh has no shape keys, which selects nothing' },
  { in: ['118'], what: /\/use_(raytrace|screen)_refraction:/, why: 'bpy does not have these of a material' },
  { in: ['119'], what: /custom_normals?:/, why: 'Custom normals of a mesh without faces, which are none' },
  { in: ['174'], what: /\/modifiers\/\d+\/seed: 1, not 0/, why: 'A new Build has a seed below the least there is, which does nothing until it is random' },
  { in: ['geometry-40', 'geometry-44'], what: /^(node_groups:(switches|numbers|capture_\w+)\/|(evaluated:|node |mesh )(switches|capture_\w+)\b)/, why: 'Nodes that were given items of their own (Index Switch, Menu Switch, Capture Attribute) are kept in their file, and in no other' },
  { in: ['geometry-60', 'geometry-61', 'geometry-65'], what: /^(node_groups:|objects:|evaluated:|node |mesh )(menu_|remove_all_captured\b|copies_captured_)/, why: 'Nodes that were given items of their own (Index Switch, Menu Switch, Capture Attribute) are kept in their file, and in no other' },
  { in: ['geometry-64', 'geometry-66', 'geometry-67', 'geometry-68'], what: /^(node_groups:|evaluated:|node |mesh )/, why: 'Every group of these has a Capture Attribute with items of its own, which is kept in its file, and in no other' },
  { in: ['geometry-40'], what: /^node_groups:compares\/nodes\/\d+\/operation: "", /, why: 'Set to what Blender itself has no name for' },
  { in: ['121'], what: /\/keyframe_points\/\d+\/(back|amplitude|period):/, why: 'bpy does not have these: they are written as those of a new key' },
];
