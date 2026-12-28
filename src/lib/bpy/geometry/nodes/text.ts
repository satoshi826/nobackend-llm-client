// String to Curves: a text as instances, one for each character, each showing the character's outlines
import type { Vec3 } from '../../math';
import { Curve, TextCurve, unsupported, VectorFont, type Spline } from '../../scene';
import { placed } from '../../text';
import { attributeField } from '../field';
import { Thing, type NodeCall, type NodeFn } from '../node';
import { curvesIn } from '../scene';
import { Geo } from '../set';
import { instancesOf } from '../shown';

const ALIGN_X: Record<string, TextCurve['alignX']> = { Left: 'LEFT', Center: 'CENTER', Right: 'RIGHT', Justify: 'JUSTIFY', Flush: 'FLUSH' };
const ALIGN_Y: Record<string, TextCurve['alignY']> = { Top: 'TOP', 'Top Baseline': 'TOP_BASELINE', Middle: 'CENTER', 'Bottom Baseline': 'BOTTOM_BASELINE', Bottom: 'BOTTOM' };
const OVERFLOW: Record<string, TextCurve['overflow']> = { Overflow: 'NONE', 'Scale To Fit': 'SCALE', Truncate: 'TRUNCATE' };
/** Where in a character's box its pivot point is, from the left and from the bottom */
const PIVOTS: Record<string, [number, number]> = { Midpoint: [0.5, 0.5], 'Top Left': [0, 1], 'Top Center': [0.5, 1], 'Top Right': [1, 1], 'Bottom Left': [0, 0], 'Bottom Center': [0.5, 0], 'Bottom Right': [1, 0] };

function chosen<T>(c: NodeCall, id: string, all: Record<string, T>): T {
  const v = all[c.text(id)];
  if (v === undefined) throw unsupported(`The geometry node "${c.node.name}" with ${id} = '${c.text(id)}'`, `Use one of ${Object.keys(all).join(', ')}.`);
  return v;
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

/** The text a node's inputs say, laid out as a text object's; none without a font */
function textOf(c: NodeCall): ReturnType<typeof placed> | undefined {
  const text = new TextCurve();
  const [font, width, height] = [c.thing('Font'), c.num('Text Box Width'), c.num('Text Box Height')];
  if (!(font instanceof VectorFont)) return undefined;
  if (width < 0 || height < 0) throw unsupported(`The geometry node "${c.node.name}" with a text box smaller than 0`, 'Give Text Box Width and Text Box Height 0 (no limit) or more.');
  text.name = c.node.name;
  text.body = c.text('String');
  text.font = font;
  text.size = Math.max(0, c.num('Size'));
  text.alignX = chosen(c, 'Align X', ALIGN_X);
  text.alignY = chosen(c, 'Align Y', ALIGN_Y);
  text.spaceCharacter = c.num('Character Spacing');
  text.spaceWord = c.num('Word Spacing');
  text.spaceLine = c.num('Line Spacing');
  text.overflow = chosen(c, 'Overflow', OVERFLOW);
  // Unlike a text object's, a box that text may run over has no height here
  if (text.size) text.boxes = [{ x: 0, y: 0, width, height: text.overflow === 'NONE' ? 0 : height }];
  return placed(text);
}

export const TEXT_NODES: Record<string, NodeFn> = {
  GeometryNodeInputFont: (c) => {
    const font = c.node.props.get('font');
    return { Font: new Thing(font instanceof VectorFont ? font : null) };
  },
  GeometryNodeStringToCurves: (c) => {
    const [line, word, pivot] = [c.anonymous(), c.anonymous(), c.anonymous()];
    return {
      'Curve Instances': () => {
        const places = textOf(c)?.places;
        if (!places?.length) return new Geo();
        const corner = chosen(c, 'Pivot Point', PIVOTS);
        // A character shows the same curves everywhere, and all blanks the same nothing
        const drawn = new Map(places.map((p) => [p.char, p.outlines]));
        const splines = new Map(Array.from(drawn, ([char, outlines]) => [char, outlines()]));
        const shown = places.map(({ char }) => (splines.get(char)?.length ? char : ''));
        const shapes = [...new Set(shown)];
        const pivots = new Map(shapes.map((char) => [char, pivotOf(splines.get(char) ?? [], corner)]));
        const refs = shapes.map((char) => ({ geometry: char ? shapeOf(splines.get(char) ?? []) : new Geo() }));
        const instances = instancesOf(refs, Int32Array.from(shown, (char) => shapes.indexOf(char)), Float32Array.from(places.flatMap(({ x, y }) => [1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, 0, 0, 0, 0, 1])));
        instances.attrs.set(line, { t: 'INT', domain: 'INSTANCE', a: Int32Array.from(places, (p) => p.line) });
        instances.attrs.set(word, { t: 'INT', domain: 'INSTANCE', a: Int32Array.from(places, (p) => p.word) });
        instances.attrs.set(pivot, { t: 'VECTOR', domain: 'INSTANCE', a: Float32Array.from(shown.flatMap((char) => pivots.get(char) ?? [0, 0, 0])) });
        return new Geo({ instances });
      },
      Remainder: () => {
        if (chosen(c, 'Overflow', OVERFLOW) !== 'TRUNCATE') throw unsupported(`The output "Remainder" of the geometry node "${c.node.name}" without Overflow = 'Truncate'`, "Set Overflow to 'Truncate', or do not link Remainder.");
        return new Thing(textOf(c)?.rest ?? '');
      },
      Line: attributeField(line, 'INT'),
      Word: attributeField(word, 'INT'),
      'Pivot Point': attributeField(pivot, 'VECTOR')
    };
  }
};
