// The names of Blender 5.3 against the types this bpy has
import { expect, test } from 'vitest';
import { Session } from './index';
import { blenderHas, isBlenderType } from './rna';
import { structs } from './structs';

// References with no type of their own in bpy.types: how Blender calls them
const NAMED: Record<string, string> = { NodeTree: 'ShaderNodeTree', Curve: 'TextCurve', Light: 'AreaLight', Texture: 'CloudsTexture', BMLoopUV: '', ColorAttribute: 'FloatColorAttribute', ColorAttributeValue: 'FloatColorAttributeValue', BlendData: '' };

test('every name a type has here is one Blender has, but for its methods of Python', () => {
  const extra = Object.entries(structs(new Session())).flatMap(([t, s]) => {
    const type = NAMED[t] ?? t;
    if (!type || t === 'ShaderNode' || t === 'NodeSocket' || t.startsWith('BM') || t.endsWith('Modifier')) return [];
    return [...Object.keys(s?.props ?? {}), ...Object.keys(s?.lists ?? {})].filter((k) => !blenderHas(type, k)).map((k) => `${type}.${k}`);
  });
  // Lights of other kinds: each answers only its own
  expect(extra).toEqual(['AreaLight.spot_size', 'AreaLight.spot_blend', 'AreaLight.angle']);
});

test('names are found on the types a type inherits from', () => {
  expect([blenderHas('SpotLight', 'color'), blenderHas('SpotLight', 'spot_size'), blenderHas('PointLight', 'spot_size'), blenderHas('ShaderNodeTexImage', 'image'), blenderHas('Mesh', 'use_auto_smooth'), isBlenderType('CurveModifier'), isBlenderType('Foo')]).toEqual([true, true, false, true, false, true, false]);
});
