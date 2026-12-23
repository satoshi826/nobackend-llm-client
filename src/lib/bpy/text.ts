// The letters of a text object, each as the closed splines of its outline, laid out in lines. The outlines are
// Inter's (src/lib/sandbox/bpy-letters.json, written by scripts/bpy-diff/inter.py): Blender's own font states no license to copy it by
import { arr, obj } from './gltfread';
import { f32, type Vec3 } from './math';
import { unsupported, type BezierPoint, type Spline, type TextCurve } from './scene';

/** A unit of the outlines at size 1, so that a capital is as tall as in Blender's font */
const UNIT = 1 / 2185;
/** Above and below the baseline, what align_y counts as the line, at size 1 */
const ASCENT = 0.8;
const DESCENT = 0.2;
/** Tabs go to the next multiple of this */
const TAB = 2;

/** How far a character moves the next, and its outlines: L or Q and the way from the point before, for a point on it or the control point of a quadratic curve */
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

export function letters(c: TextCurve): Spline[][] {
  checkText(c.body);
  const all = glyphs();
  const lines = c.body.split('\n');
  const height = (lines.length - 1) * c.spaceLine;
  const top = { TOP: -ASCENT, TOP_BASELINE: 0, CENTER: (height + DESCENT - ASCENT) / 2, BOTTOM_BASELINE: height, BOTTOM: height + DESCENT }[c.alignY];
  return lines.flatMap((line, row) => {
    let x = 0;
    let width = 0;
    const placed = Array.from(line, (ch) => {
      const g = all.get(ch);
      const from = x;
      if (ch === '\t') x = width = (Math.floor(x / TAB) + 1) * TAB;
      else {
        // Closer than 1, a character takes that share of its width; wider, half an em is added
        const advance = (g?.advance ?? 0) * UNIT;
        width = x + advance * Math.min(c.spaceCharacter, 1) + (ch === ' ' ? advance * (c.spaceWord - 1) : 0);
        x = width + Math.max(c.spaceCharacter - 1, 0) / 2;
      }
      return { outlines: g?.outlines ?? [], from };
    });
    const start = { LEFT: 0, JUSTIFY: 0, FLUSH: 0, CENTER: -width / 2, RIGHT: -width }[c.alignX];
    const y = top - row * c.spaceLine;
    const place = (from: number) => ([px, py]: [number, number]): Vec3 => [f32((px * UNIT + py * UNIT * c.shear + from + start) * c.size + c.offsetX), f32((py * UNIT + y) * c.size + c.offsetY), 0];
    return placed.filter((p) => p.outlines.length).map((p) => p.outlines.map((o) => outline(o, place(p.from), c)));
  });
}

function outline(text: string, place: (p: [number, number]) => Vec3, c: TextCurve): Spline {
  let [x, y] = [0, 0];
  const read = Array.from(text.matchAll(/([LQ])(-?\d+),?(-?\d+)/g), ([, type, dx, dy]) => ({ on: type === 'L', x: (x += Number(dx)), y: (y += Number(dy)) }));
  // Between two control points is a point halfway
  const points = read.flatMap((p, i) => {
    const next = read[(i + 1) % read.length] ?? p;
    return p.on || next.on ? [p] : [p, { on: true, x: (p.x + next.x) / 2, y: (p.y + next.y) / 2 }];
  });
  const bezierPoints = points.flatMap((p, i): BezierPoint[] => {
    if (!p.on) return [];
    // A quadratic curve's control point, as a cubic's
    const towards = (q: typeof p | undefined): Vec3 => (q && !q.on ? place([p.x + ((q.x - p.x) * 2) / 3, p.y + ((q.y - p.y) * 2) / 3]) : place([p.x, p.y]));
    const [before, after] = [points.at(i - 1), points[(i + 1) % points.length]];
    return [{ co: place([p.x, p.y]), handleLeft: towards(before), handleRight: towards(after), handleLeftType: before?.on ? 'VECTOR' : 'FREE', handleRightType: after?.on ? 'VECTOR' : 'FREE', radius: 1, tilt: 0 }];
  });
  return { type: 'BEZIER', bezierPoints, points: [], resolutionU: c.resolutionU, useCyclicU: true, useSmooth: true, materialIndex: 0 };
}
