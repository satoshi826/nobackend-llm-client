// The names of Blender 5.3 against the types this bpy has
import { blenderHas, isBlenderType } from './rna';
import { STRUCTS } from './structs/index';
import { expect, test } from 'vitest';

// References with no type of their own in bpy.types: how Blender calls them
const NAMED: Record<string, string> = { NodeTree: 'ShaderNodeTree', NodeGroup: 'ShaderNodeTree', NodeTreeInterfaceSocket: 'NodeTreeInterfaceSocketFloat', Curve: 'TextCurve', Light: 'AreaLight', Texture: 'CloudsTexture', BMLoopUV: '', Attribute: 'FloatAttribute', AttributeValue: '', ColorAttribute: 'FloatColorAttribute', ColorAttributeValue: 'FloatColorAttributeValue', MeshVertexNormal: 'MeshNormalValue', MeshCornerNormal: 'MeshNormalValue', MeshPolygonNormal: 'MeshNormalValue', BlendData: '', BVHTree: '' };

test('every name a type has here is one Blender has, but for its methods of Python', () => {
  const extra = Object.entries(STRUCTS).flatMap(([t, s]) => {
    const type = NAMED[t] ?? t;
    if (!type || t === 'ShaderNode' || t === 'NodeSocket' || t === 'NodeItem' || t.startsWith('BM') || t.endsWith('Modifier') || t.startsWith('GeometryNodes')) return [];
    return [...Object.keys(s?.props ?? {}), ...Object.keys(s?.lists ?? {})].filter((k) => !blenderHas(type, k)).map((k) => `${type}.${k}`);
  });
  // Lights, textures and groups of other kinds, sockets of other types: each answers only its own
  expect(extra).toEqual([...['spot_size', 'spot_blend', 'angle'].map((x) => `AreaLight.${x}`), 'ShaderNodeTree.is_modifier', 'ShaderNodeTree.is_tool', 'NodeTreeInterfaceSocketFloat.dimensions', ...['weight_1', 'weight_2', 'weight_3', 'weight_4', 'noise_intensity', 'distance_metric', 'color_mode'].map((x) => `CloudsTexture.${x}`)]);
});

test('names are found on the types a type inherits from', () => {
  expect([blenderHas('SpotLight', 'color'), blenderHas('SpotLight', 'spot_size'), blenderHas('PointLight', 'spot_size'), blenderHas('ShaderNodeTexImage', 'image'), blenderHas('Mesh', 'use_auto_smooth'), isBlenderType('CurveModifier'), isBlenderType('Foo')]).toEqual([true, true, false, true, false, true, false]);
});
