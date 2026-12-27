// The room and what stands in it, piece by piece. The window is in the wall at -x, the red wall at -z; one enters at
// +z. Through an opening in the red wall one comes into a passage, which goes on behind that wall: the sun, which
// always comes from the window's side, never reaches there. The sizes are those of real things, in metres.
import { type BufferGeometry, type Material, SphereGeometry, TorusGeometry } from 'three';
import { each, mix, noise, seeded, smooth, type Triple } from '../numbers.ts';
import type { Area, Obstacle } from '../walk.ts';
import type { Kit } from './kit.ts';
import type { Materials } from './materials.ts';
import { between, box, type BoxOptions, curved, cushion, dyed, faces, laid, leaf, pillow, rod, sheet, turned } from './shapes.ts';

/** The room's inner sides */
export const ROOM = { left: -4.2, right: 3.6, back: -3.4, front: 3.8, high: 3.3 };
const THICK = 0.2;
/** The opening in the red wall, and the passage behind it */
export const OPENING = { left: 1.0, right: 3.1, high: 2.5 };
export const PASSAGE = { left: -2.0, right: ROOM.right, back: -6.4, front: ROOM.back - THICK, high: 2.75 };
const DOOR = { left: 1.85, right: 2.7 };
export const WINDOW = { from: -2.3, to: 2.3, low: 0.32, high: 2.92 };
/** The middles of the lights */
export const LANTERN: Triple = [-0.7, 2.52, 0.5];
export const LAMP: Triple = [0.42, 1.5, -2.88];
/** Where the sofa's and the shelves' middles are */
const SOFA = { x: -1.6, z: ROOM.back + 0.62 };
const SHELVES = { z: 1.0, half: 0.88, deep: 0.31, levels: [0.08, 0.47, 0.84, 1.21, 1.58, 1.956], thick: 0.024 };

/**
 * The long lights whose source one does not see: each a flat strip, from its middle half of it along `along` and half
 * of its width along `across`, shining to along × across
 */
export interface Strip {
  at: Triple;
  along: Triple;
  across: Triple;
}
const under = (level: number, side: -1 | 1): Strip => ({ at: [ROOM.right - SHELVES.deep + 0.05, (SHELVES.levels[level] ?? 0) - 0.002, SHELVES.z + (side * SHELVES.half) / 2], along: [0, 0, 0.39], across: [-0.008, 0, 0] });
export const STRIPS: Record<'cove' | 'sofa' | 'shelf' | 'passage', Strip[]> = {
  /** On a ledge under the ceiling, along the red wall */
  cove: [{ at: [(ROOM.left + ROOM.right) / 2, 2.962, ROOM.back + 0.075], along: [3.8, 0, 0], across: [0, 0, -0.02] }],
  /** Behind the sofa, upwards */
  sofa: [{ at: [SOFA.x, 0.5, ROOM.back + 0.05], along: [0.98, 0, 0], across: [0, 0, -0.02] }],
  /** Under two of the shelves, downwards */
  shelf: [under(3, -1), under(3, 1), under(5, -1), under(5, 1)],
  /** Upright on the back of the red wall, beside the opening: it washes the passage's far wall */
  passage: [{ at: [0.72, 1.3, PASSAGE.front - 0.04], along: [0, 1.0, 0], across: [0.02, 0, 0] }]
};
export const STRIP_NAMES = ['cove', 'sofa', 'shelf', 'passage'] as const;

/** Begun anew for each room: every renderer is given the same planks */
let random = seeded(7);
/** Wood no other board shows: another place in the picture */
const somewhere = (): [number, number] => [random(), random()];
const board = (size: Triple, along: 0 | 1 | 2, round = 0.003): BufferGeometry => box(size, { along, covers: 0.9, from: somewhere(), round });
const plank = (from: Triple, to: Triple, along: 0 | 1 | 2, round = 0.003): BufferGeometry => between(from, to, { along, covers: 0.9, from: somewhere(), round });
const wall: BoxOptions = { round: 0, covers: 1.4 };

/** The place at a share (0 to 1) of the way from the first point to the last */
function along(points: Triple[], share: number): Triple {
  const t = share * (points.length - 1);
  const k = Math.min(points.length - 2, Math.floor(t));
  const [a, b]: [Triple, Triple] = [points[k] ?? [0, 0, 0], points[k + 1] ?? [0, 0, 0]];
  return each((i) => mix(a[i], b[i], t - k));
}

function floor(kit: Kit, m: Materials): void {
  const { left, right, back, front } = ROOM;
  kit.add(m.under, between([left - THICK, -0.2, back - THICK], [right + THICK, -0.004, front + THICK], { round: 0 }));
  kit.add(m.under, between([PASSAGE.left - THICK, -0.2, PASSAGE.back - THICK], [right + THICK, -0.004, back - THICK], { round: 0 }));
  // Herringbone: planks six times as long as wide, turned by 45°; each a flat top whose edges are taken off
  const [wide, times] = [0.115, 6];
  const [x, z] = [(wide * times) / 2 - 0.0004, wide / 2 - 0.0004];
  const [a, b, deep] = [x - 0.0013, z - 0.0013, -0.0016];
  const [top, foot]: [Triple[], Triple[]] = [
    [[-a, 0, b], [a, 0, b], [a, 0, -b], [-a, 0, -b]],
    [[-x, deep, z], [x, deep, z], [x, deep, -z], [-x, deep, -z]]
  ];
  const sides = [0, 1, 2, 3].map((i) => [foot[i], foot[(i + 1) % 4], top[(i + 1) % 4], top[i]].flatMap((point) => (point ? [point] : [])));
  for (let k = -80; k <= 80; k++)
    for (let turn = -8; turn <= 8; turn++)
      for (const upright of [false, true]) {
        const [u, v] = upright ? [k + times + 0.5 + turn * times * 2, k + 1 - times / 2] : [k + times / 2 + turn * times * 2, k + 0.5];
        const [px, pz] = [(u - v) * Math.SQRT1_2 * wide, (u + v) * Math.SQRT1_2 * wide];
        const reach = 0.29;
        const seen = pz > back ? px > left - reach && px < right + reach && pz < front + reach : px > PASSAGE.left - reach && px < right + reach && pz > PASSAGE.back - reach;
        if (!seen) continue;
        const [tone, warm] = [random(0.76, 1.14), random(-0.05, 0.05)];
        const shape = dyed(laid(faces([top, ...sides]), { along: 0, covers: 0.9, from: somewhere() }), [tone * (1 + warm), tone, tone * (1 - warm * 1.4)]);
        kit.add(m.floor, shape, { at: [px, random(-0.0003, 0.0003), pz], turn: [0, -Math.PI / 4 - (upright ? Math.PI / 2 : 0), 0] });
      }
}

function walls(kit: Kit, m: Materials): void {
  const { left, right, back, front, high } = ROOM;
  const [low, top] = [-0.2, high + THICK];
  // The red wall, white on its other side, with the opening
  const middle = back - THICK / 2;
  for (const [material, z0, z1] of [[m.red, middle, back], [m.white, back - THICK, middle]] satisfies [Material, number, number][]) {
    kit.add(material, between([left - THICK, low, z0], [OPENING.left, top, z1], wall));
    kit.add(material, between([OPENING.right, low, z0], [right + THICK, top, z1], wall));
    kit.add(material, between([OPENING.left, OPENING.high, z0], [OPENING.right, top, z1], wall));
  }
  // The passage: its far wall blue-green, the others white
  kit.add(m.far, between([PASSAGE.left - THICK, low, PASSAGE.back - THICK], [right + THICK, top, PASSAGE.back], wall));
  kit.add(m.white, between([PASSAGE.left - THICK, low, PASSAGE.back], [PASSAGE.left, top, back - THICK], wall));
  kit.add(m.white, between([right, low, PASSAGE.back], [right + THICK, top, back - THICK], wall));
  kit.add(m.ceiling, between([PASSAGE.left, PASSAGE.high, PASSAGE.back], [right, top, back - THICK], wall));
  // The ledge that hides the light under the ceiling
  kit.add(m.white, between([left, 2.92, back], [right, 2.95, back + 0.17], { round: 0.003, covers: 1.4 }));
  kit.add(m.white, between([left, 2.95, back + 0.15], [right, 2.995, back + 0.17], { round: 0.003, covers: 1.4 }));
  kit.add(m.white, between([left - THICK, low, front], [right + THICK, top, front + THICK], wall));
  kit.add(m.white, between([right, low, back], [right + THICK, top, front], wall));
  kit.add(m.ceiling, between([left, high, back], [right, top, front], wall));
  // Round the window
  kit.add(m.white, between([left - THICK, low, back], [left, top, WINDOW.from], wall));
  kit.add(m.white, between([left - THICK, low, WINDOW.to], [left, top, front], wall));
  kit.add(m.white, between([left - THICK, low, WINDOW.from], [left, WINDOW.low - 0.03, WINDOW.to], wall));
  kit.add(m.white, between([left - THICK, WINDOW.high, WINDOW.from], [left, top, WINDOW.to], wall));
  // Skirting boards
  const skirt = (from: Triple, to: Triple): void => kit.add(m.painted, between(from, to, { round: 0.005 }));
  const [tall, deep] = [0.085, 0.014];
  const lined = 0.06;
  skirt([left, 0, back], [OPENING.left - lined, tall, back + deep]);
  skirt([OPENING.right + lined, 0, back], [right, tall, back + deep]);
  skirt([PASSAGE.left, 0, PASSAGE.back], [right, tall, PASSAGE.back + deep]);
  skirt([PASSAGE.left, 0, PASSAGE.back + deep], [PASSAGE.left + deep, tall, PASSAGE.front]);
  skirt([right - deep, 0, PASSAGE.back + deep], [right, tall, PASSAGE.front]);
  // The opening's lining
  const [z0, z1] = [back - THICK - 0.012, back + 0.012];
  skirt([OPENING.left - lined, 0, z0], [OPENING.left + 0.012, OPENING.high + lined, z1]);
  skirt([OPENING.right - 0.012, 0, z0], [OPENING.right + lined, OPENING.high + lined, z1]);
  skirt([OPENING.left + 0.012, OPENING.high - 0.012, z0], [OPENING.right - 0.012, OPENING.high + lined, z1]);
  skirt([right - deep, 0, back + deep], [right, tall, front]);
  skirt([left, 0, back + deep], [left + deep, tall, front]);
  skirt([left + deep, 0, front - deep], [DOOR.left - 0.07, tall, front]);
  skirt([DOOR.right + 0.07, 0, front - deep], [right - deep, tall, front]);
}

function windowParts(kit: Kit, m: Materials): void {
  const { from, to, low, high } = WINDOW;
  const x = ROOM.left - 0.1;
  kit.add(m.oak, plank([ROOM.left - THICK - 0.03, low - 0.034, from - 0.05], [ROOM.left + 0.17, low, to + 0.05], 2, 0.006));
  const bar = (a: Triple, b: Triple): void => kit.add(m.steel, between(a, b, { round: 0.003 }));
  const [wide, deep, transom] = [0.042, 0.03, 2.34];
  bar([x - deep, low, from], [x + deep, low + wide, to]);
  bar([x - deep, high - wide, from], [x + deep, high, to]);
  bar([x - deep * 0.8, transom - wide / 2, from], [x + deep * 0.8, transom + wide / 2, to]);
  const bays = 4;
  for (let i = 0; i <= bays; i++) {
    const z = mix(from + wide / 2, to - wide / 2, i / bays);
    bar([x - deep, low + wide, z - wide / 2], [x + deep, high - wide, z + wide / 2]);
  }
  for (let i = 0; i < bays; i++) {
    const [z0, z1] = [mix(from, to, i / bays), mix(from, to, (i + 1) / bays)];
    for (const [y0, y1] of [[low + 0.01, transom], [transom, high - 0.01]] satisfies [number, number][])
      kit.add(m.pane, faces([[[x, y0, z1], [x, y0, z0], [x, y1, z0], [x, y1, z1]]]).setAttribute('uv', sheet(() => [0, 0, 0], 1, 1).getAttribute('uv')));
  }
  // The handle of the middle bay
  kit.add(m.brass, rod([[x + deep, 1.12, 0], [x + deep + 0.045, 1.12, 0], [x + deep + 0.05, 1.1, 0], [x + deep + 0.05, 1.0, 0]], 0.008, 20, 10));

  // The curtains, drawn aside, on a rod
  const rail = ROOM.left + 0.13;
  const above = high + 0.12;
  kit.add(m.brushed, rod([[rail, above, from - 0.5], [rail, above, to + 0.5]], 0.011, 1, 12));
  for (const end of [from - 0.5, to + 0.5]) kit.add(m.brass, new SphereGeometry(0.022, 20, 12), { at: [rail, above, end] });
  for (const z of [from - 0.42, to + 0.42]) kit.add(m.brushed, rod([[ROOM.left, above, z], [rail, above, z]], 0.007, 1, 8));
  const hung = (middle: number, width: number, seed: number): void => {
    const uneven = noise(seed, 32);
    const folds = Math.round(width / 0.075);
    kit.add(
      m.curtain,
      sheet(
        (u, v) => {
          const y = mix(above - 0.015, 0.015, v);
          const phase = u * folds * Math.PI * 2 + (uneven(u * 9 + 3, v * 3 + 2) - 0.5) * 2.2 * v;
          const swing = mix(0.022, 0.05, smooth(0, 0.7, v)) * (0.65 + 0.7 * uneven(u * folds * 0.5 + 2, 9));
          return [rail + Math.sin(phase) * swing, y, middle + (u - 0.5) * width * mix(0.9, 1.1, v) + Math.cos(phase) * 0.012 + (uneven(u * 4 + 11, v * 5) - 0.5) * 0.03 * v];
        },
        folds * 9,
        26,
        [width * 6, 10]
      )
    );
  };
  hung(from - 0.24, 0.5, 3);
  hung(to + 0.25, 0.54, 4);
}

/** What stands on the window's board: it catches the first of the sun */
function onTheSill(kit: Kit, m: Materials): void {
  const y = WINDOW.low;
  const x = ROOM.left + 0.075;
  const bottle = (material: Material, z: number, high: number, wide: number, neck: number): void => {
    const thick = 0.0032;
    const outside: [number, number][] = [[wide * 0.86, 0], [wide, 0.008], [wide, high * 0.56], [wide * 0.9, high * 0.66], [neck * 1.15, high * 0.78], [neck, high * 0.84], [neck, high * 0.965]];
    const lip: [number, number][] = [[neck * 1.28, high * 0.97], [neck * 1.28, high]];
    const inside: [number, number][] = [[neck - thick, high], [neck - thick, high * 0.84], [neck * 1.15 - thick, high * 0.775], [wide * 0.9 - thick, high * 0.655], [wide - thick, high * 0.555], [wide - thick, 0.016], [wide * 0.6, 0.009], [0, 0.013]];
    kit.add(material, turned([[0, 0.003], [wide * 0.7, 0.002], ...outside, ...lip, ...inside], 40), { at: [x + random(-0.02, 0.02), y + 0.0005, z] });
  };
  bottle(m.blue, -1.95, 0.27, 0.036, 0.013);
  bottle(m.amber, -1.81, 0.19, 0.045, 0.015);
  bottle(m.green, -1.65, 0.31, 0.04, 0.0125);
  // A brass candlestick with a candle, at the other end
  const stick: [number, number][] = [[0, 0], [0.05, 0], [0.052, 0.004], [0.048, 0.009], [0.016, 0.018], [0.0085, 0.03], [0.0085, 0.052], [0.015, 0.06], [0.0085, 0.068], [0.0075, 0.12], [0.014, 0.13], [0.025, 0.136], [0.026, 0.14], [0.013, 0.142], [0.013, 0.137], [0, 0.137]];
  kit.add(m.brass, turned(stick, 48), { at: [x, y, 1.95] });
  kit.add(m.wax, turned([[0, 0], [0.011, 0], [0.0106, 0.12], [0.009, 0.128], [0.004, 0.126], [0, 0.124]], 24), { at: [x, y + 0.137, 1.95] });
  kit.add(m.steel, rod([[0, 0.12, 0], [0.001, 0.136, 0.001]], 0.0009, 3, 6), { at: [x, y + 0.137, 1.95] });
}

function sofa(kit: Kit, m: Materials): void {
  const g = kit.group({ at: [SOFA.x, 0, SOFA.z] });
  const [wide, deep] = [2.16, 0.92];
  for (const x of [-0.96, 0.96]) for (const z of [-0.36, 0.36]) g.add(m.walnut, turned([[0, 0], [0.013, 0], [0.021, 0.13], [0, 0.13]], 20), { at: [x, 0, z] });
  g.add(m.sofa, cushion([wide - 0.1, 0.17, deep - 0.06], { square: 14, folds: 0.003, seed: 3, cuts: 16 }), { at: [0, 0.205, 0] });
  for (const side of [-1, 1]) {
    g.add(m.sofa, cushion([0.83, 0.185, 0.7], { square: 5.5, folds: 0.009, seed: 5 + side, cuts: 16 }), { at: [side * 0.418, 0.355, 0.085], turn: [0.02, side * 0.006, 0] });
    g.add(m.sofa, cushion([0.83, 0.47, 0.2], { square: 4.4, folds: 0.013, seed: 9 + side, cuts: 16 }), { at: [side * 0.418, 0.63, -0.24], turn: [-0.2, side * -0.012, 0] });
    g.add(m.sofa, cushion([0.19, 0.44, deep], { square: 7, folds: 0.005, seed: 13 + side, cuts: 16 }), { at: [side * (wide / 2 - 0.095), 0.36, 0] });
  }
  g.add(m.sofa, cushion([wide - 0.2, 0.62, 0.15], { square: 9, folds: 0.004, seed: 17, cuts: 16 }), { at: [0, 0.45, -0.375], turn: [-0.08, 0, 0] });
  g.add(m.teal, pillow(0.47, 0.17, 21), { at: [-0.66, 0.65, -0.02], turn: [-0.36, 0.32, 0.06] });
  g.add(m.mustard, pillow(0.4, 0.15, 22), { at: [-0.37, 0.61, 0.07], turn: [-0.42, 0.1, -0.12] });
  g.add(m.teal, pillow(0.45, 0.17, 23), { at: [0.7, 0.64, -0.02], turn: [-0.34, -0.34, -0.05] });
  // A blanket over the arm, its ends hanging
  const uneven = noise(29, 24);
  g.add(
    m.wool,
    sheet(
      (u, v) => {
        const along = v * 1.18 - 0.44;
        const [half, top] = [0.115, 0.597];
        // Up one side of the arm, over it, and down the other
        const bend = Math.PI * half * 0.5;
        const [x, y] = along < -bend ? [-half, top - half - (-bend - along)] : along > bend ? [half, top - half - (along - bend)] : [Math.sin(along / half) * half * 0.98, top - half + Math.cos(along / half) * half];
        const wave = Math.sin(u * 16 + v * 2) * 0.007 + (uneven(u * 6 + 2, v * 9 + 2) - 0.5) * 0.02;
        const away = Math.sign(x || 1) * Math.max(0, wave + 0.006) * smooth(0, 0.1, Math.abs(x));
        return [x + away, y + Math.max(0, wave) * 0.5 + 0.003, (u - 0.5) * 0.44 + 0.12 + (uneven(v * 5, u * 3 + 7) - 0.5) * 0.02];
      },
      26,
      44,
      [2, 5]
    ),
    { at: [wide / 2 - 0.095, 0, 0] }
  );
}

function mirror(kit: Kit, m: Materials): void {
  const g = kit.group({ at: [SOFA.x, 1.72, ROOM.back], turn: [Math.PI / 2, 0, 0] });
  g.add(m.mirror, turned([[0, 0.022], [0.4, 0.022]].map(([r = 0, y = 0]): [number, number] => [r, y]).toReversed(), 96));
  g.add(m.brushed, new TorusGeometry(0.405, 0.012, 10, 80), { at: [0, 0.02, 0], turn: [Math.PI / 2, 0, 0] });
  g.add(m.walnut, turned([[0, 0.001], [0.4, 0.001], [0.4, 0.016], [0, 0.016]], 64));
}

/** The low table with glass, metal and fruit on it */
function table(kit: Kit, m: Materials): void {
  const g = kit.group({ at: [-1.5, 0, -1.4] });
  const top = 0.38;
  const [wide, deep] = [1.12, 0.62];
  // An oval board, its under edge cut back
  const outline: [number, number][] = [[0, top - 0.026], [0.47, top - 0.026], [0.498, top - 0.012], [0.5, top - 0.005], [0.496, top], [0, top]];
  g.add(m.walnut, laid(turned(outline, 80).scale(wide, 1, deep), { along: 0, covers: 0.9, from: [0.31, 0.4] }));
  for (const [x, z] of [[-0.38, -0.15], [0.38, -0.15], [-0.38, 0.15], [0.38, 0.15]] satisfies [number, number][])
    g.add(m.walnut, turned([[0, 0], [0.011, 0], [0.019, top - 0.026], [0, top - 0.026]], 20), { at: [x, 0, z], turn: [Math.sign(z) * -0.12, 0, Math.sign(x) * 0.12] });

  // A vase of clear glass, water in it, and a branch
  const vase = g.group({ at: [-0.3, top + 0.0005, -0.07] });
  const [r, high, thick] = [0.052, 0.21, 0.0035];
  const outside = curved([[r * 0.8, 0.004], [r * 1.06, 0.05], [r * 1.02, 0.1], [r * 0.72, 0.165], [r * 0.8, high]], 22);
  const inside = curved([[r * 0.8 - thick, high], [r * 0.72 - thick, 0.165], [r * 1.02 - thick, 0.1], [r * 1.06 - thick, 0.05], [r * 0.72, 0.016], [0, 0.014]], 26);
  vase.add(m.clear, turned([[0, 0.002], [r * 0.7, 0], ...outside, ...inside], 56));
  // The water keeps a hair's breadth from the glass: what touches has two surfaces in one place
  const level = 0.105;
  const wet = inside.filter(([, y]) => y < level).map(([x, y]): [number, number] => [Math.max(0, x - 0.0004), y + 0.0004]).toReversed();
  const [edge = 0] = wet.at(-1) ?? [];
  vase.add(m.water, turned([...wet, [edge, level], [edge - 0.003, level - 0.0008], [0, level - 0.0008]], 56));
  const twig = seeded(43);
  for (let branch = 0; branch < 3; branch++) {
    const angle = branch * 2.2 + 0.6;
    const reach = 0.1 + branch * 0.045;
    const points: Triple[] = [[-Math.sin(angle) * 0.028, 0.022, -Math.cos(angle) * 0.028], [0, 0.17, 0], [Math.sin(angle) * reach * 0.5, 0.31, Math.cos(angle) * reach * 0.5], [Math.sin(angle) * reach, 0.43 + branch * 0.04, Math.cos(angle) * reach]];
    vase.add(m.bark, rod(points, 0.0019, 18, 6));
    for (let i = 0; i < 13; i++) {
      const at = along(points, 0.36 + (i / 13) * 0.62);
      vase.add(m.outside, leaf(twig(0.036, 0.052), twig(0.026, 0.036), { bend: twig(0.1, 0.7), fold: 0.2, across: 2, along: 4, seed: i }), { at, turn: [twig(-0.9, 0.1), i * 2.4 + twig(-0.4, 0.4), twig(-0.3, 0.3)] });
    }
  }

  // A stemmed glass, empty
  const bowl = curved([[0.0045, 0.092], [0.022, 0.102], [0.0385, 0.135], [0.0375, 0.175], [0.0315, 0.21]], 20);
  const within = curved([[0.0304, 0.21], [0.0364, 0.175], [0.0374, 0.135], [0.0205, 0.104], [0, 0.0985]], 20);
  g.add(m.clear, turned([[0, 0.0006], [0.031, 0], [0.0325, 0.0008], [0.031, 0.002], [0.012, 0.0045], [0.0042, 0.012], [0.0032, 0.04], [0.0034, 0.08], ...bowl, ...within], 56), { at: [0.4, top + 0.0005, 0.02] });

  // A ball of solid glass on the books
  const pile = g.group({ at: [0.17, top, -0.13], turn: [0, 0.35, 0] });
  const [first, second] = [m.books[1], m.books[4]];
  if (first) book(pile, m, first, [0.24, 0.03, 0.17], { at: [0, 0.0155, 0] });
  if (second) book(pile, m, second, [0.21, 0.022, 0.15], { at: [0.006, 0.042, 0.004], turn: [0, -0.22, 0] });
  pile.add(m.solid, new SphereGeometry(0.036, 48, 32), { at: [0.01, 0.0895, 0] });

  // Lemons in a bowl of brass
  const dish = g.group({ at: [0.02, top, 0.1] });
  const hollow = curved([[0.033, 0.004], [0.075, 0.016], [0.108, 0.045], [0.119, 0.07]], 18);
  const back = curved([[0.1165, 0.07], [0.105, 0.0465], [0.073, 0.019], [0, 0.0085]], 18);
  dish.add(m.brass, turned([[0, 0.001], [0.028, 0.001], [0.03, 0], [0.033, 0.0008], ...hollow, [0.1185, 0.0715], ...back], 72));
  for (const [x, z, y, turn] of [[-0.036, 0.014, 0.043, 0.4], [0.036, 0.026, 0.043, 2.1], [0.006, -0.04, 0.044, 1.2]] satisfies [number, number, number, number][]) {
    const lemon = curved([[0, -0.042], [0.006, -0.039], [0.016, -0.031], [0.0275, -0.01], [0.0275, 0.01], [0.016, 0.031], [0.0065, 0.039], [0.005, 0.044], [0, 0.045]], 22);
    dish.add(m.lemon, turned(lemon, 26), { at: [x, y, z], turn: [Math.PI / 2 - 0.12, turn, 0] });
  }
}

/** A book lying down: [length, thickness, depth], its spine towards +z */
function book(kit: Kit, m: Materials, cover: Material, [long, thick, deep]: Triple, put: { at: Triple; turn?: Triple }): void {
  const g = kit.group(put);
  const board = 0.0022;
  for (const side of [-1, 1]) g.add(cover, box([long, board, deep], { round: 0 }), { at: [0, side * (thick / 2 - board / 2), 0] });
  g.add(cover, box([long, thick, board * 1.6], { round: 0 }), { at: [0, 0, deep / 2 - board * 0.8] });
  g.add(m.paper, box([long - 0.006, thick - board * 2, deep - 0.006], { round: 0 }), { at: [0, 0, 0.001] });
}

function plant(kit: Kit, m: Materials, at: Triple, turn: number, scale: number): void {
  const g = kit.group({ at, turn: [0, turn, 0], scale });
  g.add(m.glazed, turned([[0, 0], [0.13, 0], [0.142, 0.008], [0.172, 0.3], [0.176, 0.318], [0.17, 0.324], [0.162, 0.32], [0.158, 0.27], [0, 0.27]], 56));
  g.add(m.soil, turned([[0, 0.29], [0.1, 0.286], [0.16, 0.278]].map(([r = 0, y = 0]): [number, number] => [r, y]).toReversed(), 32));
  const grow = seeded(19);
  const stems: { points: Triple[]; leaves: number }[] = [
    { points: [[0, 0.27, 0], [0.03, 0.7, 0.02], [0.1, 1.2, 0.1], [0.16, 1.72, 0.12]], leaves: 13 },
    { points: [[0.03, 0.27, 0.03], [0.1, 0.55, 0.12], [0.26, 0.92, 0.27], [0.36, 1.26, 0.32]], leaves: 9 },
    { points: [[-0.03, 0.27, 0.02], [-0.1, 0.6, 0.12], [-0.22, 0.98, 0.32], [-0.3, 1.36, 0.42]], leaves: 9 }
  ];
  for (const { points, leaves } of stems) {
    g.add(m.bark, rod(points, 0.0095, 30, 9));
    for (let i = 0; i < leaves; i++) {
      const at = along(points, mix(0.34, 1, i / (leaves - 1)));
      const round = i * 2.4 + grow(-0.3, 0.3);
      const length = mix(0.3, 0.17, i / leaves) * grow(0.85, 1.15);
      const rise = mix(0.1, 1.05, (i / leaves) ** 1.6) + grow(-0.12, 0.12);
      const one = g.group({ at, turn: [-rise, round, 0] });
      const stalk = 0.055;
      one.add(m.leaf, rod([[0, 0, 0], [0, 0.004, stalk * 0.5], [0, 0, stalk + 0.01]], 0.0032, 4, 6));
      one.add(m.leaf, leaf(length, length * 0.62, { bend: grow(0.4, 1.1), fold: grow(0.12, 0.3), wave: 0.12, across: 6, along: 12, seed: i }), { at: [0, 0, stalk] });
    }
  }
}

function lamp(kit: Kit, m: Materials): void {
  const g = kit.group({ at: [LAMP[0], 0, LAMP[2]] });
  g.add(m.brushed, turned([[0, 0], [0.14, 0], [0.142, 0.004], [0.138, 0.012], [0.03, 0.02], [0.011, 0.035], [0.009, 0.06], [0.009, LAMP[1] - 0.09], [0, LAMP[1] - 0.09]], 56));
  g.add(m.brass, turned([[0, 0], [0.017, 0], [0.017, 0.045], [0.012, 0.05], [0, 0.05]], 28), { at: [0, LAMP[1] - 0.09, 0] });
  const [low, high] = [LAMP[1] - 0.12, LAMP[1] + 0.15];
  g.add(m.shade, turned([[0.205, low], [0.135, high]], 72, 0.12));
  for (const [r, y] of [[0.205, low], [0.135, high]] satisfies [number, number][]) g.add(m.brushed, new TorusGeometry(r, 0.0022, 6, 72), { at: [0, y, 0], turn: [Math.PI / 2, 0, 0] });
  for (const angle of [0, 2.094, 4.189]) g.add(m.brushed, rod([[0, high - 0.03, 0], [Math.sin(angle) * 0.143, high - 0.03, Math.cos(angle) * 0.143]], 0.0016, 1, 6));
  g.add(m.brushed, rod([[0.012, LAMP[1] - 0.06, 0], [0.034, LAMP[1] - 0.03, 0], [0.04, LAMP[1] + 0.05, 0], [0, high - 0.03, 0]], 0.0016, 14, 6));
}

/** The lantern's cord and rings; its paper, which glows, is the light's own (index.ts) */
function lantern(kit: Kit, m: Materials): void {
  const [x, y, z] = LANTERN;
  kit.add(m.steel, rod([[x, y + 0.24, z], [x, ROOM.high, z]], 0.0025, 1, 8));
  kit.add(m.painted, turned([[0, 0], [0.028, 0.002], [0.045, 0.03], [0.045, 0.034], [0, 0.034]], 32), { at: [x, ROOM.high - 0.034, z] });
}

function shelves(kit: Kit, m: Materials): void {
  const g = kit.group({ at: [ROOM.right, 0, SHELVES.z] });
  const { half, deep, levels, thick } = SHELVES;
  const high = 1.98;
  for (const z of [-half, 0, half]) g.add(m.oak, plank([-deep, 0, z - thick / 2], [-0.002, high, z + thick / 2], 1));
  for (const y of levels) g.add(m.oak, plank([-deep + 0.002, y, -half + thick / 2], [-0.004, y + thick, half - thick / 2], 2));
  // What hides the strips of light under the shelves
  for (const level of [3, 5]) g.add(m.oak, plank([-deep + 0.002, (levels[level] ?? 0) - 0.022, -half + thick / 2], [-deep + 0.014, levels[level] ?? 0, half - thick / 2], 2));
  const stock = seeded(61);
  /** Books side by side from z on, as many as fit; the last ones lean */
  const row = (level: number, from: number, to: number): void => {
    let z = from;
    const base = (levels[level] ?? 0) + thick;
    let lean = 0;
    while (z < to) {
      const [wide, tall, back] = [stock(0.014, 0.042), stock(0.19, 0.285), stock(0.13, 0.2)];
      const cover = m.books[Math.floor(stock(0, m.books.length))];
      if (!cover || z + wide > to) break;
      if (to - z < 0.1) lean = 0.16;
      // Standing: its spine to the room (-x), its length up
      book(g, m, cover, [tall, wide, back], { at: [-deep + 0.03 + stock(0, 0.012) + back / 2, base + (tall / 2) * Math.cos(lean) + 0.001, z + wide / 2 + (tall / 2) * Math.sin(lean)], turn: [Math.PI / 2 - lean, 0, 0] });
      z += wide + 0.0012;
    }
  };
  // (a book is made lying with its spine to +z: turned so that the spine looks at the room)
  row(1, -half + 0.03, -0.2);
  row(2, 0.03, 0.66);
  row(3, -half + 0.03, -0.32);
  row(4, 0.2, half - 0.05);
  row(0, 0.03, 0.5);
  const on = (level: number): number => (levels[level] ?? 0) + thick;
  g.add(m.clay, turned(curved([[0.001, 0], [0.05, 0], [0.085, 0.07], [0.075, 0.13], [0.032, 0.17], [0.036, 0.2]], 30).concat(curved([[0.031, 0.2], [0.027, 0.17], [0.06, 0.12]], 8)), 48), { at: [-0.16, on(2), -0.6] });
  g.add(m.dark, turned(curved([[0.001, 0], [0.045, 0], [0.062, 0.05], [0.05, 0.12], [0.02, 0.2], [0.019, 0.25]], 30).concat([[0.015, 0.25], [0.015, 0.2]]), 48), { at: [-0.17, on(2), -0.36] });
  g.add(m.glazed, turned(curved([[0.001, 0], [0.04, 0], [0.09, 0.05], [0.115, 0.11]], 20).concat(curved([[0.11, 0.11], [0.085, 0.052], [0.001, 0.012]], 16)), 56), { at: [-0.16, on(3), 0.32] });
  g.add(m.mirror, new SphereGeometry(0.062, 48, 32), { at: [-0.18, on(4) + 0.062, -0.5] });
  g.add(m.brass, new TorusGeometry(0.055, 0.017, 20, 56), { at: [-0.18, on(4) + 0.072, -0.22], turn: [0, 0.5, 0] });
  g.add(m.clear, turned([[0, 0], [0.038, 0], [0.04, 0.003], [0.04, 0.12], [0.037, 0.12], [0.037, 0.007], [0, 0.007]], 48), { at: [-0.15, on(1) + 0.0005, 0.2] });
  g.add(m.clear, turned([[0, 0], [0.038, 0], [0.04, 0.003], [0.04, 0.12], [0.037, 0.12], [0.037, 0.007], [0, 0.007]], 48), { at: [-0.18, on(1) + 0.0005, 0.33] });
  g.add(m.glazed, turned([[0, 0], [0.05, 0], [0.055, 0.004], [0.055, 0.19], [0.05, 0.193], [0.05, 0.02], [0, 0.02]], 48), { at: [-0.15, high, -0.55] });
  book(g, m, m.books[3] ?? m.paper, [0.26, 0.03, 0.19], { at: [-0.16, high + 0.0155, 0.45], turn: [0, 1.4, 0] });
  book(g, m, m.books[0] ?? m.paper, [0.24, 0.024, 0.17], { at: [-0.16, high + 0.0435, 0.44], turn: [0, 1.6, 0] });
}

/** An easy chair of oak */
function chair(kit: Kit, m: Materials, cloth: Material, at: Triple, turn: number): void {
  const g = kit.group({ at, turn: [0, turn, 0] });
  for (const x of [-0.33, 0.33]) {
    g.add(m.oak, turned([[0, 0], [0.013, 0], [0.018, 0.54], [0, 0.54]], 16), { at: [x, 0, 0.3] });
    g.add(m.oak, turned([[0, 0], [0.013, 0], [0.018, 0.56], [0, 0.56]], 16), { at: [x, 0, -0.32], turn: [-0.16, 0, 0] });
    g.add(m.oak, board([0.055, 0.022, 0.74], 2, 0.009), { at: [x, 0.55, -0.02], turn: [0.03, 0, 0] });
    g.add(m.oak, board([0.022, 0.05, 0.64], 2, 0.005), { at: [x, 0.3, -0.02], turn: [0.1, 0, 0] });
    g.add(m.oak, board([0.022, 0.5, 0.034], 1, 0.005), { at: [x * 0.86, 0.6, -0.42], turn: [-0.3, 0, 0] });
  }
  for (const [y, z] of [[0.33, 0.28], [0.27, -0.3], [0.8, -0.48]] satisfies [number, number][]) g.add(m.oak, board([0.66, 0.045, 0.02], 0, 0.005), { at: [0, y, z] });
  g.add(cloth, cushion([0.6, 0.12, 0.62], { square: 6, folds: 0.006, seed: 33, cuts: 14 }), { at: [0, 0.385, 0], turn: [0.1, 0, 0] });
  g.add(cloth, cushion([0.6, 0.55, 0.12], { square: 5, folds: 0.007, seed: 35, cuts: 14 }), { at: [0, 0.66, -0.35], turn: [-0.3, 0, 0] });
}

function rug(kit: Kit, m: Materials): void {
  const g = kit.group({ at: [-1.45, 0, -1.2], turn: [0, 0.03, 0] });
  const [wide, deep, thick] = [3.0, 2.05, 0.011];
  const uneven = noise(37, 12);
  g.add(m.rug, sheet((u, v) => {
    const edge = Math.min(u * wide, (1 - u) * wide, v * deep, (1 - v) * deep);
    return [(u - 0.5) * wide, 0.0015 + thick * Math.sqrt(smooth(0, 0.02, edge)) + 0.004 * uneven(u * 9, v * 7) * smooth(0, 0.08, edge), (0.5 - v) * deep];
  }, 60, 40));
  const thread = seeded(39);
  for (const side of [-1, 1])
    for (let i = 0; i < 88; i++) {
      const z = ((i + 0.5) / 88 - 0.5) * (deep - 0.02);
      const [x, end] = [side * (wide / 2 - 0.004), thread(0.045, 0.062)];
      const lean = thread(-0.012, 0.012);
      const [a, b]: [number, number] = [0.0032, 0.0014];
      // A tuft: a strip that rises in the middle, two faces along it
      g.add(m.fringe, faces([
        [[x, 0.002, z - a], [x + side * end, 0.001, z + lean - b], [x + side * end, 0.002, z + lean], [x, 0.006, z]],
        [[x, 0.006, z], [x + side * end, 0.002, z + lean], [x + side * end, 0.001, z + lean + b], [x, 0.002, z + a]]
      ].map((face): Triple[] => (side < 0 ? face.toReversed() : face).map(([px = 0, py = 0, pz = 0]): Triple => [px, py, pz]))).setAttribute('uv', sheet(() => [0, 0, 0], 2, 1).getAttribute('uv')));
    }
}

/** The wall one looks back at: a door, a print, a low bench under it */
function front(kit: Kit, m: Materials): void {
  const z = ROOM.front;
  const [x0, x1, high] = [DOOR.left, DOOR.right, 2.05];
  kit.add(m.painted, between([x0, 0.006, z - 0.022], [x1, high, z - 0.002], { round: 0.002 }));
  for (const [y0, y1] of [[0.14, 0.92], [1.06, 1.93]] satisfies [number, number][]) {
    kit.add(m.painted, between([x0 + 0.12, y0, z - 0.03], [x1 - 0.12, y1, z - 0.02], { round: 0.006 }));
    kit.add(m.painted, between([x0 + 0.155, y0 + 0.035, z - 0.036], [x1 - 0.155, y1 - 0.035, z - 0.028], { round: 0.004 }));
  }
  const trim = (a: Triple, b: Triple): void => kit.add(m.painted, between(a, b, { round: 0.005 }));
  trim([x0 - 0.07, 0, z - 0.035], [x0 - 0.004, high + 0.07, z]);
  trim([x1 + 0.004, 0, z - 0.035], [x1 + 0.07, high + 0.07, z]);
  trim([x0 - 0.004, high + 0.004, z - 0.035], [x1 + 0.004, high + 0.07, z]);
  kit.add(m.brass, rod([[x0 + 0.06, 1.0, z - 0.022], [x0 + 0.06, 1.0, z - 0.065], [x0 + 0.075, 1.0, z - 0.072], [x0 + 0.17, 1.0, z - 0.072]], 0.0085, 24, 12));
  kit.add(m.brass, turned([[0, 0], [0.024, 0], [0.024, 0.005], [0, 0.005]], 28), { at: [x0 + 0.06, 1.0, z - 0.022], turn: [-Math.PI / 2, 0, 0] });

  const [px, py, wide, tall] = [-0.9, 1.6, 0.78, 1.0];
  kit.add(m.print, sheet((u, v) => [px + (0.5 - u) * wide, py + (v - 0.5) * tall, z - 0.012], 1, 1));
  for (const side of [-1, 1]) {
    kit.add(m.walnut, board([0.018, tall + 0.036, 0.024], 1, 0.002), { at: [px + side * (wide / 2 + 0.009), py, z - 0.012] });
    kit.add(m.walnut, board([wide, 0.018, 0.024], 0, 0.002), { at: [px, py + side * (tall / 2 + 0.009), z - 0.012] });
  }
  const bench = kit.group({ at: [-0.9, 0, z - 0.2] });
  bench.add(m.oak, board([1.25, 0.032, 0.34], 0, 0.006), { at: [0, 0.43, 0] });
  for (const x of [-0.54, 0.54]) for (const dz of [-0.12, 0.12]) bench.add(m.oak, turned([[0, 0], [0.012, 0], [0.018, 0.415], [0, 0.415]], 18), { at: [x, 0, dz], turn: [dz * -0.6, 0, Math.sign(x) * 0.09] });
  bench.add(m.dark, turned(curved([[0.001, 0], [0.07, 0], [0.12, 0.09], [0.1, 0.19], [0.045, 0.25], [0.05, 0.28]], 34).concat(curved([[0.044, 0.28], [0.039, 0.25], [0.08, 0.2]], 8)), 56), { at: [-0.4, 0.446, 0] });
  book(bench, m, m.books[2] ?? m.paper, [0.27, 0.026, 0.2], { at: [0.28, 0.4595, 0.0], turn: [0, 0.2, 0] });
  book(bench, m, m.books[5] ?? m.paper, [0.23, 0.032, 0.16], { at: [0.29, 0.4885, 0.0], turn: [0, -0.15, 0] });
}

/** A branch before the window: the low sun draws its leaves on the wall */
function branch(kit: Kit, m: Materials): void {
  const g = kit.group({ at: [ROOM.left - 1.5, 0, 0.6], scale: [1, 1.12, 1.3] });
  const grow = seeded(77);
  const limbs: Triple[][] = [
    [[0.1, 1.5, 3.1], [0, 2.0, 1.9], [-0.05, 2.3, 0.7], [0.1, 2.42, -0.6], [0.05, 2.3, -1.6]],
    [[0, 2.0, 1.9], [0.2, 1.82, 1.2], [0.25, 1.75, 0.5], [0.3, 1.55, -0.15]],
    [[-0.05, 2.3, 0.7], [-0.25, 2.62, 0.1], [-0.3, 2.8, -0.6]],
    [[0.1, 1.5, 3.1], [0.15, 1.35, 2.3], [0.3, 1.32, 1.6], [0.35, 1.2, 1.05]]
  ];
  limbs.forEach((points, i) => {
    g.add(m.bark, rod(points, i === 0 ? 0.013 : 0.007, 40, 7));
    const leaves = [58, 40, 34, 38][i] ?? 0;
    for (let k = 0; k < leaves; k++) {
      const [x, y, z] = along(points, grow(0.06, 1));
      const at: Triple = [x + grow(-0.1, 0.1), y + grow(-0.13, 0.08), z + grow(-0.1, 0.1)];
      const length = grow(0.075, 0.125);
      g.add(m.outside, leaf(length, length * 0.55, { bend: grow(0.2, 0.9), fold: 0.25, across: 2, along: 5, seed: k }), { at, turn: [grow(0.2, 1.3), grow(0, 6.28), grow(-0.5, 0.5)] });
    }
  });
}

/** The passage: a bench with a cushion where it goes on behind the red wall, a tall jar before the far wall */
function passage(kit: Kit, m: Materials): void {
  const { left, back } = PASSAGE;
  const g = kit.group({ at: [left + 0.42, 0, -5.0] });
  g.add(m.oak, board([0.62, 0.035, 1.9], 2, 0.006), { at: [0, 0.36, 0] });
  for (const x of [-0.24, 0.24]) for (const z of [-0.84, 0.84]) g.add(m.oak, turned([[0, 0], [0.014, 0], [0.02, 0.345], [0, 0.345]], 16), { at: [x, 0, z] });
  g.add(m.sofa, cushion([0.62, 0.13, 1.88], { square: 7, folds: 0.006, seed: 51, cuts: 14 }), { at: [0, 0.44, 0] });
  g.add(m.mustard, pillow(0.45, 0.17, 52), { at: [-0.12, 0.7, -0.6], turn: [-0.3, 1.2, 0] });
  const jar = curved([[0.001, 0], [0.12, 0], [0.2, 0.22], [0.19, 0.44], [0.085, 0.62], [0.1, 0.72]], 34).concat(curved([[0.088, 0.72], [0.073, 0.62], [0.15, 0.48]], 8));
  kit.add(m.clay, turned(jar, 56), { at: [0.55, 0, back + 0.42] });
  kit.add(m.glazed, turned(jar, 48), { at: [0.98, 0, back + 0.34], scale: 0.62 });
}

/** What shines of the strips: a flat face each, by the light it belongs to */
function strips(kit: Kit, m: Materials): void {
  for (const name of STRIP_NAMES)
    for (const { at, along: a, across: b } of STRIPS[name]) {
      const corner = (i: number, j: number): Triple => each((k) => at[k] + a[k] * i + b[k] * j);
      kit.add(m.strips[name], faces([[corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)]]).setAttribute('uv', sheet(() => [0, 0, 0], 1, 1).getAttribute('uv')));
    }
}

export function furnish(kit: Kit, m: Materials): void {
  random = seeded(7);
  for (const make of [floor, walls, windowParts, onTheSill, sofa, mirror, table, lamp, lantern, shelves, rug, front, branch, passage, strips]) make(kit, m);
  plant(kit, m, [-3.6, 0, -2.75], 0.2, 1.15);
  plant(kit, m, [-3.65, 0, 3.2], 2.1, 0.95);
  chair(kit, m, m.teal, [-3.0, 0, 1.0], 2.5);
  chair(kit, m, m.mustard, [0.5, 0, -0.75], -1.85);
}

/** Where one can be, in x and z, wall to wall: the room, the opening and the passage; and how high it is there */
export const AREAS: Area[] = [ROOM, { left: OPENING.left, right: OPENING.right, back: PASSAGE.front, front: ROOM.back, high: OPENING.high, through: true }, PASSAGE];

/** What one does not walk through: its middle and half its sides on the floor, and its height, above which the eye passes */
export const OBSTACLES: Obstacle[] = [
  { x: SOFA.x, z: SOFA.z - 0.05, halfX: 1.1, halfZ: 0.52, high: 0.9 },
  { x: -1.5, z: -1.4, halfX: 0.56, halfZ: 0.31, high: 0.62 },
  { x: -3.6, z: -2.75, halfX: 0.22, halfZ: 0.22, high: 2.0 },
  { x: -3.65, z: 3.2, halfX: 0.2, halfZ: 0.2, high: 1.7 },
  { x: LAMP[0], z: LAMP[2], halfX: 0.2, halfZ: 0.2, high: 1.7 },
  { x: ROOM.right - 0.16, z: SHELVES.z, halfX: 0.17, halfZ: 0.9, high: 2.2 },
  { x: -3.0, z: 1.0, halfX: 0.38, halfZ: 0.38, high: 0.95 },
  { x: 0.5, z: -0.75, halfX: 0.38, halfZ: 0.38, high: 0.95 },
  { x: -0.9, z: ROOM.front - 0.2, halfX: 0.63, halfZ: 0.18, high: 0.75 },
  { x: PASSAGE.left + 0.42, z: -5.0, halfX: 0.33, halfZ: 0.97, high: 0.8 },
  { x: 0.7, z: PASSAGE.back + 0.4, halfX: 0.42, halfZ: 0.22, high: 0.8 }
];
