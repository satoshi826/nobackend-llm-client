// Curves and texts
import { ALIGN_X, ALIGN_Y, Curve, newSpline, Obj, TextCurve, type BezierPoint, type ID, type Spline } from './core';
import { readAnimation, writeAnimation } from './action';
import type { Fields, Rec } from './rec';
import { getProps, rnaPlaces, setProps } from './tables';
import type { BlendWriter } from './writer';

const TYPES = { CURVE: 2, SURFACE: 3, FONT: 4 };
const SPLINES = { POLY: 0, BEZIER: 1, NURBS: 4 } as const;
/** A curve's fields and its names in Blender */
const CURVE: [keyof Curve, string][] = [
  ['dimensions', 'dimensions'], ['bevelDepth', 'bevel_depth'], ['bevelResolution', 'bevel_resolution'], ['bevelMode', 'bevel_mode'], ['taperRadiusMode', 'taper_radius_mode'], ['useMapTaper', 'use_map_taper'],
  ['bevelFactorStart', 'bevel_factor_start'], ['bevelFactorEnd', 'bevel_factor_end'], ['bevelFactorMappingStart', 'bevel_factor_mapping_start'], ['bevelFactorMappingEnd', 'bevel_factor_mapping_end'],
  ['useFillCaps', 'use_fill_caps'], ['resolutionU', 'resolution_u'], ['extrude', 'extrude'],
  ['useRadius', 'use_radius'], ['useStretch', 'use_stretch'], ['useDeformBounds', 'use_deform_bounds'], ['usePath', 'use_path'], ['usePathFollow', 'use_path_follow'], ['pathDuration', 'path_duration'], ['evalTime', 'eval_time'], ['twistMode', 'twist_mode'], ['twistSmooth', 'twist_smooth']
];
const TEXT: [keyof TextCurve, string][] = [['size', 'size'], ['alignX', 'align_x'], ['alignY', 'align_y'], ['spaceCharacter', 'space_character'], ['spaceWord', 'space_word'], ['spaceLine', 'space_line'], ['offsetX', 'offset_x'], ['offsetY', 'offset_y'], ['shear', 'shear']];
/** How the outlines of letters are filled: by a triangulation, which takes any */
const FROM_TEXT = 1;
/** The bits of the filled sides in the flag */
const FILL = { front: 2, back: 4 };

export function writeCurve(w: BlendWriter, c: Curve, id: Fields): Rec {
  const text = c instanceof TextCurve ? c : undefined;
  const rec = w.one('Curve', { id, type: text ? TYPES.FONT : TYPES.CURVE, nurb: w.list(c.splines.map((s) => writeSpline(w, s))), adt: writeAnimation(w, c.animation, 'curve'), bevobj: w.of(c.bevelObject), taperobj: w.of(c.taperObject), width: 1 + c.offset });
  setProps([rec], rnaPlaces('Curve'), CURVE.map(([k, name]) => [name, c[k]]));
  if (text) {
    setProps([rec], rnaPlaces('TextCurve'), TEXT.map(([k, name]) => [name, text[k]]));
    const letters = Array.from(text.body).length;
    rec.set({
      str: w.raw(text.body), len: new TextEncoder().encode(text.body).length, len_wchar: letters, pos: letters, strinfo: w.data('CharInfo', Array.from({ length: letters + 1 }, () => ({}))),
      vfont: w.font, vfontb: w.font, vfonti: w.font, vfontbi: w.font, tb: w.data('TextBox'), totbox: 1, actbox: 1, fill_solver: FROM_TEXT
    });
  }
  return rec.set({ flag: (rec.num('flag') & ~(FILL.front | FILL.back)) | (c.fillFront ? FILL.front : 0) | (c.fillBack ? FILL.back : 0) });
}
/** The font Blender comes with: a file names it, and holds none of it */
export const writeFont = (w: BlendWriter): Rec => w.one('VFont', { id: { name: 'VFBfont Regular' }, name: '<builtin>' });

function writeSpline(w: BlendWriter, s: Spline): Rec {
  const bezier = s.type === 'BEZIER';
  const rec = w.one('Nurb', { type: SPLINES[s.type], pntsu: bezier ? s.bezierPoints.length : s.points.length, mat_nr: s.materialIndex });
  setProps([rec], rnaPlaces('Spline'), [['resolution_u', s.resolutionU], ['use_cyclic_u', s.useCyclicU], ['use_smooth', s.useSmooth]]);
  setProps([rec], rnaPlaces('Nurbs'), [['order_u', s.orderU], ['use_endpoint_u', s.useEndpointU], ['use_bezier_u', s.useBezierU]]);
  if (s.type === 'NURBS') rec.set({ knotsu: w.raw(Float32Array.from(knots(s))) });
  if (!bezier) return rec.set({ bp: w.data('BPoint', s.points.map((p) => ({ vec: p.co, radius: p.radius, alfa: p.tilt }))) });
  const points = w.make('BezTriple', s.bezierPoints.map((p) => ({ vec: [...p.handleLeft, ...p.co, ...p.handleRight], radius: p.radius, alfa: p.tilt })));
  points.forEach((r, i) => setProps([r], rnaPlaces('BezierSplinePoint'), [['handle_left_type', s.bezierPoints[i]?.handleLeftType], ['handle_right_type', s.bezierPoints[i]?.handleRightType]]));
  return rec.set({ bezt: w.data(points) });
}

/** The knots of a NURBS spline as Blender numbers them, which it takes from the file as they are. None where the points do not fit them */
function knots({ points, orderU, useCyclicU, useEndpointU, useBezierU }: Spline): number[] {
  const n = points.length;
  const order = Math.min(orderU, n);
  const each = order - 1;
  if (n < 2 || (useBezierU && (useCyclicU ? n % each > 0 : !useEndpointU && n <= order))) return [];
  return Array.from({ length: n + order + (useCyclicU ? each : 0) }, (_, i) => {
    if (useCyclicU && useEndpointU) return useBezierU ? Math.ceil(i / each) : Math.floor((i - 1) / n) * (n - order + 2) + 1 + Math.max(0, ((i - 1 + n) % n) - order + 2);
    if (useBezierU) return useEndpointU ? Math.max(0, Math.min(Math.floor((n - 1) / each), Math.ceil((i - each) / each))) : Math.floor((i + Math.max(0, each - 2)) / each);
    return useEndpointU ? Math.max(0, Math.min(n - order + 1, i - each)) : i;
  });
}

/** Whether a curve's record is a text's, or a surface's */
export const isText = (r: Rec): boolean => r.num('type') === TYPES.FONT;
export const isSurface = (r: Rec): boolean => r.num('type') === TYPES.SURFACE;

export function readCurve(r: Rec, c: Curve, idOf: (r: Rec | undefined) => ID | null): void {
  const props = getProps([r], rnaPlaces('Curve'));
  for (const [k, name] of CURVE) if (props.get(name) !== undefined) Reflect.set(c, k, props.get(name));
  const object = (field: string) => {
    const o = idOf(r.id(field));
    return o instanceof Obj ? o : null;
  };
  c.bevelObject = object('bevobj');
  c.taperObject = object('taperobj');
  c.offset = Math.fround(r.num('width') - 1);
  c.fillFront = (r.num('flag') & FILL.front) !== 0;
  c.fillBack = (r.num('flag') & FILL.back) !== 0;
  c.splines = r.list('nurb').map(readSpline);
  c.animation = readAnimation(r.to('adt'), idOf);
  if (!(c instanceof TextCurve)) return;
  c.body = r.line('str');
  const own = getProps([r], rnaPlaces('TextCurve'));
  for (const [k, name] of TEXT) if (own.get(name) !== undefined) Reflect.set(c, k, own.get(name));
  c.alignX = ALIGN_X.find((x) => x === own.get('align_x')) ?? 'LEFT';
  c.alignY = ALIGN_Y.find((x) => x === own.get('align_y')) ?? 'TOP_BASELINE';
}

function readSpline(r: Rec): Spline {
  const type = r.num('type') === SPLINES.BEZIER ? 'BEZIER' : r.num('type') === SPLINES.NURBS ? 'NURBS' : 'POLY';
  const props = new Map([...getProps([r], rnaPlaces('Spline')), ...getProps([r], rnaPlaces('Nurbs'))]);
  const s = { ...newSpline(type, r.num('resolu')), useCyclicU: props.get('use_cyclic_u') === true, useSmooth: props.get('use_smooth') === true, orderU: Number(props.get('order_u')), useEndpointU: props.get('use_endpoint_u') === true, useBezierU: props.get('use_bezier_u') === true, materialIndex: r.num('mat_nr') };
  const point = (p: Rec): BezierPoint => {
    const [a = 0, b = 0, c = 0, d = 0, e = 0, f = 0, g = 0, h = 0, i = 0] = p.nums('vec');
    const handles = getProps([p], rnaPlaces('BezierSplinePoint'));
    const kind = (name: string) => (['FREE', 'AUTO', 'VECTOR', 'ALIGNED'] as const).find((x) => x === handles.get(name)) ?? 'FREE';
    return { handleLeft: [a, b, c], co: [d, e, f], handleRight: [g, h, i], handleLeftType: kind('handle_left_type'), handleRightType: kind('handle_right_type'), radius: p.num('radius'), tilt: p.num('alfa') };
  };
  s.bezierPoints = type === 'BEZIER' ? r.many('bezt').map(point) : [];
  s.points = type === 'BEZIER' ? [] : r.many('bp').map((p) => ({ co: [p.num('vec'), p.num('vec', 1), p.num('vec', 2), p.num('vec', 3)], radius: p.num('radius'), tilt: p.num('alfa') }));
  return s;
}
