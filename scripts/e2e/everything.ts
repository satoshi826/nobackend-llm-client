// A .gltf that sets one of everything glTF has a place for, whole in its JSON: what the scene editor is to show and to
// keep as it is (docs/scene-editor.md, The file). Written by hand rather than with a library, as it also holds
// extensions none knows.
import { deflateSync } from 'node:zlib';

const crcOf = (bytes: Uint8Array): number => {
  let crc = ~0;
  for (const b of bytes) {
    crc ^= b;
    for (let k = 0; k < 8; k++) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
  }
  return ~crc >>> 0;
};

/** A PNG of a checker in two colours, 8 squares across */
function checker(side: number, a: readonly number[], b: readonly number[]): Buffer {
  const rows = Buffer.concat(Array.from({ length: side }, (_, y) => Buffer.from([0, ...Array.from({ length: side }, (_, x) => ((x * 8) / side ^ (y * 8) / side) & 1 ? a : b).flat()])));
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const [size, crc] = [Buffer.alloc(4), Buffer.alloc(4)];
    size.writeUInt32BE(data.length);
    crc.writeUInt32BE(crcOf(body));
    return Buffer.concat([size, body, crc]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(side, 0);
  head.writeUInt32BE(side, 4);
  head.set([8, 2], 8);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', head), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}

/** What the file says in places of its own, for a check that each is still there: texts found nowhere else in it */
export const NOTES = ['note of the file', 'note of the scene', 'note of the table', 'note of the oak', 'note of the mesh', 'note of the lamp', 'note of the clip', 'note of the lens', 'worn at the edges', 'made by hand', 'Someone, 2026'];

export function everything(): string {
  const chunks: Buffer[] = [];
  const views: object[] = [];
  const accessors: object[] = [];
  const view = (bytes: Buffer) => {
    const byteOffset = chunks.reduce((n, c) => n + c.length, 0);
    chunks.push(bytes, Buffer.alloc((4 - (bytes.length % 4)) % 4));
    return views.push({ buffer: 0, byteOffset, byteLength: bytes.length }) - 1;
  };
  const accessor = (values: number[], type: 'SCALAR' | 'VEC2' | 'VEC3' | 'VEC4' | 'MAT4', integer = false) => {
    const wide = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 }[type];
    const array = integer ? new Uint16Array(values) : new Float32Array(values);
    const column = (k: number) => values.filter((_, i) => i % wide === k);
    const ends = type === 'VEC3' || type === 'SCALAR' ? { min: Array.from({ length: wide }, (_, k) => Math.min(...column(k))), max: Array.from({ length: wide }, (_, k) => Math.max(...column(k))) } : {};
    return accessors.push({ bufferView: view(Buffer.from(array.buffer)), componentType: integer ? 5123 : 5126, count: values.length / wide, type, ...ends }) - 1;
  };

  // A box a metre across, standing on its origin
  const corners: number[][] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const faces: number[] = [];
  for (let axis = 0; axis < 3; axis++)
    for (const side of [-1, 1]) {
      const first = corners.length;
      for (const [u = 0, v = 0] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
        const p = [0, 0, 0];
        p[axis] = side / 2;
        p[(axis + 1) % 3] = (side * u) / 2;
        p[(axis + 2) % 3] = v / 2;
        corners.push([p[0] ?? 0, (p[1] ?? 0) + 0.5, p[2] ?? 0]);
        normals.push(...[0, 1, 2].map((i) => (i === axis ? side : 0)));
        uvs.push((u + 1) / 2, (v + 1) / 2);
      }
      faces.push(...[0, 1, 2, 0, 2, 3].map((i) => first + i));
    }
  const POSITION = accessor(corners.flat(), 'VEC3');
  const NORMAL = accessor(normals, 'VEC3');
  const TEXCOORD_0 = accessor(uvs, 'VEC2');
  const TEXCOORD_1 = accessor(uvs.map((v) => v * 2), 'VEC2');
  const COLOR_0 = accessor(corners.flatMap(([, y = 0]) => [1, y, 1 - y]), 'VEC3');
  const indices = accessor(faces, 'SCALAR', true);
  const box = { POSITION, NORMAL, TEXCOORD_0 };
  // Pulled out at the top, and pushed in at the middle
  const smile = accessor(corners.flatMap(([x = 0, y = 0]) => [y > 0.5 ? x : 0, 0, 0]), 'VEC3');
  const blink = accessor(corners.flatMap(([, y = 0]) => [0, y > 0.5 ? -0.7 : 0, 0]), 'VEC3');
  const JOINTS_0 = accessor(corners.flatMap(([, y = 0]) => [y > 0.5 ? 1 : 0, 0, 0, 0]), 'VEC4', true);
  const WEIGHTS_0 = accessor(corners.flatMap(() => [1, 0, 0, 0]), 'VEC4');
  const inverse = (y: number) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, -y, 0, 1];
  const inverseBindMatrices = accessor([...inverse(0), ...inverse(0.5)], 'MAT4');
  const dust = accessor(Array.from({ length: 60 }, (_, i) => [Math.sin(i * 7) * 0.4, Math.abs(Math.sin(i * 3)) * 0.8, Math.cos(i * 5) * 0.4]).flat(), 'VEC3');
  const fence = accessor([0, 0, 0, 0.3, 0, 0, 0.6, 0, 0], 'VEC3');

  const half = Math.SQRT1_2;
  const times = accessor([0, 1, 2], 'SCALAR');
  const samplers = [
    { input: times, output: accessor([0, 0, 0, 1, 0, 0, half / 2, Math.sqrt(1 - half ** 2 / 4), 0, 0, 0, 1], 'VEC4'), interpolation: 'STEP' },
    { input: times, output: accessor([0.5, 0, 1, 0, 0.5, 0], 'SCALAR') },
    { input: times, output: accessor([0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0.3, 1, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0], 'VEC3'), interpolation: 'CUBICSPLINE' },
    { input: times, output: accessor([0.8, 0.1, 0.8], 'SCALAR') },
    { input: times, output: accessor([20, 60, 20], 'SCALAR') },
    { input: times, output: accessor([-0.35, 0.2, 0.08, 0.91, -0.35, -0.2, -0.08, 0.91, -0.35, 0.2, 0.08, 0.91], 'VEC4') },
    { input: times, output: accessor([-0.5, 0.35, -2, 0.5, 0.35, -2, -0.5, 0.35, -2], 'VEC3') },
    { input: times, output: accessor([0.25, 0, 1.25, 0, 2.25, 0], 'VEC2') },
    { input: times, output: accessor([0.4, 0.6, 0.4], 'SCALAR') }
  ];
  const image = (name: string, bytes: Buffer, extra: object = {}) => ({ name, mimeType: 'image/png', bufferView: view(bytes), ...extra });
  const images = [
    image('planks', checker(64, [180, 120, 70], [120, 74, 40])),
    image('dents', checker(32, [128, 128, 255], [150, 128, 235])),
    image('scratches', checker(16, [255, 255, 255], [90, 90, 90]))
  ];

  const nodes = [
    /* 0 */ { name: 'Table', mesh: 0, translation: [0, 0, 0], scale: [1.6, 0.5, 1], extras: { note: 'note of the table', size: { seats: 4, legs: [1, 2, 3, 4] } }, extensions: { ACME_furniture: { style: 'made by hand' } } },
    /* 1 */ { name: 'Face', mesh: 1, translation: [0, 0.5, 0], scale: [0.4, 0.4, 0.4], weights: [0.5, 0] },
    /* 2 */ { name: 'Figure', translation: [-1.6, 0, 0], children: [3, 5] },
    /* 3 */ { name: 'Hips', children: [4] },
    /* 4 */ { name: 'Arm', translation: [0, 0.5, 0] },
    /* 5 */ { name: 'Body', mesh: 2, skin: 0 },
    /* 6 */ { name: 'Lamp', translation: [1.4, 1.6, 1], extensions: { KHR_lights_punctual: { light: 1 } } },
    /* 7 */ { name: 'Spot', translation: [0, 2.4, 0], rotation: [-half, 0, 0, half], extensions: { KHR_lights_punctual: { light: 2 } } },
    /* 8 */ { name: 'Rim', translation: [2, 2, -2], rotation: [0, 1, 0, 0], extensions: { KHR_lights_punctual: { light: 3 } } },
    /* 9 */ { name: 'Close-up', translation: [0, 1, 3], camera: 1 },
    /* 10 */ { name: 'Plan', translation: [0, 5, 0], rotation: [-half, 0, 0, half], camera: 2 },
    /* 11 */ { name: 'Leaf', mesh: 3, translation: [1.5, 0, 0], scale: [0.4, 0.8, 0.4] },
    /* 12 */ { name: 'Sign', mesh: 4, translation: [1.5, 0.9, 0], scale: [0.4, 0.3, 0.1] },
    /* 13 */ { name: 'Veil', mesh: 5, translation: [0, 0, 1], scale: [0.8, 0.8, 0.05] },
    /* 14 */ { name: 'Ghost', mesh: 0, translation: [0, 2, 0], extensions: { KHR_node_visibility: { visible: false } } },
    /* 15 */ { name: 'Dust', mesh: 6, translation: [-0.6, 0.6, 0.6] },
    /* 16 */ { name: 'Fence', mesh: 7, translation: [-0.8, 0, -1], scale: [1, 1, 1], extensions: { EXT_mesh_gpu_instancing: { attributes: { TRANSLATION: fence } } } },
    /* 17 */ { name: 'Shot', translation: [2.4, 2, 4.2], rotation: [-0.13, 0.25, 0.03, 0.96], camera: 0, children: [18] },
    /* 18 */ { name: 'Marker', mesh: 4, translation: [-0.5, 0.35, -2], scale: [0.1, 0.1, 0.1] },
    /* 19 */ { name: 'Sun', rotation: [-0.35, 0.2, 0.08, 0.91], extensions: { KHR_lights_punctual: { light: 0 } } },
    /* 20 */ { name: 'Spare chair', mesh: 0, translation: [9, 0, 0] }
  ];
  const gltf = {
    asset: { version: '2.0', generator: 'Hand 1.0', copyright: 'Someone, 2026' },
    extensionsUsed: ['KHR_lights_punctual', 'KHR_materials_clearcoat', 'KHR_materials_unlit', 'KHR_materials_variants', 'KHR_texture_transform', 'KHR_node_visibility', 'KHR_animation_pointer', 'EXT_mesh_gpu_instancing', 'ACME_furniture', 'ACME_wear', 'ACME_studio'],
    extensionsRequired: ['KHR_texture_transform'],
    extras: { note: 'note of the file' },
    extensions: {
      KHR_lights_punctual: {
        lights: [
          { name: 'Daylight', type: 'directional', color: [1, 0.95, 0.9], intensity: 2 },
          { name: 'Bulb', type: 'point', color: [1, 0.6, 0.3], intensity: 20, range: 8, extras: { note: 'note of the lamp' } },
          { name: 'Beam', type: 'spot', color: [0.6, 0.8, 1], intensity: 60, spot: { innerConeAngle: 0.2, outerConeAngle: 0.5 } },
          { name: 'Edge', type: 'directional', color: [0.8, 0.8, 1], intensity: 1.5 }
        ]
      },
      KHR_materials_variants: { variants: [{ name: 'Day' }, { name: 'Night' }] },
      ACME_studio: { shift: 'late', crew: { lead: 'Aki' } }
    },
    scene: 0,
    scenes: [
      { name: 'Room', nodes: [17, 19, 0, 1, 2, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16], extras: { note: 'note of the scene' } },
      { name: 'Storage', nodes: [20] }
    ],
    nodes,
    cameras: [
      { name: 'Shot lens', type: 'perspective', perspective: { yfov: 0.6, znear: 0.05, zfar: 200, aspectRatio: 1.5 }, extras: { lens: 'note of the lens' } },
      { name: 'Close-up lens', type: 'perspective', perspective: { yfov: 0.4, znear: 0.1 } },
      { name: 'Plan lens', type: 'orthographic', orthographic: { xmag: 3, ymag: 2, znear: 0.5, zfar: 40 } }
    ],
    skins: [{ name: 'Rig', joints: [3, 4], skeleton: 3, inverseBindMatrices }],
    meshes: [
      { name: 'Slab', extras: { made: 'note of the mesh' }, primitives: [{ attributes: { ...box, TEXCOORD_1 }, indices, material: 0, extensions: { KHR_materials_variants: { mappings: [{ material: 1, variants: [1] }] } } }] },
      { name: 'Head', extras: { targetNames: ['Smile', 'Blink'] }, weights: [0, 0], primitives: [{ attributes: box, indices, material: 1, targets: [{ POSITION: smile }, { POSITION: blink }] }] },
      { name: 'Torso', primitives: [{ attributes: { ...box, JOINTS_0, WEIGHTS_0 }, indices, material: 1 }] },
      { name: 'Leaf', primitives: [{ attributes: { ...box, COLOR_0 }, indices, material: 2 }] },
      { name: 'Board', primitives: [{ attributes: box, indices, material: 3 }] },
      { name: 'Cloth', primitives: [{ attributes: box, indices, material: 4 }] },
      { name: 'Specks', primitives: [{ attributes: { POSITION: dust }, mode: 0, material: 1 }] },
      { name: 'Post', primitives: [{ attributes: { POSITION: accessor(corners.flatMap(([x = 0, y = 0, z = 0]) => [x * 0.1, y * 0.6, z * 0.1]), 'VEC3'), NORMAL }, indices, material: 1 }] }
    ],
    materials: [
      {
        name: 'Oak',
        pbrMetallicRoughness: {
          baseColorTexture: { index: 0, extensions: { KHR_texture_transform: { offset: [0.25, 0], rotation: 0.5, scale: [2, 3], texCoord: 1 } } },
          metallicFactor: 0,
          roughnessFactor: 0.7
        },
        normalTexture: { index: 1, scale: 0.5 },
        occlusionTexture: { index: 2, strength: 0.6 },
        extensions: { KHR_materials_clearcoat: { clearcoatFactor: 0.3, clearcoatRoughnessFactor: 0.2 }, ACME_wear: { amount: 0.4, where: 'worn at the edges', wearTexture: { index: 2 } } },
        extras: { note: 'note of the oak' }
      },
      { name: 'Skin', pbrMetallicRoughness: { baseColorFactor: [0.8, 0.45, 0.35, 1], metallicFactor: 0, roughnessFactor: 0.5 } },
      { name: 'Leaf green', alphaMode: 'MASK', alphaCutoff: 0.3, doubleSided: true, pbrMetallicRoughness: { baseColorFactor: [0.3, 0.8, 0.3, 0.9], metallicFactor: 0, roughnessFactor: 0.9 } },
      { name: 'Neon', pbrMetallicRoughness: { baseColorTexture: { index: 3 }, baseColorFactor: [1, 0.4, 0.9, 1], metallicFactor: 0 }, extensions: { KHR_materials_unlit: {} } },
      { name: 'Gauze', alphaMode: 'BLEND', pbrMetallicRoughness: { baseColorFactor: [0.5, 0.7, 1, 0.4], metallicFactor: 0, roughnessFactor: 0.4 } },
      { name: 'Unused paint', pbrMetallicRoughness: { baseColorFactor: [1, 0, 0, 1] } }
    ],
    textures: [{ source: 0, sampler: 0 }, { source: 1 }, { source: 2 }, { source: 2, sampler: 1 }],
    samplers: [{ wrapS: 33648, wrapT: 33071, minFilter: 9987, magFilter: 9729 }, { magFilter: 9728 }],
    images,
    animations: [
      {
        name: 'Greeting',
        extras: { note: 'note of the clip' },
        samplers,
        channels: [
          { sampler: 0, target: { node: 4, path: 'rotation' } },
          { sampler: 1, target: { node: 1, path: 'weights' } },
          { sampler: 2, target: { node: 13, path: 'translation' } },
          { sampler: 3, target: { path: 'pointer', extensions: { KHR_animation_pointer: { pointer: '/materials/0/pbrMetallicRoughness/roughnessFactor' } } } },
          { sampler: 4, target: { path: 'pointer', extensions: { KHR_animation_pointer: { pointer: '/extensions/KHR_lights_punctual/lights/1/intensity' } } } },
          { sampler: 5, target: { node: 19, path: 'rotation' } },
          { sampler: 6, target: { node: 18, path: 'translation' } },
          { sampler: 7, target: { path: 'pointer', extensions: { KHR_animation_pointer: { pointer: '/materials/0/pbrMetallicRoughness/baseColorTexture/extensions/KHR_texture_transform/offset' } } } },
          { sampler: 8, target: { path: 'pointer', extensions: { KHR_animation_pointer: { pointer: '/cameras/1/perspective/yfov' } } } }
        ]
      }
    ],
    accessors,
    bufferViews: views,
    buffers: [{ byteLength: chunks.reduce((n, c) => n + c.length, 0), uri: `data:application/octet-stream;base64,${Buffer.concat(chunks).toString('base64')}` }]
  };
  return JSON.stringify(gltf);
}
