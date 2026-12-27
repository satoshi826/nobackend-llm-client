// The letters of a text object as closed splines, laid out in lines, boxes or along a curve as Blender does it. The
// built-in font is Inter (src/lib/sandbox/bpy-letters.json, written by scripts/bpy-diff/inter.py): Blender's own states
// no license to copy it by
import { pathOf, type Path } from './constraint-path';
import { evalNotes } from './eval-notes';
import { readFont, type Drawn, type Face, type Outline } from './font';
import { arr, obj } from './gltfread';
import { add, f32, f32v, invert, length, mul, scale, sub, transformDir, type Vec3 } from './math';
import { newFormat, newSpline, Obj, unsupported, type BezierPoint, type CharFormat, type Spline, type TextBox, type TextCurve, type VectorFont } from './scene';

/** Tabs go to the next multiple of this, at size 1 */
const TAB = 2;
/** Kerning is said in this part of a character's width */
const KERNING = 1 / 40;
/** How far under its place an underline is, at size 1 */
const UNDER = 0.05;

// Fonts ---------------------------------------------------------------------------------------------------------

let source: string | undefined;
let builtIn: Face | undefined;
/** Gives the built-in font's outlines (bpy-letters.json's text), which are read when a text first needs them */
export function setFont(json: string | undefined): void {
  if (json !== source) builtIn = undefined;
  source = json;
}

/** Each character has how far it moves the next, and its outlines: L or C and the way from the point before, for a point on it or a control point */
function inter(): Face {
  if (source === undefined) throw unsupported('Text without its font, which did not load,', 'Run the script again.');
  const glyphs = new Map(Object.entries(obj(JSON.parse(source))));
  const outline = (text: string): Outline => {
    let [x, y] = [0, 0];
    return { cubic: true, points: Array.from(text.matchAll(/([LC])(-?\d+),?(-?\d+)/g), ([, type, dx, dy]) => ({ on: type === 'L', x: (x += Number(dx)), y: (y += Number(dy)) })) };
  };
  return {
    name: 'Bfont Regular',
    // So that a capital is as tall as in Blender's font, and a line reaches as far
    low: -437, high: 1748, ascent: 1748, descent: 437,
    has: (c) => glyphs.has(c),
    draw: (c) => {
      const g = glyphs.get(c);
      return g === undefined ? undefined : { advance: Number(arr(g)[0]), outlines: arr(g).slice(1).map((o) => outline(String(o))) };
    }
  };
}
const own = (): Face => (builtIn ??= inter());

const faces = new WeakMap<Uint8Array, Face | null>();
/** What a font's file holds; the built-in one where there is no file, or none that can be read */
export function faceOf(font: VectorFont | null): Face {
  if (!font?.bytes) return own();
  if (!faces.has(font.bytes)) faces.set(font.bytes, readFont(font.bytes) ?? null);
  return faces.get(font.bytes) ?? own();
}

// Lines ---------------------------------------------------------------------------------------------------------

/** A character, at size 1 */
interface Letter {
  char: string;
  format: CharFormat;
  drawn: Drawn | undefined;
  /** Of the font's units */
  unit: number;
  width: number;
  kerned: number;
  /** How far the next one is, less what a last one leaves out */
  step: number;
}
interface Line {
  letters: Letter[];
  /** Where each starts */
  pens: number[];
  width: number;
  /** It goes on in the next one: the box was too narrow */
  wrapped: boolean;
}
interface Laid {
  box: TextBox;
  lines: Line[];
}

function lettersOf(c: TextCurve): Letter[] {
  const missing = new Set<string>();
  const letters = Array.from(c.body, (char, i): Letter => {
    const format = c.formats.get(i) ?? newFormat();
    const font = faceOf(format.bold ? (format.italic ? c.fontBoldItalic : c.fontBold) : format.italic ? c.fontItalic : c.font);
    const small = format.smallCaps && char !== char.toUpperCase();
    const shown = char === '\t' || char === '\n' ? ' ' : small ? char.toUpperCase() : char;
    const face = font.has(shown) ? font : own();
    const drawn = face.draw(shown);
    if (!drawn) missing.add(char);
    const unit = (small ? c.smallCaps : 1) / (face.high - face.low);
    const width = (drawn?.advance ?? 0) * unit;
    // Closer than 1, a character takes that share of its width
    const kerned = format.kerning * KERNING * width;
    const step = width * Math.min(c.spaceCharacter, 1) + (char === ' ' ? width * (c.spaceWord - 1) : 0) + kerned;
    return { char, format, drawn, unit, width, kerned, step };
  });
  if (missing.size) evalNotes.add(`Warning: the text "${c.name}" has letters that none of the fonts here has, and is drawn without them: ${[...missing].slice(0, 8).join(' ')}. Give it a font that has them, from a file: curve.font = bpy.data.fonts.load(path).`);
  return letters;
}

/** The next line of a text that no box may be too narrow for, unless a word alone is */
function lineFrom(letters: Letter[], from: number, wide: number, spaced: number, closer: number): { line: Line; next: number } {
  const pens: number[] = [];
  let [x, width] = [0, 0];
  /** After the last space or hyphen */
  let word: { end: number; width: number } | undefined;
  for (let i = from; i < letters.length; i++) {
    const l = letters[i];
    if (!l || l.char === '\n') return { line: { letters: letters.slice(from, i), pens, width, wrapped: false }, next: i + 1 };
    // A space or a hyphen may reach out of the box
    if (wide && word && l.char !== ' ' && l.char !== '-' && x + l.width > wide) return { line: { letters: letters.slice(from, word.end), pens: pens.slice(0, word.end - from), width: word.width, wrapped: true }, next: word.end };
    pens.push(x);
    // What closer characters take from a space comes back where the line is broken at it
    if (l.char === ' ') word = { end: i + 1, width: width + l.width * (1 - closer) };
    if (l.char === '-') word = { end: i + 1, width };
    x = width = l.char === '\t' ? (Math.floor(x / TAB) + 1) * TAB : x + l.step;
    if (l.char !== '\t') x += spaced;
  }
  return { line: { letters: letters.slice(from), pens, width, wrapped: false }, next: letters.length + 1 };
}

/** What is added after each character where they are further apart than 1: that much of half an em */
const wider = (c: TextCurve): number => Math.max(c.spaceCharacter - 1, 0) / 2;

/** The lines in each box; `more` where there was no room for all */
function layOut(c: TextCurve, letters: Letter[], size: number): { laid: Laid[]; more: boolean } {
  const spaced = wider(c);
  const laid: Laid[] = [];
  let next = 0;
  for (const [k, box] of c.boxes.entries()) {
    const last = k === c.boxes.length - 1;
    const room = box.height ? Math.max(1, Math.floor(f32(box.height / f32(size * c.spaceLine)))) : last && c.overflow === 'TRUNCATE' ? 1 : Infinity;
    const lines: Line[] = [];
    while (next <= letters.length && (lines.length < room || (last && c.overflow === 'NONE'))) {
      const { line, next: after } = lineFrom(letters, next, box.width / size, spaced, Math.min(c.spaceCharacter, 1));
      lines.push(line);
      next = after;
    }
    laid.push({ box, lines });
  }
  return { laid, more: next <= letters.length };
}

/** The size at which it is all in its boxes, no larger than its own */
function fittingSize(c: TextCurve, letters: Letter[]): number {
  if (c.overflow !== 'SCALE' || c.boxes.some((b) => !b.width)) return c.size;
  const fits = (size: number): boolean => {
    const { laid, more } = layOut(c, letters, size);
    // Without a height, each paragraph has to be one line
    return !more && laid.every(({ box, lines }) => lines.every((l) => l.width * size <= box.width && (box.height > 0 || !l.wrapped)));
  };
  if (fits(c.size)) return c.size;
  let [low, high] = [0, c.size];
  for (let i = 0; i < 24; i++) {
    const mid = (low + high) / 2;
    if (fits(mid)) low = mid;
    else high = mid;
  }
  return low;
}

/** The last letter that counts in a line's width: the space or the hyphen it was broken at does not */
const lastOf = ({ letters: all, wrapped }: Line): number => all.length - (wrapped ? 2 : 1);

/** Spreads a line over the width it has */
function spread(c: TextCurve, line: Line, wide: number): Line {
  const rest = wide - line.width;
  const last = lastOf(line);
  // Before these it is wider
  const gaps = line.letters.map((l, i) => (c.alignX === 'FLUSH' ? i > 0 : c.alignX === 'JUSTIFY' && line.wrapped && l.char === ' ' && i <= last));
  // A hyphen it was broken at takes its share, which shows nowhere
  const count = gaps.filter((gap, i) => gap && i <= last).length + (c.alignX === 'JUSTIFY' && line.wrapped && line.letters.at(-1)?.char === '-' ? 1 : 0);
  if (!count) return line;
  let moved = 0;
  return { ...line, width: wide, pens: line.pens.map((pen, i) => pen + (gaps[i] ? (moved += rest / count) : moved)) };
}

/** How far above the first baseline of a box its place is */
function topOf(c: TextCurve, { box, lines }: Laid, size: number): number {
  const { ascent, descent, low, high } = faceOf(c.font);
  const [up, down] = [ascent / (high - low), descent / (high - low)];
  const below = (lines.length - 1) * c.spaceLine;
  const [room, first] = [box.height, box.height ? size : 0];
  switch (c.alignY) {
    case 'TOP':
      return first - up * size;
    case 'TOP_BASELINE':
      return 0;
    case 'CENTER':
      return first - room / 2 + ((below + down - up) / 2) * size;
    case 'BOTTOM_BASELINE':
      return first - room + below * size;
    case 'BOTTOM':
      return first - room + (below + down) * size;
  }
}

// Outlines ------------------------------------------------------------------------------------------------------

/** Where what is drawn of a letter goes, from where it starts on the baseline */
type Put = (x: number, y: number) => Vec3;
const pair = ([a, b]: [number, number], f: (x: number) => Vec3): [Vec3, Vec3] => [f(a), f(b)];

/** The splines of each letter, which are filled together. o: the object they are drawn in, which counts where they go along a curve */
export function letters(c: TextCurve, o?: Obj): Spline[][] {
  const all = lettersOf(c);
  const size = fittingSize(c, all);
  const path = c.followCurve ? pathOf(c.followCurve) : undefined;
  // As the text's object sees it
  const long = path && c.followCurve ? path.length * length(transformDir(o ? mul(invert(o.matrixWorld), c.followCurve.matrixWorld) : c.followCurve.matrixWorld, [1, 0, 0])) : 0;
  const { laid: boxes } = layOut(c, all, size);
  const longest = Math.max(...boxes.flatMap((b) => b.lines.map((l) => l.width)));
  return boxes.flatMap((laid) => {
    const top = laid.box.y + c.offsetY + topOf(c, laid, size);
    return laid.lines.flatMap((plain, row) => {
      const line = laid.box.width ? spread(c, plain, laid.box.width / size) : plain;
      const y = top - row * c.spaceLine * size;
      const puts = path ? alongPath(c, line, path, { long, longest }, size, y) : inBox(c, line, laid.box, size, y);
      const last = lastOf(line);
      let under: [Vec3, Vec3] | undefined;
      return line.letters.flatMap((l, i): Spline[][] => {
        const put = puts[i];
        const next = line.letters[i + 1]?.format.underline ? puts[i + 1] : undefined;
        if (!put) return [];
        const drawn = (l.char === '\t' ? [] : (l.drawn?.outlines ?? [])).filter((o) => o.points.length > 1).map((o) => spline(c, o, l.format, size, (px, py) => put((px + py * c.shear) * l.unit * size, py * l.unit * size)));
        if (!l.format.underline) under = undefined;
        else {
          const high = (c.underlinePosition - UNDER) * size;
          const heights: [number, number] = [high - c.underlineHeight * size, high];
          // It goes on into the next one's: they meet halfway
          const end = (i === last ? l.width : l.width * Math.min(c.spaceCharacter, 1) + l.kerned + wider(c)) * size;
          const left = under ?? pair(heights, (h) => put(0, h));
          under = pair(heights, (h) => (next ? between(put(end, h), next(0, h), 1 / 2) : put(end, h)));
          return [drawn, [underline(c, l.format, left, under)]].filter((x) => x.length);
        }
        return drawn.length ? [drawn] : [];
      });
    });
  });
}

function inBox(c: TextCurve, line: Line, box: TextBox, size: number, y: number): Put[] {
  const free = box.width - line.width * size;
  const start = box.x + c.offsetX + { LEFT: 0, JUSTIFY: 0, FLUSH: 0, CENTER: free / 2, RIGHT: free }[c.alignX];
  return line.pens.map((pen) => (px, py) => [f32(start + pen * size + px), f32(y + py), 0]);
}

/** Each letter from where it starts on the curve, turned as the curve goes at its middle; what is longer than the curve is drawn together */
function alongPath(c: TextCurve, line: Line, path: Path, { long, longest }: { long: number; longest: number }, size: number, y: number): Put[] {
  const [width, most] = [(line.width + wider(c)) * size, (longest + wider(c)) * size];
  const share = most > long || c.alignX === 'FLUSH' ? long / (most || 1) : 1;
  const free = long - width * share;
  const start = c.offsetX * size + { LEFT: 0, JUSTIFY: 0, FLUSH: 0, CENTER: free / 2, RIGHT: free }[c.alignX];
  return line.pens.map((pen, i) => {
    const half = ((line.letters[i]?.width ?? 0) * size * share) / 2;
    const from = start + pen * size * share;
    // What is past its ends stays there
    const t = (x: number) => Math.max(0, Math.min(1, x / (long || 1)));
    const co = scale(path.at(t(from)).co, long / (path.length || 1));
    const way = wayOf(path, t(from + half));
    return (px, py) => {
      const [x, yy] = add(co, add(scale(way, px), scale([-way[1], way[0], 0], y + py)));
      return [f32(x), f32(yy), 0];
    };
  });
}

/** Which way letters go at a place of a path: as a smooth curve among its points would (a uniform cubic B-spline), seen from above */
function wayOf(path: Path, t: number): Vec3 {
  const { stops, cyclic } = path;
  const { i, share } = path.place(t);
  const s = Math.max(0, Math.min(1, share));
  const last = stops.length - 1;
  const stop = (k: number): Vec3 => stops[cyclic ? (k + last) % last : Math.max(0, Math.min(last, k))]?.co ?? [0, 0, 0];
  const shares = [-((1 - s) ** 2), 3 * s * s - 4 * s, -3 * s * s + 2 * s + 1, s * s];
  const [x, y] = shares.reduce<Vec3>((sum, w, k) => add(sum, scale(stop(i + k - 1), w)), [0, 0, 0]);
  const far = Math.hypot(x, y) || 1;
  return [x / far, y / far, 0];
}

function underline(c: TextCurve, format: CharFormat, [a, d]: [Vec3, Vec3], [b, e]: [Vec3, Vec3]): Spline {
  const points = [a, b, e, d].map((co) => ({ co: [...co, 1] satisfies [number, number, number, number], radius: 1, tilt: 0 }));
  return { ...newSpline('POLY', c.resolutionU), points, useCyclicU: true, useSmooth: false, materialIndex: format.materialIndex };
}

const THIRD = 1 / 3;
const between = (a: Vec3, b: Vec3, t: number): Vec3 => f32v(add(a, scale(sub(b, a), t)));
/** How near the handle before a point has to be to the line on, for the outline to be smooth there, at size 1 */
const NEAR = 1e-3;
const isSmooth = (a: Vec3, p: Vec3, b: Vec3, size: number): boolean => {
  const [u, v] = [sub(p, a), sub(b, p)];
  return u[0] * v[0] + u[1] * v[1] > 0 && Math.abs(u[0] * v[1] - u[1] * v[0]) < NEAR * size * Math.hypot(...v);
};

/** An outline as Bézier curves, whatever kind the font has */
function spline(c: TextCurve, { cubic, points: given }: Outline, format: CharFormat, size: number, put: Put): Spline {
  // Between two control points of quadratic curves lies a point that the font does not say
  const all = cubic ? given : given.flatMap((p, i) => {
    const next = given[(i + 1) % given.length] ?? p;
    return p.on || next.on ? [p] : [p, { x: (p.x + next.x) / 2, y: (p.y + next.y) / 2, on: true }];
  });
  const points = all.map((p) => ({ on: p.on, co: put(p.x, p.y) }));
  const bezierPoints = points.flatMap((p, i): BezierPoint[] => {
    if (!p.on) return [];
    const [before, after] = [points.at(i - 1) ?? p, points[(i + 1) % points.length] ?? p];
    const handle = (q: typeof p): Vec3 => (q.on ? between(p.co, q.co, THIRD) : cubic ? q.co : between(p.co, q.co, 2 * THIRD));
    const [handleLeft, handleRight] = [handle(before), handle(after)];
    const curved = !before.on && !after.on && isSmooth(handleLeft, p.co, handleRight, size) ? 'ALIGNED' : 'FREE';
    return [{ co: p.co, handleLeft, handleRight, handleLeftType: before.on ? 'VECTOR' : curved, handleRightType: after.on ? 'VECTOR' : curved, radius: 1, tilt: 0 }];
  });
  return { ...newSpline('BEZIER', c.resolutionU), bezierPoints, useCyclicU: true, materialIndex: format.materialIndex };
}
