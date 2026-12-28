// The letters of a text object as closed splines, laid out in lines, boxes or along a curve as Blender does it. The
// built-in font is Inter (src/lib/sandbox/bpy-letters.json, written by scripts/bpy-diff/inter.py): Blender's own states
// no license to copy it by
import { pathOf, type Path } from './constraint-path';
import { evalNotes } from './eval-notes';
import { readFont, type Drawn, type Face, type Outline } from './font';
import { arr, obj } from './gltfread';
import { add, f32, f32v, invert, length, mul, scale, sub, transformDir, type Vec3 } from './math';
import { newFormat, newSpline, Obj, unsupported, type BezierPoint, type CharFormat, type Spline, type TextBox, type TextCurve, type VectorFont } from './scene';

/** Kerning is said in this part of a character's width */
const KERNING = 1 / 40;
/** How far under its place an underline is, at size 1 */
const UNDER = 0.05;
/** By how much of an em characters are apart for each 1 of spacing above 1 */
const SPREAD = 0.5;
/** How far apart the places are that a tab goes to, at size 1 */
const TAB = 2;
/** How near the size that fits is searched for, at size 1 */
const ENOUGH = 1e-4;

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
  /** Its font lacks it: one from a file draws a frame */
  lacking: boolean;
  format: CharFormat;
  drawn: Drawn | undefined;
  /** Of the font's units */
  unit: number;
  width: number;
  kerned: number;
  /** How far the next one is, less what a last one leaves out */
  step: number;
}
/** Where a letter starts on its line, and how many words end before it */
interface Place {
  x: number;
  line: number;
  word: number;
}
interface Line {
  box: TextBox;
  /** Which one of its box's lines it is */
  row: number;
  /** Its first letter, and the one after its last */
  from: number;
  to: number;
  /** Without what stands after its last letter, and with it: the space or the hyphen it was broken at, or the room the letter leaves */
  width: number;
  whole: number;
  /** Among how many places Justify shares out what is free */
  gaps: number;
  /** It goes on in the next one: the box was too narrow */
  wrapped: boolean;
}
interface Laid {
  places: Place[];
  lines: Line[];
  /** The box more text would go on in */
  next: TextBox | undefined;
}

function lettersOf(c: TextCurve): Letter[] {
  // Blender draws a box for what a font from a file lacks, and takes other fonts of its own for what the built-in one lacks: bpy has none of those
  const [boxed, left] = [new Set<string>(), new Set<string>()];
  const letters = Array.from(c.body, (char, i): Letter => {
    const format = c.formats.get(i) ?? newFormat();
    const font = faceOf(format.bold ? (format.italic ? c.fontBoldItalic : c.fontBold) : format.italic ? c.fontItalic : c.font);
    const small = format.smallCaps && char !== char.toUpperCase();
    const shown = char === '\t' || char === '\n' ? ' ' : small ? char.toUpperCase() : char;
    const drawn = font.draw(shown);
    const lacking = !font.has(shown);
    if (lacking) (drawn ? boxed : left).add(char);
    const unit = (small ? c.smallCaps : 1) / (font.high - font.low);
    const width = (drawn?.advance ?? 0) * unit;
    // Closer than 1, a character takes that share of its width
    const kerned = format.kerning * KERNING * width;
    const step = width * Math.min(c.spaceCharacter, 1) + kerned + (char === ' ' ? (width + kerned) * (c.spaceWord - 1) : 0);
    return { char, lacking, format, drawn, unit, width, kerned, step };
  });
  const some = (chars: Set<string>): string => [...chars].slice(0, 8).join(' ');
  if (boxed.size) evalNotes.add(`Warning: the text "${c.name}" has letters that its font lacks, drawn as boxes as in Blender: ${some(boxed)}. Give it a font that has them, from a file: curve.font = bpy.data.fonts.load(path).`);
  if (left.size) evalNotes.add(`Warning: the text "${c.name}" has letters that the built-in font lacks here, and is drawn without them: ${some(left)}. Give it a font that has them, from a file: curve.font = bpy.data.fonts.load(path).`);
  return letters;
}

/** What is added after each character where they are further apart than 1 */
const wider = (c: TextCurve): number => Math.max(c.spaceCharacter - 1, 0) * SPREAD;

/** How many lines a box with a height has room for */
const roomIn = (c: TextCurve, box: TextBox, size: number): number => (box.height && c.spaceLine > 0 ? Math.max(1, Math.floor(box.height / (size * c.spaceLine) + 1e-6)) : Infinity);

/** Where the letter after another starts */
const onward = (c: TextCurve, { char, step }: Letter, x: number): number => (char === '\t' ? (Math.floor(f32(x) / TAB) + 1) * TAB : x + step + wider(c));

/**
 * Where a line ends: after a newline, after the last space or hyphen up to the letter that is too far, or with the text.
 * to: the letter after its last. The text's first letter breaks nothing, and a word with no such place before its end
 * stays whole. The end of the text is looked at too, like a letter without a width: a last one needs the room it leaves
 */
function endOf(c: TextCurve, letters: Letter[], from: number, room: number): { to: number; tooFar?: number; last?: boolean } {
  let [x, to] = [0, 0];
  for (let i = from; i <= letters.length; i++) {
    const l = letters[i];
    if (l?.char === '\n') return { to: i + 1 };
    if (i && (l?.char === ' ' || l?.char === '-')) to = i + 1;
    if (to && x + (l?.width ?? 0) > room) return { to, tooFar: i };
    if (l) x = onward(c, l, x);
  }
  return { to: letters.length, last: true };
}

/**
 * All lines of a text, from box to box where one is full, the rest in the last, and then where the letters are on them.
 * At a break Blender's text shows this of the letter before it:
 * - it lies on the line that is broken, even where it ended the one before. It then has a line of its own
 * - a blank there, after which the letter that was too far had begun another word, ends a word twice
 * - Justify counts the spaces up to the letter that was too far, and those of this letter and the break again
 */
function layOut(c: TextCurve, letters: Letter[], size: number, narrow = true): Laid {
  const lines: Line[] = [];
  /** The letters before a break: the line they lie on, and the letter that was too far */
  const twice = new Map<number, { line: number; tooFar: number }>();
  let [boxed, row] = [0, 0];
  const boxAt = (k: number): TextBox => c.boxes[k] ?? { x: 0, y: 0, width: 0, height: 0 };
  const spaces = (from: number, to: number): number => letters.slice(from, to).filter((l) => l.char === ' ').length;
  const add = (from: number, to: number, wrapped: boolean, counted: number): void => {
    // Of a space it is broken at neither side is a gap
    const gaps = Math.max(0, counted + (letters[to - 1]?.char === ' ' ? -2 : 1));
    lines.push({ box: boxAt(boxed), row: row++, from, to, width: 0, whole: 0, gaps, wrapped });
    if (boxed < c.boxes.length - 1 && row >= roomIn(c, boxAt(boxed), size)) [boxed, row] = [boxed + 1, 0];
  };
  for (let from = 0, done = false; !done; ) {
    const { width } = boxAt(boxed);
    const { to, tooFar, last = false } = endOf(c, letters, from, narrow && width ? width / size : Infinity);
    if (tooFar === undefined) add(from, to, false, 0);
    else {
      const before = to - 2;
      twice.set(before, { line: lines.length, tooFar });
      if (before < from) add(from, from, letters[before]?.char !== '\n', spaces(from, tooFar) + spaces(before, from));
      add(from, to, true, before < from ? spaces(from, to) : spaces(from, tooFar) + spaces(before, to));
    }
    from = to;
    done = last;
  }

  const places: Place[] = [];
  const blank = (i: number): boolean => i < 0 || /^[ \t\n]$/.test(letters[i]?.char ?? '');
  let word = 0;
  lines.forEach((line, n) => {
    let x = 0;
    letters.slice(line.from, line.to).forEach((l, k) => {
      const i = line.from + k;
      const again = twice.get(i);
      if (blank(i)) word += Number(!blank(i - 1)) + Number(!!again && !(blank(again.tooFar) && blank(again.tooFar - 1)));
      places.push({ x, line: again?.line ?? n, word });
      x = onward(c, l, x);
    });
    // What it ends with counts in the whole width alone, but for the part of its width that characters closer than 1 leave out, as in Blender
    if (line !== lines.at(-1)) x = places[line.to - 1]?.x ?? 0;
    const broken = line.wrapped ? letters[line.to - 1] : undefined;
    line.width = x - wider(c) + (broken?.width ?? 0) * Math.max(0, 1 - c.spaceCharacter);
    line.whole = x + (broken?.step ?? 0);
  });
  return { places, lines, next: boxAt(boxed) };
}

/** The largest size at which it is all in its boxes, up to its own */
function fittingSize(c: TextCurve, letters: Letter[]): number {
  const last = c.boxes.at(-1);
  if (c.overflow !== 'SCALE' || !last) return c.size;
  const { lines, places } = layOut(c, letters, c.size);
  if (c.boxes.length === 1 && (!last.height || lines.length === 1)) {
    // The lines stay as they were typed. Where one would have been broken, that character counts with its width alone, whatever the spacing, as in Blender
    let [longest, sofar] = [0, 0];
    for (const { to, whole, wrapped } of lines) {
      sofar += wrapped ? (places[to - 1]?.x ?? 0) + (letters[to - 1]?.width ?? 0) : whole;
      longest = Math.max(longest, sofar);
      if (!wrapped) sofar = 0;
    }
    return last.width && longest ? Math.min(c.size, last.width / longest) : c.size;
  }
  const fits = (size: number): boolean => layOut(c, letters, size).lines.every((l) => l.box !== last || l.row < roomIn(c, last, size));
  if (fits(c.size)) return c.size;
  // Halved from where as many lines as now would fit the last box. It ends early, as in Blender, whose text is a little smaller than it could be
  let [small, large] = [last.height / (lines.length * c.spaceLine), c.size];
  while (large - small > ENOUGH * c.size ** 2) {
    const size = (small + large) / 2;
    if (fits(size)) small = size;
    else large = size;
  }
  return small;
}

/** Spreads the lines over the width their boxes have */
function spread(c: TextCurve, letters: Letter[], laid: Laid, size: number): Laid {
  if (!c.boxes[0]?.width || (c.alignX !== 'JUSTIFY' && c.alignX !== 'FLUSH')) return laid;
  const { places, lines } = laid;
  const moves: number[] = [];
  const wide = ({ box }: Line): number => box.width / size;
  if (c.alignX === 'FLUSH') places.forEach((p, i) => {
    const l = lines[p.line];
    if (l) moves[i] = ((i - l.from) * (wide(l) - l.width)) / Math.max(1, l.to - l.from - (l === lines.at(-1) ? 1 : 2));
  });
  // Justify widens the spaces of a line up to its break alike, by what is free on the line that its first letter lies on
  else for (const { from, to, wrapped } of lines) {
    if (!wrapped) continue;
    const line = lines[places[from]?.line ?? 0];
    // Where that line counts no gaps, Blender divides by 0 and the letters after the first space are infinitely far away: here they keep their places
    const share = line?.gaps ? (wide(line) - line.width) / line.gaps : 0;
    for (let i = from, moved = 0; i < to; i++) moves[i] = letters[i]?.char === ' ' && i < to - 1 ? (moved += share) : moved;
  }
  return { ...laid, places: places.map((p, i) => ({ ...p, x: p.x + (moves[i] ?? 0) })), lines: lines.map((l) => (moves[l.to - 1] ? { ...l, width: wide(l) } : l)) };
}

/** How far above the first of n baselines of a box its place is */
function topOf(c: TextCurve, box: TextBox, n: number, size: number): number {
  const { ascent, descent, low, high } = faceOf(c.font);
  const [up, down] = [ascent / (high - low), descent / (high - low)];
  const below = (n - 1) * c.spaceLine;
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

/** A text in its boxes: where its letters are, how high each line is, and how many of the letters there is room for */
interface Setting extends Laid {
  size: number;
  letters: Letter[];
  heights: number[];
  shown: number;
  /** Of those, without the space or the hyphen the last line was broken at */
  drawn: number;
}
function settingOf(c: TextCurve): Setting {
  const letters = lettersOf(c);
  const size = fittingSize(c, letters);
  // Made smaller for the width alone, a text keeps its lines
  const laid = layOut(c, letters, size, size === c.size || c.boxes.some((b) => b.height));
  const { places, lines } = laid;
  const last = c.boxes.at(-1);
  const cut = c.overflow === 'TRUNCATE' && last;
  const room = cut ? roomIn(c, last, size) : Infinity;
  // Of the last box whole lines are cut off, all but its first; without a height, all that would not fit on that one
  const over = cut ? lines.findIndex((l, i) => (l.box === last && l.row >= room) || (lines[i - 1]?.wrapped && !lines[i - 1]?.box.height)) : -1;
  const [first] = lines;
  // Blender takes the heights of the boxes for none where the text ends in one without, or is one line that is too long
  const long = lines.length === 1 && first && first.box.width && first.whole * size > first.box.width;
  const free = long || !laid.next?.height;
  const heights = lines.map(({ box, row }) => {
    // A letter that got a line of its own in the next box counts that one here
    const [top, end] = [lines.findIndex((l) => l.box === box), lines.findLastIndex((l) => l.box === box)];
    const n = free ? lines.length : Math.max(end, places[(lines[end]?.to ?? 0) - 1]?.line ?? 0) - (places[lines[top]?.from ?? 0]?.line ?? top) + 1;
    return box.y + c.offsetY + topOf(c, free ? { ...box, height: 0 } : box, box === last ? Math.min(n, room) : n, size) - row * c.spaceLine * size;
  });
  const shown = lines[over]?.from ?? letters.length;
  return { ...spread(c, letters, laid, size), size, letters, heights, shown, drawn: shown - (lines[over - 1]?.wrapped ? 1 : 0) };
}

// Outlines ------------------------------------------------------------------------------------------------------

/** Where what is drawn of a letter goes, from where it starts on the baseline */
type Put = (x: number, y: number) => Vec3;
const pair = ([a, b]: [number, number], f: (x: number) => Vec3): [Vec3, Vec3] => [f(a), f(b)];

/** The splines of each letter, which are filled together. o: the object they are drawn in, which counts where they go along a curve */
export function letters(c: TextCurve, o?: Obj): Spline[][] {
  const { size, letters: all, places, lines, heights, drawn } = settingOf(c);
  const path = c.followCurve ? pathOf(c.followCurve) : undefined;
  // As the text's object sees it
  const long = path && c.followCurve ? path.length * length(transformDir(o ? mul(invert(o.matrixWorld), c.followCurve.matrixWorld) : c.followCurve.matrixWorld, [1, 0, 0])) : 0;
  const longest = Math.max(...lines.map((l) => l.width));
  const puts = all.slice(0, drawn).map((l, i): Put | undefined => {
    const place = places[i];
    const line = place && lines[place.line];
    const y = place && heights[place.line];
    // The end of a line shows nothing, not even its underline
    if (!line || y === undefined || l.char === '\n') return undefined;
    return path ? alongPath(c, l, place.x, line, path, { long, longest }, size, y) : inBox(c, place.x, line, size, y);
  });
  let under: [Vec3, Vec3] | undefined;
  return all.flatMap((l, i): Spline[][] => {
    const put = puts[i];
    if (!put) {
      under = undefined;
      return [];
    }
    const row = places[i]?.line ?? 0;
    const line = lines[row];
    const goesOn = places[i + 1]?.line === row;
    const next = goesOn && all[i + 1]?.format.underline ? puts[i + 1] : undefined;
    const outlines = outlinesOf(c, l, size, put);
    if (!l.format.underline) under = undefined;
    else {
      const high = (c.underlinePosition - UNDER) * size;
      const heights: [number, number] = [high - c.underlineHeight * size, high];
      // The last letter that counts in a line's width: the space or the hyphen it was broken at does not
      const last = line && i === line.to - (line.wrapped || all[line.to - 1]?.char === '\n' ? 2 : 1);
      // It goes on into the next one's: they meet halfway
      const end = (last ? l.width : l.width * Math.min(c.spaceCharacter, 1) + l.kerned + wider(c)) * size;
      const left = under ?? pair(heights, (h) => put(0, h));
      under = pair(heights, (h) => (next ? between(put(end, h), next(0, h), 1 / 2) : put(end, h)));
      const drawnUnder = underline(c, l.format, left, under);
      if (!goesOn) under = undefined;
      return [outlines, [drawnUnder]].filter((x) => x.length);
    }
    return outlines.length ? [outlines] : [];
  });
}

/** A letter's outlines */
const outlinesOf = (c: TextCurve, l: Letter, size: number, put: Put): Spline[] =>
  (l.char === '\t' || l.char === '\n' ? [] : (l.drawn?.outlines ?? [])).map((o) => spline(c, o, l, (x, y) => put((x + y * c.shear) * l.unit * size, y * l.unit * size)));

/** Where a text in no curve's way starts each of its characters, its line and how many words end before it, with its outlines from there; and what its boxes cut off */
export function placed(c: TextCurve): { places: { char: string; x: number; y: number; line: number; word: number; outlines: () => Spline[] }[]; rest: string } {
  const { size, letters: all, places, lines, heights, shown } = settingOf(c);
  return {
    places: places.slice(0, shown).flatMap(({ x, line: row, word }, i) => {
      const [l, line, y] = [all[i], lines[row], heights[row]];
      if (!l || !line || y === undefined) return [];
      const outlines = (): Spline[] => outlinesOf(c, l, size, (px, py) => [f32(px), f32(py), 0]);
      return [{ char: l.char, x: startOf(c, line, size) + x * size, y, line: row, word, outlines: l.lacking ? () => outlines().map(unhandled) : outlines }];
    }),
    rest: all.slice(shown).map((l) => l.char).join('')
  };
}

/** As Blender leaves the frame of a character a font lacks: its handles are of straight lines, but not placed */
const unhandled = (s: Spline): Spline => ({ ...s, bezierPoints: s.bezierPoints.map((p) => ({ ...p, handleLeft: [0, 0, 0], handleRight: [0, 0, 0] })) });

function startOf(c: TextCurve, { box, width }: Line, size: number): number {
  const free = box.width - width * size;
  return box.x + c.offsetX + { LEFT: 0, JUSTIFY: 0, FLUSH: 0, CENTER: free / 2, RIGHT: free }[c.alignX];
}
function inBox(c: TextCurve, x: number, line: Line, size: number, y: number): Put {
  const start = startOf(c, line, size) + x * size;
  return (px, py) => [f32(start + px), f32(y + py), 0];
}

/** A letter from where it starts on the curve, turned as the curve goes at its middle; what is longer than the curve is drawn together */
function alongPath(c: TextCurve, l: Letter, x: number, line: Line, path: Path, { long, longest }: { long: number; longest: number }, size: number, y: number): Put {
  const [width, most] = [(line.width + wider(c)) * size, (longest + wider(c)) * size];
  const share = most > long || c.alignX === 'FLUSH' ? long / (most || 1) : 1;
  const free = long - width * share;
  const start = c.offsetX * size + { LEFT: 0, JUSTIFY: 0, FLUSH: 0, CENTER: free / 2, RIGHT: free }[c.alignX];
  const half = (l.width * size * share) / 2;
  const from = start + x * size * share;
  // What is past its ends stays there
  const t = (at: number) => Math.max(0, Math.min(1, at / (long || 1)));
  const co = scale(path.at(t(from)).co, long / (path.length || 1));
  const way = wayOf(path, t(from + half));
  return (px, py) => {
    const [at, yy] = add(co, add(scale(way, px), scale([-way[1], way[0], 0], y + py)));
    return [f32(at), f32(yy), 0];
  };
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
type Spot = Outline['points'][number];
const isSmooth = (a: Spot, p: Spot, b: Spot, unit: number): boolean => {
  const [ux, uy, vx, vy] = [p.x - a.x, p.y - a.y, b.x - p.x, b.y - p.y];
  // So is one that is all its outline has
  return (ux * vx + uy * vy > 0 || !(ux || uy || vx || vy)) && Math.abs(ux * vy - uy * vx) * unit <= NEAR * Math.hypot(vx, vy);
};

/** An outline as Bézier curves, whatever kind the font has */
function spline(c: TextCurve, { cubic, points: given }: Outline, { format, unit }: Letter, put: Put): Spline {
  // Between two control points of quadratic curves lies a point that the font does not say
  const all = cubic ? given : given.flatMap((p, i) => {
    const next = given[(i + 1) % given.length] ?? p;
    return p.on || next.on ? [p] : [p, { x: (p.x + next.x) / 2, y: (p.y + next.y) / 2, on: true }];
  });
  const points = all.map((p) => ({ ...p, co: put(p.x, p.y) }));
  const bezierPoints = points.flatMap((p, i): BezierPoint[] => {
    if (!p.on) return [];
    const [before, after] = [points.at(i - 1) ?? p, points[(i + 1) % points.length] ?? p];
    const handle = (q: typeof p): Vec3 => (q.on ? between(p.co, q.co, THIRD) : cubic ? q.co : between(p.co, q.co, 2 * THIRD));
    // A quadratic curve's handle is two thirds of the way to its control point
    const curved = !before.on && !after.on && isSmooth(before, p, after, cubic ? unit : unit * 2 * THIRD) ? 'ALIGNED' : 'FREE';
    return [{ co: p.co, handleLeft: handle(before), handleRight: handle(after), handleLeftType: before.on ? 'VECTOR' : curved, handleRightType: after.on ? 'VECTOR' : curved, radius: 1, tilt: 0 }];
  });
  return { ...newSpline('BEZIER', c.resolutionU), bezierPoints, useCyclicU: true, materialIndex: format.materialIndex };
}
