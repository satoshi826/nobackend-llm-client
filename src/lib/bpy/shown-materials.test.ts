// The materials of a shown .blend whose nodes glTF cannot hold: what they look like as ones it can
import { beforeAll, describe, expect, test } from 'vitest';
import { loadParts } from '../../../scripts/bpy-diff/run';
import { crc32, deflate, inflate } from '../../../sandbox/png';
import { givenParts } from './index';
import { atMost, pixelsOf } from './image-file';
import { MeshData } from './mesh';
import { UvLayer } from './columns';
import { Image, Material, Mesh, Obj, ShaderNode, type NodeLink } from './scene';
import { materialJson } from './gltf-material';
import { ShownMaterials } from './shown-materials';

beforeAll(async () => givenParts(await loadParts(), { deflate, inflate, crc32, pack: (b) => b, unpack: () => 'none' }));

const node = (kind: string, inputs: Record<string, number | number[]> = {}, props: Record<string, unknown> = {}): ShaderNode => {
  const n = new ShaderNode(kind, `ShaderNode${kind}`);
  for (const [k, v] of Object.entries(inputs)) n.inputs.set(k, v);
  for (const [k, v] of Object.entries(props)) n.props.set(k, v);
  return n;
};
/** A material of nodes that lead to its Principled BSDF: from which output, into which input */
function material(name: string, links: [ShaderNode, string, ShaderNode | 'surface', string][]): Material {
  const m = Object.assign(new Material(), { name });
  const surface = m.surfaceBsdf();
  if (!surface) throw new Error('no surface');
  m.nodes.push(...new Set(links.map(([from]) => from)));
  m.links.push(...links.map(([from, fromSocket, to, toSocket]): NodeLink => ({ from, fromSocket, to: to === 'surface' ? surface : to, toSocket })));
  return m;
}
/** A square of 2 m with a UV map */
function square(cuts = 1): MeshData {
  const me = new MeshData();
  const side = cuts + 1;
  me.co = Float32Array.from(Array.from({ length: side * side }, (_, i) => [((i % side) / cuts) * 2 - 1, (Math.floor(i / side) / cuts) * 2 - 1, 0]).flat());
  const uv: number[] = [];
  for (let i = 0; i < cuts * cuts; i++) {
    const at = Math.floor(i / cuts) * side + (i % cuts);
    const face = [at, at + 1, at + side + 1, at + side];
    me.addFace(face);
    for (const v of face) uv.push((v % side) / cuts, Math.floor(v / side) / cuts);
  }
  me.uvLayers = [new UvLayer('UVMap', uv)];
  return me;
}
const objectOf = (me: MeshData): Obj => Object.assign(new Obj(null), { data: Object.assign(new Mesh(), { data: me }) });
const DAY = 60_000;
/** What a mesh shows instead of a material, before the pictures are drawn and after */
function shown(m: Material, me = square(), until = DAY) {
  let clock = 0;
  const materials = new ShownMaterials(() => clock++);
  const o = objectOf(me);
  const before = materials.dress(o, me, [m]).slots[0];
  const { waits } = materials;
  materials.draw(until);
  const after = materials.dress(o, me, [m]);
  return { before, waits, after: after.slots[0], me: after.me, lost: [...materials.lost].map(([name, what]) => [name, ...what]) };
}
/** What leads to an input of the surface: the image there, or its value */
function led(m: Material | null | undefined, id: string): unknown {
  const surface = m?.surfaceBsdf();
  const from = m?.links.find((l) => l.to === surface && l.toSocket === id)?.from;
  const image = from?.props.get('image') ?? m?.links.filter((l) => l.to === from).map((l) => l.from.props.get('image')).find(Boolean);
  return image instanceof Image ? image : (from?.idname ?? surface?.inputs.get(id));
}
const imageAt = (m: Material | null | undefined, id: string): Image => {
  const image = led(m, id);
  if (!(image instanceof Image)) throw new Error(`no image at ${id}`);
  return image;
};
/** The means of the channels */
const means = (image: Image): number[] => {
  const pixels = pixelsOf(image);
  return [0, 1, 2].map((k) => Math.round((pixels.reduce((sum, x, i) => (i % 4 === k ? sum + x : sum), 0) / pixels.length) * 4));
};
const picture = (width: number, height: number, color: (x: number, y: number) => number[]): Image =>
  Object.assign(new Image(), { name: 'given', width, height, dirty: true, pixels: Uint8Array.from(Array.from({ length: width * height }, (_, i) => color(i % width, Math.floor(i / width))).flat()) });

describe('a material that a glTF cannot hold', () => {
  test('is a picture of its nodes, and until it is drawn their mean', () => {
    const r = shown(material('Board', [[node('TexChecker', { Scale: 2, Color1: [1, 0, 0, 1], Color2: [0, 0, 1, 1] }), 'Color', 'surface', 'Base Color']]));
    const plain = led(r.before, 'Base Color');
    expect(Array.isArray(plain) && plain.map((x: number) => Math.round(x * 10) / 10)).toEqual([0.5, 0, 0.5, 1]);
    expect([r.waits, r.lost, r.me.uvLayers.map((l) => l.name)]).toEqual([true, [], ['Shown']]);
    const [red = 0, green = 0, blue = 0] = means(imageAt(r.after, 'Base Color'));
    expect([Math.abs(red - 128) < 14, green < 8, Math.abs(blue - 128) < 14]).toEqual([true, true, true]);
  });

  test('that is alike all over is a color, and nothing is drawn', () => {
    const mixed = node('Mix', { Factor_Float: 0.5, A_Color: [1, 0, 0, 1], B_Color: [0, 0, 1, 1] }, { data_type: 'RGBA', clamp_factor: true });
    const inverted = node('Invert', { Fac: 1 });
    const r = shown(material('Plain', [[mixed, 'Result_Color', inverted, 'Color'], [inverted, 'Color', 'surface', 'Base Color']]));
    expect([r.waits, r.lost]).toEqual([false, []]);
    expect(led(r.after, 'Base Color')).toEqual([0.5, 1, 0.5, 1]);
  });

  test('of images alone is drawn over them, by the UVs they have in the file', () => {
    const image = picture(8, 4, (x) => (x < 4 ? [255, 255, 255, 255] : [0, 0, 0, 255]));
    const [texture, inverted] = [node('TexImage', {}, { image }), node('Invert', { Fac: 1 })];
    const r = shown(material('Negative', [[texture, 'Color', inverted, 'Color'], [inverted, 'Color', 'surface', 'Base Color']]));
    const drawn = imageAt(r.after, 'Base Color');
    expect([drawn.width, drawn.height, r.me.uvLayers.map((l) => l.name)]).toEqual([8, 4, ['UVMap']]);
    // JPEG's numbers are near those drawn
    const row = pixelsOf(drawn);
    expect([(row[4] ?? 255) < 40, (row[6 * 4] ?? 0) > 215]).toEqual([true, true]);
  });

  test('has the colors of its vertices where they are denser than its picture', () => {
    const r = shown(material('Fine', [[node('TexChecker', { Scale: 2 }), 'Color', 'surface', 'Base Color']]), square(420));
    expect([led(r.after, 'Base Color'), r.me.colors.map((c) => c.name)]).toEqual(['ShaderNodeVertexColor', ['Shown']]);
    expect(r.lost).toEqual([]);
  });

  test('is told of where only its color is on the vertices, by what makes the rest', () => {
    const wax = material('Wax', [[node('TexChecker', { Scale: 2 }), 'Color', 'surface', 'Base Color'], [node('TexNoise', { Scale: 9 }), 'Fac', 'surface', 'Roughness']]);
    expect(shown(wax, square(420)).lost).toEqual([['Wax', 'Noise Texture']]);
    const few = shown(wax);
    expect([few.lost, imageAt(few.after, 'Roughness').name]).toEqual([[], 'Wax surface']);
  });

  test('keeps its mean and is told when there is no time to draw it, as is one with a node that is not worked out', () => {
    const slow = shown(material('Slow', [[node('TexNoise'), 'Color', 'surface', 'Base Color']]), square(), 0);
    expect(slow.lost).toEqual([['Slow', 'Noise Texture']]);
    expect(Array.isArray(led(slow.after, 'Base Color'))).toBe(true);
    const sky = shown(material('Sky', [[node('TexSky'), 'Color', 'surface', 'Base Color']]));
    expect(sky.lost).toEqual([['Sky', 'Sky Texture']]);
  });

  test('is only one that needs it: an image on a surface stays as it is', () => {
    const m = material('Photo', [[node('TexImage', {}, { image: picture(2, 2, () => [9, 9, 9, 255]) }), 'Color', 'surface', 'Base Color']]);
    const r = shown(m);
    expect([r.before === m, r.after === m, r.waits]).toEqual([true, true, false]);
  });
});

test('a large image is made smaller by the means of its pixels', () => {
  const small = atMost(picture(8, 4, (x, y) => [x % 2 ? 100 : 0, y * 10, 7, 255]), 4);
  expect([small.width, small.height, Array.from(pixelsOf(small).subarray(0, 4)), Array.from(pixelsOf(small).subarray(16, 20))]).toEqual([4, 2, [50, 5, 7, 255], [50, 25, 7, 255]]);
});

test("the light under a surface is told to the app's own views only: how much goes in and how far each colour gets", () => {
  const m = material('Wax', []);
  const surface = m.surfaceBsdf();
  surface?.inputs.set('Subsurface Weight', 0.5);
  surface?.inputs.set('Subsurface Scale', 0.1);
  surface?.inputs.set('Subsurface Radius', [1, 0.5, 0.25]);
  const json = (own: boolean) => materialJson(m, new Set(), { add: () => 0 }, { names: [], shown: 0 }, own);
  expect(json(true).extras).toEqual({ subsurface: { weight: 0.5, radius: [expect.closeTo(0.1), expect.closeTo(0.05), expect.closeTo(0.025)] } });
  expect(json(false).extras).toBeUndefined();
  // Glass has none: what goes in goes through
  surface?.inputs.set('Transmission Weight', 1);
  expect(json(true).extras).toBeUndefined();
});
