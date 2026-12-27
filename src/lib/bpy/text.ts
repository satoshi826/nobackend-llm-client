// The letters of a text, each as the closed splines of its outline, laid out in lines. The outlines are
// Inter's (src/lib/sandbox/bpy-letters.json, written by scripts/bpy-diff/inter.py): Blender's own font states no license to copy it by
import { arr, obj } from './gltfread';
import { f32, type Vec3 } from './math';
import { newSpline, unsupported, type BezierPoint, type Spline, type TextCurve } from './scene';

/** A unit of the outlines at size 1, so that a capital is as tall as in Blender's font */
const UNIT = 1 / 2185;
/** Above and below the baseline, what align_y counts as the line, at size 1 */
const ASCENT = 0.8;
const DESCENT = 0.2;
/** Tabs go to the next multiple of this, past one that is nearer than the slack */
const TAB = 2;
const TAB_SLACK = 0.01;
/** How near the size at which a text just fits its box Blender looks for it, as a share of the size */
const FIT = 1e-4;

/** How far a character moves the next, and its outlines: L or C and the way from the point before, for a point on it or a control point of a cubic curve */
interface Glyph {
  advance: number;
  outlines: string[];
}

let source: string | undefined;
let font: Map<string, Glyph> | undefined;
/** Gives the outlines (bpy-letters.json's text), which are read when a text first needs them */
export function setFont(json: string | undefined): void {
  if (json !== source) font = undefined;
  source = json;
}

function glyphs(): Map<string, Glyph> {
  if (source === undefined) throw unsupported('Text without its font, which did not load,', 'Run the script again.');
  return (font ??= new Map(Object.entries(obj(JSON.parse(source))).map(([c, g]) => [c, { advance: Number(arr(g)[0]), outlines: arr(g).slice(1).map(String) }])));
}

/** Refuses text with characters the font lacks */
export function checkText(body: string): void {
  const missing = [...new Set(body)].filter((c) => c !== '\n' && c !== '\t' && !glyphs().has(c));
  if (missing.length) throw unsupported(`Text with ${missing.slice(0, 8).map((c) => `'${c}'`).join(', ')}`, 'The font here has Latin letters, digits and punctuation only. Write it in those, or draw the characters as 2D curves or meshes.');
}

/** What places a text's letters */
export type TextStyle = Pick<TextCurve, 'size' | 'alignX' | 'alignY' | 'spaceCharacter' | 'spaceWord' | 'spaceLine'>;
/** The box a text is in (a side of 0 has no limit), and what becomes of the text that is too much for it */
export interface TextBox {
  width: number;
  height: number;
  overflow: 'OVERFLOW' | 'SCALE_TO_FIT' | 'TRUNCATE';
}
/** Where a character stands at size 1, its line, and how many words end before it */
interface Placed {
  char: string;
  x: number;
  y: number;
  line: number;
  word: number;
}
interface Line {
  from: number;
  to: number;
  /** To the end of its last letter, which align_x goes by, and with what it ends in, which has to fit */
  width: number;
  whole: number;
  /** How many shares Justify makes of what is free */
  gaps: number;
}
interface Wrapped {
  places: { x: number; end: number; line: number; word: number }[];
  lines: Line[];
  /** The spaces and hyphens a line ends at because the next word had no room */
  breaks: Set<number>;
}

/** A text in lines, at size 1: no longer than the width (0: no limit) where a space or a hyphen lets one end */
function wrapped(chars: string[], style: TextStyle, width: number): Wrapped {
  const all = glyphs();
  const advance = (c: string): number => (c === '\n' || c === '\t' ? 0 : (all.get(c)?.advance ?? 0) * UNIT);
  // Closer than 1, a character takes that share of its width; wider, half an em is added
  const [closer, wider] = [Math.min(style.spaceCharacter, 1), Math.max(style.spaceCharacter - 1, 0) / 2];
  const places: Wrapped['places'] = [];
  const lines: Line[] = [];
  const breaks = new Set<number>();
  let [x, word, start, gaps, blank] = [0, 0, 0, 0, true];
  // The end of the text counts as a character without width: a line that is too long is broken there too
  for (let i = 0; i <= chars.length; i++) {
    const c = chars[i] ?? '';
    const wasBlank = blank;
    blank = c === ' ' || c === '\n' || c === '\t';
    if (width > 0 && c !== '\n' && !breaks.has(i) && x + advance(c === '\t' ? ' ' : c) > width) {
      let j = i;
      while (j >= start && chars[j] !== ' ' && chars[j] !== '-') j--;
      const before = places[j - 1];
      if (before && j >= start) {
        // As Blender does, it goes on from the character before the break: one that ended the line above gets a line
        // of its own, and a space there counts again among the gaps
        breaks.add(j);
        gaps += chars[j] === ' ' ? -1 : 1;
        ({ x, word } = before);
        i = j - 2;
        continue;
      }
    }
    if (i === chars.length) break;
    if (blank && !wasBlank) word++;
    const own = advance(c);
    const end = c === '\n' ? x : c === '\t' ? (Math.floor((x + TAB_SLACK) / TAB) + 1) * TAB : x + own * closer + (c === ' ' ? own * (style.spaceWord - 1) : 0) + wider;
    places[i] = { x, end, line: lines.length, word };
    if (c === '\n' || breaks.has(i)) {
      lines.push({ from: start, to: i, width: c === '\n' ? x - wider : x - wider + own * (1 - closer), whole: x + own, gaps });
      [x, start, gaps] = [0, i + 1, 0];
    } else {
      x = end;
      if (c === ' ') gaps++;
    }
  }
  const last = start < chars.length;
  lines.push({ from: start, to: chars.length - 1, width: last ? x - wider : 0, whole: last ? x : 0, gaps });
  return { places: places.slice(0, chars.length), lines, breaks };
}

/** The size at which a text fits its box, no larger than its own */
function fitting(chars: string[], style: TextStyle, { width, height }: TextBox): number {
  const { size, spaceLine } = style;
  const { lines, breaks } = wrapped(chars, style, width / size);
  if (width && (!height || lines.length === 1)) {
    // Blender adds up the parts its lines are broken into, each without the space that goes with its last character
    let [sum, widest] = [0, 0];
    for (const l of lines) {
      sum += l.whole;
      widest = Math.max(widest, sum);
      if (!breaks.has(l.to)) sum = 0;
    }
    return Math.min(size, width / widest);
  }
  const high = (n: number): number => (height && n > 1 && spaceLine > 0 ? height / (n * spaceLine) : Infinity);
  let low = Math.min(size, high(lines.length));
  // Smaller letters take fewer lines, so the largest size that fits is looked for by halves
  if (width) for (let top = size; top - low > FIT * size * size; ) {
    const middle = (low + top) / 2;
    if (high(wrapped(chars, style, width / middle).lines.length) * (1 + 1e-7) >= middle) low = middle;
    else top = middle;
  }
  return low;
}

/** A text's characters in their places, at the size its box leaves it, and the rest that a box cuts off */
export function layOut(body: string, style: TextStyle, box: TextBox = { width: 0, height: 0, overflow: 'OVERFLOW' }): { size: number; placed: Placed[]; rest: string } {
  const chars = Array.from(body);
  const own = Math.max(style.size, 0);
  const size = own && box.overflow === 'SCALE_TO_FIT' ? fitting(chars, style, box) : own;
  const width = size && box.width / size;
  // Made smaller for the width alone, a text keeps its lines
  const { places, lines, breaks } = wrapped(chars, style, size < own && !box.height ? 0 : width);
  const cut = box.overflow === 'TRUNCATE';
  const [first] = lines;
  const long = cut && width > 0 && lines.length === 1 && first && first.whole > width;
  const height = !size || long || box.overflow === 'OVERFLOW' ? 0 : box.height / size;

  // A box cuts off whole lines, all but the first; one without a height, all that would not fit on the first
  const most = cut && height && style.spaceLine > 0 ? Math.max(1, Math.floor(height / style.spaceLine + 1e-6)) : Infinity;
  const over = cut ? lines.findIndex((l, i) => i > 0 && (i >= most || (!height && breaks.has(l.from - 1)))) : -1;
  const end = lines[over]?.from ?? chars.length;

  const down = (Math.min(lines.length, most) - 1) * style.spaceLine;
  const [top, bottom] = height ? [1 - ASCENT, 1 - height + down + DESCENT] : [-ASCENT, down + DESCENT];
  const y = { TOP: top, TOP_BASELINE: 0, CENTER: (top + bottom) / 2, BOTTOM_BASELINE: bottom - DESCENT, BOTTOM: bottom }[style.alignY];

  // Justify widens the spaces up to a break alike, by what is free on the line they start on
  const justified = new Map<number, number>();
  if (style.alignX === 'JUSTIFY' && width) for (const i of breaks) {
    let from = i;
    while (from > 0 && chars[from - 1] !== '\n' && !breaks.has(from - 1)) from--;
    const line = lines[places[from]?.line ?? 0];
    // Where that line counts no gaps, Blender divides by 0 and the letters after the first space are infinitely far away: here they keep their places
    const share = line?.gaps ? (width - line.width) / line.gaps : 0;
    for (let k = from, moved = 0; k <= i; k++) justified.set(k, chars[k] === ' ' && k < i ? (moved += share) : moved);
  }
  const placed = places.slice(0, end).map((p, i): Placed => {
    const line = lines[p.line];
    const free = line ? width - line.width : 0;
    const steps = line ? line.to - line.from - (p.line < lines.length - 1 ? 1 : 0) : 0;
    const moved = { LEFT: 0, CENTER: free / 2, RIGHT: free, FLUSH: width && ((i - (line?.from ?? 0)) * free) / Math.max(1, steps), JUSTIFY: justified.get(i) ?? 0 }[style.alignX];
    return { char: chars[i] ?? '', x: p.x + moved, y: y - p.line * style.spaceLine, line: p.line, word: p.word };
  });
  return { size, placed, rest: chars.slice(end).join('') };
}

/** A character's outlines at size 1, from its own place on the baseline; none for a blank */
export const letter = (char: string): Spline[] => (glyphs().get(char)?.outlines ?? []).map((o) => outline(o, ([x, y]) => [f32(x * UNIT), f32(y * UNIT), 0], 12));

export function letters(c: TextCurve): Spline[][] {
  checkText(c.body);
  const all = glyphs();
  const { placed } = layOut(c.body, c);
  return placed.flatMap(({ char, x, y }) => {
    const outlines = all.get(char)?.outlines ?? [];
    const place = ([px, py]: [number, number]): Vec3 => [f32((px * UNIT + py * UNIT * c.shear + x) * c.size + c.offsetX), f32((py * UNIT + y) * c.size + c.offsetY), 0];
    return outlines.length ? [outlines.map((o) => outline(o, place, c.resolutionU))] : [];
  });
}

function outline(text: string, place: (p: [number, number]) => Vec3, resolution: number): Spline {
  let [x, y] = [0, 0];
  const points = Array.from(text.matchAll(/([LC])(-?\d+),?(-?\d+)/g), ([, type, dx, dy]) => ({ on: type === 'L', co: place([(x += Number(dx)), (y += Number(dy))]) }));
  const bezierPoints = points.flatMap((p, i): BezierPoint[] => {
    if (!p.on) return [];
    const [before, after] = [points.at(i - 1) ?? p, points[(i + 1) % points.length] ?? p];
    const handle = (q: typeof p): Vec3 => [...(q.on ? p : q).co];
    return [{ co: p.co, handleLeft: handle(before), handleRight: handle(after), handleLeftType: before.on ? 'VECTOR' : 'FREE', handleRightType: after.on ? 'VECTOR' : 'FREE', radius: 1, tilt: 0 }];
  });
  return { ...newSpline('BEZIER', resolution), bezierPoints, useCyclicU: true };
}
