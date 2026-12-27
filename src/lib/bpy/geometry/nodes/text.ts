// String to Curves: a text as instances, one for each character, each showing the character's outlines
import { cross, length, scale, sub, type Vec3 } from '../../math';
import { Curve, unsupported, type BezierPoint, type Spline } from '../../scene';
import { calcHandles } from '../../spline';
import { checkText, layOut, letter, type TextBox, type TextStyle } from '../../text';
import { attributeField } from '../field';
import { Thing, type NodeCall, type NodeFn } from '../node';
import { curvesIn } from '../scene';
import { Geo } from '../set';
import { instancesOf } from '../shown';

const ALIGN_X: Record<string, TextStyle['alignX']> = { Left: 'LEFT', Center: 'CENTER', Right: 'RIGHT', Justify: 'JUSTIFY', Flush: 'FLUSH' };
const ALIGN_Y: Record<string, TextStyle['alignY']> = { Top: 'TOP', 'Top Baseline': 'TOP_BASELINE', Middle: 'CENTER', 'Bottom Baseline': 'BOTTOM_BASELINE', Bottom: 'BOTTOM' };
const OVERFLOW: Record<string, TextBox['overflow']> = { Overflow: 'OVERFLOW', 'Scale To Fit': 'SCALE_TO_FIT', Truncate: 'TRUNCATE' };
/** Where in a character's box its pivot point is, from the left and from the bottom */
const PIVOTS: Record<string, [number, number]> = { Midpoint: [0.5, 0.5], 'Top Left': [0, 1], 'Top Center': [0.5, 1], 'Top Right': [1, 1], 'Bottom Left': [0, 0], 'Bottom Center': [0.5, 0], 'Bottom Right': [1, 0] };

function chosen<T>(c: NodeCall, id: string, all: Record<string, T>): T {
  const v = all[c.text(id)];
  if (v === undefined) throw unsupported(`The geometry node "${c.node.name}" with ${id} = '${c.text(id)}'`, `Use one of ${Object.keys(all).join(', ')}.`);
  return v;
}

/** How far a point is from the line of its two handles, below which Blender takes them for one straight line */
const STRAIGHT = 0.001;
function aligned({ co, handleLeft, handleRight }: BezierPoint): boolean {
  const way = sub(handleRight, co);
  return length(cross(sub(handleLeft, co), way)) < STRAIGHT * length(way);
}
/** A character's outlines as Blender keeps them: handles a third of the way along straight sides, and those that make a smooth point aligned */
function outlines(char: string, size: number): Spline[] {
  const sized = (v: Vec3): Vec3 => scale(v, size);
  return letter(char).map((s) => {
    calcHandles(s);
    const bezierPoints = s.bezierPoints.map((p): BezierPoint => ({
      ...p,
      ...(p.handleLeftType === 'FREE' && p.handleRightType === 'FREE' && aligned(p) && { handleLeftType: 'ALIGNED', handleRightType: 'ALIGNED' }),
      co: sized(p.co),
      handleLeft: sized(p.handleLeft),
      handleRight: sized(p.handleRight)
    }));
    return { ...s, bezierPoints };
  });
}

function shapeOf(splines: Spline[]): Geo {
  const curve = new Curve();
  curve.splines = splines;
  const curves = curvesIn(curve);
  // Flat outlines have their normals in the plane (Z Up)
  curves.attrs.set('normal_mode', { t: 'INT', domain: 'CURVE', a: new Int32Array(splines.length).fill(1), as: 'INT8' });
  return new Geo({ curves });
}

function pivotOf(splines: Spline[], [across, up]: [number, number]): Vec3 {
  const points = splines.flatMap((s) => s.bezierPoints.map((p) => p.co));
  if (!points.length) return [0, 0, 0];
  const [xs, ys] = [points.map((p) => p[0]), points.map((p) => p[1])];
  const between = (all: number[], t: number): number => Math.min(...all) * (1 - t) + Math.max(...all) * t;
  return [between(xs, across), between(ys, up), 0];
}

/** A node's text in its places */
function laidOut(c: NodeCall): ReturnType<typeof layOut> {
  const text = c.text('String');
  checkText(text);
  const box: TextBox = { width: c.num('Text Box Width'), height: c.num('Text Box Height'), overflow: chosen(c, 'Overflow', OVERFLOW) };
  if (box.width < 0 || box.height < 0) throw unsupported(`The geometry node "${c.node.name}" with a text box smaller than 0`, 'Give Text Box Width and Text Box Height 0 (no limit) or more.');
  return layOut(text, { size: c.num('Size'), alignX: chosen(c, 'Align X', ALIGN_X), alignY: chosen(c, 'Align Y', ALIGN_Y), spaceCharacter: c.num('Character Spacing'), spaceWord: c.num('Word Spacing'), spaceLine: c.num('Line Spacing') }, box);
}

export const TEXT_NODES: Record<string, NodeFn> = {
  GeometryNodeStringToCurves: (c) => {
    const [line, word, pivot] = [c.anonymous(), c.anonymous(), c.anonymous()];
    return {
      'Curve Instances': () => {
        const { size, placed } = laidOut(c);
        if (!placed.length) return new Geo();
        const corner = chosen(c, 'Pivot Point', PIVOTS);
        // A character shows the same curves everywhere, and all blanks the same nothing
        const drawn = new Map([...new Set(placed.map((p) => p.char))].map((char) => [char, outlines(char, size)] as const));
        const shown = placed.map(({ char }) => (drawn.get(char)?.length ? char : ''));
        const shapes = [...new Set(shown)];
        const pivots = new Map(shapes.map((char) => [char, pivotOf(drawn.get(char) ?? [], corner)]));
        const refs = shapes.map((char) => ({ geometry: char ? shapeOf(drawn.get(char) ?? []) : new Geo() }));
        const instances = instancesOf(refs, Int32Array.from(shown, (char) => shapes.indexOf(char)), Float32Array.from(placed.flatMap(({ x, y }) => [1, 0, 0, x * size, 0, 1, 0, y * size, 0, 0, 1, 0, 0, 0, 0, 1])));
        instances.attrs.set(line, { t: 'INT', domain: 'INSTANCE', a: Int32Array.from(placed, (p) => p.line) });
        instances.attrs.set(word, { t: 'INT', domain: 'INSTANCE', a: Int32Array.from(placed, (p) => p.word) });
        instances.attrs.set(pivot, { t: 'VECTOR', domain: 'INSTANCE', a: Float32Array.from(shown.flatMap((char) => pivots.get(char) ?? [0, 0, 0])) });
        return new Geo({ instances });
      },
      Remainder: () => {
        if (chosen(c, 'Overflow', OVERFLOW) !== 'TRUNCATE') throw unsupported(`The output "Remainder" of the geometry node "${c.node.name}" without Overflow = 'Truncate'`, "Set Overflow to 'Truncate', or do not link Remainder.");
        return new Thing(laidOut(c).rest);
      },
      Line: attributeField(line, 'INT'),
      Word: attributeField(word, 'INT'),
      'Pivot Point': attributeField(pivot, 'VECTOR')
    };
  }
};
