// Curves and text: splines and their points
import { f32 } from '../math';
import { missing } from '../rna';
import { ALIGN_X, ALIGN_Y, BpyError, Curve, FACTOR_MAPPINGS, newBezierPoint, newSpline, newSplinePoint, newFormat, Obj, OVERFLOWS, TextCurve, unsupported, VectorFont, type BezierPoint, type CharFormat, type HandleType, type Spline, type SplinePoint, type TextBox } from '../scene';
import { placeHandles } from '../spline';
import { ASSIGN, bool, enumOf, int, num, pointer, str, vec4 } from '../values';
import { materials } from './material';
import { choice, datablock, fixed, flag, float, integer, itemOf, ofItem, places, vector, movable, type List, type Place, type Prop, type Struct } from './struct';

/** The last frame Blender counts to */
const LAST_FRAME = 1048574;

/** What a reference to a part of a curve names */
const spline = (o: Curve, p: Place): Spline | undefined => o.splines[p.i];
const bezierPoint = (o: Curve, p: Place): BezierPoint | undefined => o.splines[p.i]?.bezierPoints[p.j];
const splinePoint = (o: Curve, p: Place): SplinePoint | undefined => o.splines[p.i]?.points[p.j];

/** A property only text has, not other curves */
const ofText = (prop: Prop<TextCurve>): Prop<Curve> => ({ get: (o, p) => prop.get(textOf(o, p.name), p), set: (o, v, p) => prop.set?.(textOf(o, p.name), v, p) });
function textOf(o: Curve, name: string): TextCurve {
  if (o instanceof TextCurve) return o;
  throw missing('Curve', name);
}
const font = (key: 'font' | 'fontBold' | 'fontItalic' | 'fontBoldItalic'): Prop<TextCurve> => ({
  get: (o, p) => p.s.id(o[key]),
  set: (o, v, p) => (o[key] = pointer(v, VectorFont, 'VectorFont', p.what))
});
const box = (key: keyof TextBox, min?: number): Prop<TextCurve> => ofItem((o: TextCurve, p) => o.boxes[p.i], float(key, min));
/** Of a character: one that is as the rest has no format of its own until it is set */
const ofCharacter = (prop: Prop<CharFormat>): Prop<TextCurve> => ({
  get: (o, p) => prop.get(o.formats.get(p.i) ?? newFormat(), p),
  set: (o, v, p) => {
    const format = o.formats.get(p.i) ?? newFormat();
    prop.set?.(format, v, p);
    o.formats.set(p.i, format);
  }
});
const selected = (part: 0 | 1 | 2): Prop<Curve> => ({
  get: (o, p) => bezierPoint(o, p)?.selected?.[part] ?? false,
  set: (o, v, p) => {
    const b = bezierPoint(o, p);
    if (b) (b.selected ??= [false, false, false])[part] = bool(v, p.what, p.float);
  }
});
/** A handle: worked out from the points while it is automatic */
const handle = (key: 'handleLeft' | 'handleRight'): Prop<Curve> => {
  const prop = ofItem(bezierPoint, vector(key));
  return {
    ...prop,
    get: (o, p) => {
      const x = spline(o, p);
      if (x) placeHandles(x);
      return prop.get(o, p);
    }
  };
};

/** The points of a curve's spline */
const points = (p: Place, o: Curve, i: number, name: 'bezier_points' | 'points'): List => {
  const sp = o.splines[i];
  if (!sp) throw new BpyError('ReferenceError', 'StructRNA of type Spline has been removed');
  const bezier = name === 'bezier_points';
  return {
    size: (bezier ? sp.bezierPoints : sp.points).length,
    item: (j) => p.s.ref(o, bezier ? 'BezierSplinePoint' : 'SplinePoint', i, j),
    ops: {
      add: (a) => {
        const n = a[0] === undefined ? 1 : int(a[0], 'count');
        if (bezier !== (sp.type === 'BEZIER')) throw new BpyError('TypeError', `${name}.add(): this spline has no ${name}`);
        for (let k = 0; k < n; k++) {
          if (bezier) sp.bezierPoints.push(newBezierPoint());
          else sp.points.push(newSplinePoint());
        }
      }
    }
  };
};

const HANDLES: HandleType[] = ['FREE', 'AUTO', 'VECTOR', 'ALIGNED'];

/** Another curve's object, which gives this one its shape */
const curveObject = (key: 'bevelObject' | 'taperObject'): Prop<Curve> => ({
  get: (o, p) => p.s.id(o[key]),
  set: (o, v, p) => {
    const other = pointer(v, Obj, 'Object', p.what);
    // Blender leaves out what is not another curve
    if (!other || (other.data instanceof Curve && !(other.data instanceof TextCurve) && other.data !== o)) o[key] = other;
  }
});

export const curveStructs = {
  Curve: movable<Curve>((b, name, o) => b.newCurve(name, o instanceof TextCurve ? 'FONT' : 'CURVE'), {
    type: (o) => (o instanceof TextCurve ? 'TextCurve' : 'Curve'),
    props: {
      dimensions: choice('dimensions', ['2D', '3D']),
      bevel_depth: float('bevelDepth'),
      bevel_resolution: integer('bevelResolution', 0, 32),
      resolution_u: {
        ...integer('resolutionU', 1, 1024),
        set: (o, v, p) => {
          integer('resolutionU', 1, 1024).set?.(o, v, p);
          for (const s of o.splines) s.resolutionU = o.resolutionU;
        }
      },
      render_resolution_u: fixed(0, int),
      use_fill_caps: flag('useFillCaps'),
      extrude: float('extrude', 0),
      fill_mode: {
        get: (o) => o.fillMode,
        set: (o, v) => {
          const m = enumOf(v, o.dimensions === '3D' ? ['FULL', 'BACK', 'FRONT', 'HALF'] : ['NONE', 'FRONT', 'BACK', 'BOTH'], ASSIGN);
          o.fillFront = m === 'FRONT' || m === 'BOTH' || m === 'HALF';
          o.fillBack = m === 'BACK' || m === 'BOTH' || m === 'HALF';
        }
      },
      fill_solver: { get: (o) => o.fillSolver, set: (o, v) => (o.fillSolver = enumOf(v, ['SWEEP_LINE', 'CDT'], ASSIGN)) },
      fill_rule: { get: (o) => o.fillRule, set: (o, v) => (o.fillRule = enumOf(v, ['EVEN_ODD', 'NONZERO'], ASSIGN)) },
      use_path: { get: (o) => o.usePath, set: (o, v, p) => (o.usePath = bool(v, p.what)) },
      use_path_follow: { get: (o) => o.usePathFollow, set: (o, v, p) => (o.usePathFollow = bool(v, p.what)) },
      path_duration: { get: (o) => o.pathDuration, set: (o, v, p) => (o.pathDuration = Math.max(1, Math.min(LAST_FRAME, int(v, p.what, p.float)))) },
      eval_time: { get: (o) => o.evalTime, set: (o, v, p) => (o.evalTime = f32(num(v, p.what))) },
      twist_mode: {
        get: (o) => o.twistMode,
        set: (o, v) => {
          const m = enumOf(v, ['Z_UP', 'MINIMUM', 'TANGENT'], ASSIGN);
          if (m === 'TANGENT') throw unsupported("twist_mode = 'TANGENT'", "Use 'MINIMUM' or 'Z_UP', and turn the points with their tilt.");
          o.twistMode = m;
        }
      },
      bevel_mode: {
        get: (o) => o.bevelMode,
        set: (o, v) => {
          const m = enumOf(v, ['ROUND', 'OBJECT', 'PROFILE'], ASSIGN);
          if (m === 'PROFILE') throw unsupported("bevel_mode = 'PROFILE'", "Use 'OBJECT' with bevel_object = a curve object of the profile's shape.");
          o.bevelMode = m;
        }
      },
      offset: float('offset'),
      twist_smooth: {
        get: (o) => o.twistSmooth,
        set: (_o, v, p) => {
          if (num(v, p.what) !== 0) throw unsupported('A twist_smooth other than 0', 'Leave it 0.');
        }
      },
      use_radius: { get: (o) => o.useRadius, set: (o, v, p) => (o.useRadius = bool(v, p.what)) },
      bevel_object: curveObject('bevelObject'),
      taper_object: curveObject('taperObject'),
      taper_radius_mode: choice('taperRadiusMode', ['OVERRIDE', 'MULTIPLY', 'ADD']),
      use_map_taper: flag('useMapTaper'),
      bevel_factor_start: float('bevelFactorStart', 0, 1),
      bevel_factor_end: float('bevelFactorEnd', 0, 1),
      bevel_factor_mapping_start: choice('bevelFactorMappingStart', FACTOR_MAPPINGS),
      bevel_factor_mapping_end: choice('bevelFactorMappingEnd', FACTOR_MAPPINGS),
      body: ofText({
        get: (o) => o.body,
        set: (o, v, p) => {
          o.body = str(v, p.what);
          o.formats = new Map();
        }
      }),
      use_stretch: { get: (o) => o.useStretch, set: (o, v, p) => (o.useStretch = bool(v, p.what)) },
      use_deform_bounds: { get: (o) => o.useDeformBounds, set: (o, v, p) => (o.useDeformBounds = bool(v, p.what)) },
      size: ofText(float('size', 1e-4, 10000)),
      align_x: ofText(choice('alignX', ALIGN_X)),
      align_y: ofText(choice('alignY', ALIGN_Y)),
      space_character: ofText(float('spaceCharacter', 0, 10)),
      space_word: ofText(float('spaceWord', 0, 10)),
      space_line: ofText(float('spaceLine', 0, 10)),
      offset_x: ofText(float('offsetX')),
      offset_y: ofText(float('offsetY')),
      shear: ofText(float('shear', -1, 1)),
      follow_curve: ofText({
        get: (o, p) => p.s.id(o.followCurve),
        set: (o, v, p) => (o.followCurve = pointer(v, Obj, 'Object', p.what))
      }),
      overflow: ofText(choice('overflow', OVERFLOWS)),
      font: ofText(font('font')),
      font_bold: ofText(font('fontBold')),
      font_italic: ofText(font('fontItalic')),
      font_bold_italic: ofText(font('fontBoldItalic')),
      small_caps_scale: ofText(float('smallCaps')),
      underline_position: ofText(float('underlinePosition', -0.2, 0.8)),
      underline_height: ofText(float('underlineHeight', 0, 0.8)),
      active_textbox: {
        get: (o, p) => textOf(o, p.name).activeBox,
        set: (o, v, p) => {
          const text = textOf(o, p.name);
          text.activeBox = Math.max(0, Math.min(text.boxes.length, int(v, p.what, p.float)));
        }
      }
    },
    lists: {
      materials: (o, p) => materials(p, o),
      text_boxes: (o, p) => places(p, textOf(o, 'text_boxes').boxes.length, o, 'TextBox', {}),
      body_format: (o, p) => places(p, Array.from(textOf(o, 'body_format').body).length, o, 'TextCharacterFormat', {}),
      splines: (o, p) =>
        places(p, o.splines.length, o, 'Spline', {
          ops: {
            new: (a) => {
              const type = enumOf(a[0], ['POLY', 'BEZIER', 'NURBS'], 'type');
              o.splines.push(newSpline(type, o.resolutionU));
              return p.s.ref(o, 'Spline', o.splines.length - 1);
            },
            remove: (_a, raw) => {
              const i = itemOf(raw[0], 'Spline');
              if (i < 0 || i >= o.splines.length) throw new BpyError('ValueError', 'Curve.splines.remove: spline not found');
              o.splines.splice(i, 1);
            },
            clear: () => {
              o.splines = [];
            }
          }
        })
    }
  }),

  VectorFont: datablock<VectorFont>((b, name) => b.newFont(name), {
    props: {
      filepath: {
        get: (o) => o.path,
        set: (o, v, p) => {
          if (str(v, p.what) !== o.path) throw unsupported('Another filepath for a font', 'Load that file: curve.font = bpy.data.fonts.load(path).');
        }
      },
      packed_file: { get: (o, p) => (o.held ? p.s.ref(o, 'PackedFile') : null) }
    },
    methods: { pack: (o) => void (o.held = o.bytes !== undefined) }
  }),

  TextBox: { props: { x: box('x'), y: box('y'), width: box('width', 0), height: box('height', 0) } } satisfies Struct<TextCurve>,

  TextCharacterFormat: {
    props: {
      use_bold: ofCharacter(flag('bold')),
      use_italic: ofCharacter(flag('italic')),
      use_underline: ofCharacter(flag('underline')),
      use_small_caps: ofCharacter(flag('smallCaps')),
      material_index: ofCharacter(integer('materialIndex')),
      kerning: ofCharacter(float('kerning'))
    }
  } satisfies Struct<TextCurve>,

  Spline: {
    props: {
      type: ofItem(spline, {
        get: (s) => s.type,
        set: (s, v) => {
          const type = enumOf(v, ['POLY', 'BEZIER', 'NURBS'], ASSIGN);
          if (type !== s.type && (type === 'BEZIER' || s.type === 'BEZIER')) throw unsupported(`Turning a ${s.type} spline into a ${type} one`, `Make it as one: curve.splines.new('${type}').`);
          // One turned into a NURBS spline starts as a new one
          if (type === 'NURBS' && s.type !== type) Object.assign(s, { orderU: 4, useEndpointU: false, useBezierU: false });
          s.type = type;
        }
      }),
      resolution_u: ofItem(spline, integer('resolutionU', 1, 1024)),
      use_cyclic_u: ofItem(spline, flag('useCyclicU')),
      use_smooth: ofItem(spline, flag('useSmooth')),
      material_index: ofItem(spline, integer('materialIndex', 0)),
      use_endpoint_u: ofItem(spline, flag('useEndpointU')),
      use_bezier_u: ofItem(spline, flag('useBezierU')),
      // No more than there are points, as in Blender: one set before the points are added stays cut
      order_u: ofItem(spline, {
        get: (s) => s.orderU,
        set: (s, v, p) => (s.orderU = Math.max(2, Math.min(6, s.points.length, int(v, p.what, p.float))))
      })
    },
    lists: { bezier_points: (o, p) => points(p, o, p.i, 'bezier_points'), points: (o, p) => points(p, o, p.i, 'points') }
  } satisfies Struct<Curve>,

  BezierSplinePoint: {
    props: {
      co: ofItem(bezierPoint, vector('co')),
      handle_left: handle('handleLeft'),
      handle_right: handle('handleRight'),
      handle_left_type: ofItem(bezierPoint, choice('handleLeftType', HANDLES)),
      handle_right_type: ofItem(bezierPoint, choice('handleRightType', HANDLES)),
      radius: ofItem(bezierPoint, float('radius')),
      tilt: ofItem(bezierPoint, float('tilt')),
      select_left_handle: selected(0),
      select_control_point: selected(1),
      select_right_handle: selected(2)
    }
  } satisfies Struct<Curve>,

  SplinePoint: {
    props: {
      co: {
        get: (o, p) => {
          const x = splinePoint(o, p);
          return x && p.bound('Vector', x.co);
        },
        set: (o, v, p) => {
          const x = splinePoint(o, p);
          if (x) x.co = vec4(v, ASSIGN);
        }
      },
      radius: ofItem(splinePoint, float('radius')),
      tilt: ofItem(splinePoint, float('tilt')),
      weight: ofItem(splinePoint, {
        get: (x) => x.co[3],
        set: (x, v, p) => (x.co[3] = f32(num(v, p.what)))
      })
    }
  } satisfies Struct<Curve>
};
