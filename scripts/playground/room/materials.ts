// The room's materials: ordinary three.js ones, the same objects for every renderer. Colours are as a screen has them.
import { DoubleSide, FrontSide, MeshPhysicalMaterial, MeshStandardMaterial, type Texture, Vector2 } from 'three';
import { pictures } from './pictures.ts';

/** Painted once, for all the rooms */
let made: ReturnType<typeof pictures> | undefined;

export function materials() {
  const { wood: grain, woodRough, linen, plaster, rug, leaf, print, lantern } = (made ??= pictures());
  const matt = (name: string, color: number, roughness: number, more: Partial<MeshStandardMaterial> = {}): MeshStandardMaterial => Object.assign(new MeshStandardMaterial({ color, roughness }), more, { name });
  const wood = (name: string, color: number, roughness = 1): MeshStandardMaterial => matt(name, color, roughness, { map: grain, roughnessMap: woodRough });
  const cloth = (name: string, color: number, more: Partial<MeshStandardMaterial> = {}): MeshStandardMaterial => matt(name, color, 0.95, { normalMap: linen, normalScale: new Vector2(0.9, 0.9), ...more });
  const metal = (name: string, color: number, roughness: number): MeshStandardMaterial => matt(name, color, roughness, { metalness: 1 });
  // (three.js draws a shadow map from the backs of things: light then comes in along a wall's inner corners)
  const wall = (name: string, color: number): MeshStandardMaterial => matt(name, color, 0.92, { normalMap: plaster, normalScale: new Vector2(0.55, 0.55), shadowSide: FrontSide });
  const glass = (name: string, color: number, thickness: number): MeshPhysicalMaterial => Object.assign(new MeshPhysicalMaterial({ color: 0xffffff, roughness: 0, transmission: 1, ior: 1.5, thickness, attenuationColor: color, attenuationDistance: color === 0xffffff ? Infinity : 0.012 }), { name });
  const both = (map?: Texture): Partial<MeshStandardMaterial> => ({ side: DoubleSide, ...(map ? { map } : {}) });
  return {
    white: wall('white wall', 0xece7dd),
    ceiling: wall('ceiling', 0xf1eee7),
    red: wall('red wall', 0xa5452b),
    far: wall('blue-green wall', 0x46889c),
    floor: Object.assign(wood('floor', 0xbd8a58, 0.8), { vertexColors: true }),
    under: matt('under the floor', 0x1c120b, 1),
    oak: wood('oak', 0xc79a68),
    walnut: wood('walnut', 0x6e432a, 0.8),
    painted: matt('painted wood', 0xe9e4da, 0.55, { shadowSide: FrontSide }),
    steel: matt('dark steel', 0x1d1e20, 0.45, { metalness: 0.6 }),
    brass: metal('brass', 0xd9ab5b, 0.2),
    brushed: metal('worn brass', 0xb98a48, 0.38),
    mirror: metal('mirror', 0xf4f4f2, 0),
    sofa: cloth('sofa', 0xd3c7b2),
    teal: cloth('teal cloth', 0x1f5a5e),
    mustard: cloth('mustard cloth', 0xc98a26),
    wool: cloth('wool', 0xe5ddcd),
    curtain: cloth('curtain', 0xefe8da, both()),
    rug: matt('rug', 0xffffff, 1, { map: rug }),
    fringe: matt('fringe', 0xcfc3ac, 1),
    leaf: matt('leaves', 0xffffff, 0.42, both(leaf)),
    outside: matt('leaves outside', 0x8c9a62, 0.6, both(leaf)),
    bark: matt('bark', 0x4b3a2c, 0.95),
    soil: matt('soil', 0x2a1d14, 1),
    clay: matt('clay', 0xb8795a, 0.85),
    glazed: matt('glazed', 0xe6e0d2, 0.22),
    dark: matt('dark glaze', 0x23313a, 0.2),
    paper: matt('paper', 0xe9e0cb, 0.95),
    print: matt('print', 0xffffff, 0.9, { map: print }),
    lemon: matt('lemon', 0xf0bb1e, 0.45),
    wax: matt('wax', 0xf2e8d2, 0.5),
    books: [0x7c2f28, 0x22424f, 0xd6c7a4, 0x3c5540, 0xb8722e, 0x2b2a33, 0x8d8a80, 0x9c4a3b].map((color, i) => matt(`book ${i + 1}`, color, 0.72)),
    pane: glass('window glass', 0xffffff, 0),
    clear: glass('clear glass', 0xffffff, 0.004),
    solid: glass('glass ball', 0xffffff, 0.1),
    water: Object.assign(glass('water', 0xffffff, 0.06), { ior: 1.33 }),
    green: glass('green glass', 0x4f9a63, 0.004),
    amber: glass('amber glass', 0xd2701c, 0.004),
    blue: glass('blue glass', 0x2f62c4, 0.004),
    // What glows: how much is set with the room's lights (index.ts)
    shade: cloth('lamp shade', 0xf0e2c8, both()),
    lantern: matt('paper lantern', 0xf4efe4, 0.95, { emissiveMap: lantern }),
    bulb: matt('bulb', 0x000000, 1),
    ball: matt('ball', 0x000000, 1),
    strips: { cove: matt('light under the ceiling', 0x000000, 1), sofa: matt('light behind the sofa', 0x000000, 1), shelf: matt('light under the shelves', 0x000000, 1), passage: matt('light in the passage', 0x000000, 1) }
  };
}
export type Materials = ReturnType<typeof materials>;
