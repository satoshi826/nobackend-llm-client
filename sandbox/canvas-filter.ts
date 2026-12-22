// ctx.filter where the browser has none (Safari), for the shell's `canvas` (canvas-library.ts): the CSS filter
// functions, on pixels. Colours as Filter Effects 1 defines them, in sRGB; the blur a Gaussian for a small deviation
// and three boxes for a larger one, as browsers draw it. The drawing calls are wrapped: with a filter set, each draws
// on a layer, which is filtered and drawn on the canvas with its alpha, compositing, shadow and clip.
type Ctx = OffscreenCanvasRenderingContext2D;

/** A colour change: 3 rows of r, g, b and a constant (0 to 1), and what alpha is multiplied by */
interface Colour {
  matrix: number[];
  alpha: number;
}
export type Step = Colour | { blur: number } | { shadow: { x: number; y: number; blur: number; colour: string } };

const PX: Record<string, number> = { px: 1, pt: 4 / 3, pc: 16, in: 96, cm: 96 / 2.54, mm: 96 / 25.4, rem: 16, em: 16 };
const lengthOf = (s: string): number | undefined => {
  const m = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)([a-z]*)$/i.exec(s);
  if (!m) return undefined;
  const n = Number(m[1]);
  const unit = PX[(m[2] ?? '').toLowerCase()];
  return unit ? n * unit : n === 0 && !m[2] ? 0 : undefined;
};
const amountOf = (s: string): number | undefined => {
  if (!s) return 1;
  const m = /^\+?(\d+\.?\d*|\.\d+)(%?)$/.exec(s);
  return m ? Number(m[1]) / (m[2] ? 100 : 1) : undefined;
};
const angleOf = (s: string): number | undefined => {
  const m = /^([+-]?(?:\d+\.?\d*|\.\d+))(deg|rad|grad|turn)?$/i.exec(s || '0');
  const unit = { deg: Math.PI / 180, rad: 1, grad: Math.PI / 200, turn: 2 * Math.PI }[(m?.[2] ?? '').toLowerCase()];
  return !m ? undefined : unit ? Number(m[1]) * unit : Number(m[1]) === 0 ? 0 : undefined;
};

const scaled = (k: number, plus: number): Colour => ({ matrix: [k, 0, 0, plus, 0, k, 0, plus, 0, 0, k, plus], alpha: 1 });
/** From the identity (s = 1) to grey (s = 0), or beyond */
const saturated = (s: number): Colour => ({
  matrix: [0.213 + 0.787 * s, 0.715 - 0.715 * s, 0.072 - 0.072 * s, 0, 0.213 - 0.213 * s, 0.715 + 0.285 * s, 0.072 - 0.072 * s, 0, 0.213 - 0.213 * s, 0.715 - 0.715 * s, 0.072 + 0.928 * s, 0],
  alpha: 1
});
const COLOURS: Record<string, (v: number) => Colour> = {
  brightness: (v) => scaled(v, 0),
  contrast: (v) => scaled(v, 0.5 - 0.5 * v),
  invert: (v) => scaled(1 - 2 * Math.min(1, v), Math.min(1, v)),
  opacity: (v) => ({ ...scaled(1, 0), alpha: Math.min(1, v) }),
  saturate: saturated,
  grayscale(v) {
    const k = 1 - Math.min(1, v);
    return { matrix: [0.2126 + 0.7874 * k, 0.7152 - 0.7152 * k, 0.0722 - 0.0722 * k, 0, 0.2126 - 0.2126 * k, 0.7152 + 0.2848 * k, 0.0722 - 0.0722 * k, 0, 0.2126 - 0.2126 * k, 0.7152 - 0.7152 * k, 0.0722 + 0.9278 * k, 0], alpha: 1 };
  },
  sepia(v) {
    const k = 1 - Math.min(1, v);
    return { matrix: [0.393 + 0.607 * k, 0.769 - 0.769 * k, 0.189 - 0.189 * k, 0, 0.349 - 0.349 * k, 0.686 + 0.314 * k, 0.168 - 0.168 * k, 0, 0.272 - 0.272 * k, 0.534 - 0.534 * k, 0.131 + 0.869 * k, 0], alpha: 1 };
  }
};
function hueRotated(a: number): Colour {
  const [c, s] = [Math.cos(a), Math.sin(a)];
  return {
    matrix: [0.213 + c * 0.787 - s * 0.213, 0.715 - c * 0.715 - s * 0.715, 0.072 - c * 0.072 + s * 0.928, 0, 0.213 - c * 0.213 + s * 0.143, 0.715 + c * 0.285 + s * 0.14, 0.072 - c * 0.072 - s * 0.283, 0, 0.213 - c * 0.213 - s * 0.787, 0.715 - c * 0.715 + s * 0.715, 0.072 + c * 0.928 + s * 0.072, 0],
    alpha: 1
  };
}

/** Parts of a value at spaces outside parentheses */
const wordsOf = (s: string) => s.match(/(?:[^\s(]|\([^)]*\))+/g) ?? [];

/** What a filter's text does, in order; undefined when it is no filter CSS reads. isColour: whether a word is a colour */
export function parseFilter(text: string, isColour: (s: string) => boolean): Step[] | undefined {
  const steps: Step[] = [];
  const rest = text.trim().replace(/([a-z-]+)\(((?:[^()]|\([^()]*\))*)\)\s*/gi, (whole, name: string, inside: string) => {
    const arg = inside.trim();
    const kind = name.toLowerCase();
    if (kind === 'blur') {
      const blur = arg ? lengthOf(arg) : 0;
      if (blur === undefined || blur < 0) return whole;
      steps.push({ blur });
    } else if (kind === 'hue-rotate') {
      const a = angleOf(arg);
      if (a === undefined) return whole;
      steps.push(hueRotated(a));
    } else if (kind === 'drop-shadow') {
      const words = wordsOf(arg);
      const lengths = words.map(lengthOf);
      const at = lengths.findIndex((v) => v !== undefined);
      const [x, y, blur = 0] = lengths.slice(at).filter((v) => v !== undefined);
      const others = words.filter((_, i) => lengths[i] === undefined);
      const colour = others[0] ?? 'black';
      if (x === undefined || y === undefined || blur < 0 || others.length > 1 || words.length - others.length > 3 || !isColour(colour)) return whole;
      steps.push({ shadow: { x, y, blur, colour } });
    } else {
      const v = amountOf(arg);
      const make = Object.hasOwn(COLOURS, kind) ? COLOURS[kind] : undefined;
      if (v === undefined || !make) return whole;
      steps.push(make(v));
    }
    return '';
  });
  return rest || !steps.length ? undefined : steps;
}

/** How far a filter's result reaches past what is drawn, in px */
export const reachOf = (steps: Step[]) => Math.ceil(steps.reduce((n, s) => n + ('blur' in s ? s.blur * 3 : 'shadow' in s ? s.shadow.blur * 3 + Math.max(Math.abs(s.shadow.x), Math.abs(s.shadow.y)) : 0), 0));

/** A line of n values blurred by one box of `size`, reaching `before` back; outside the line is 0 */
function box(from: Float32Array, to: Float32Array, n: number, size: number, before: number) {
  let sum = 0;
  for (let i = -before; i < size - before; i++) sum += i >= 0 && i < n ? (from[i] ?? 0) : 0;
  for (let i = 0; i < n; i++) {
    to[i] = sum / size;
    const [out, next] = [i - before, i - before + size];
    sum += (next < n ? (from[next] ?? 0) : 0) - (out >= 0 ? (from[out] ?? 0) : 0);
  }
}

/** Blurs a line in place, with `spare` as long */
function lineBlur(sigma: number): (line: Float32Array, spare: Float32Array, n: number) => void {
  if (sigma < 2) {
    const r = Math.ceil(sigma * 3);
    const kernel = Array.from({ length: 2 * r + 1 }, (_, i) => Math.exp(-((i - r) ** 2) / (2 * sigma * sigma)));
    const total = kernel.reduce((a, b) => a + b, 0);
    return (line, spare, n) => {
      for (let i = 0; i < n; i++) {
        let v = 0;
        for (let k = Math.max(-r, -i); k <= r && i + k < n; k++) v += (line[i + k] ?? 0) * (kernel[k + r] ?? 0);
        spare[i] = v / total;
      }
      line.set(spare.subarray(0, n));
    };
  }
  const d = Math.floor((sigma * 3 * Math.sqrt(2 * Math.PI)) / 4 + 0.5);
  const half = d >> 1;
  const boxes: [number, number][] = d % 2 ? [[d, half], [d, half], [d, half]] : [[d, half], [d, half - 1], [d + 1, half]];
  return (line, spare, n) => {
    let [from, to] = [line, spare];
    for (const [size, before] of boxes) {
      box(from, to, n, size, before);
      [from, to] = [to, from];
    }
    if (from !== line) line.set(from.subarray(0, n));
  };
}

/** Blurs pixels in place, transparent beyond their edge */
export function blurPixels(px: Uint8ClampedArray, width: number, height: number, sigma: number) {
  if (!(sigma > 0)) return;
  const blur = lineBlur(sigma);
  // Colour counts by its alpha
  const p = new Float32Array(px.length);
  for (let i = 0; i < px.length; i += 4) {
    const a = px[i + 3] ?? 0;
    if (!a) continue;
    p[i] = ((px[i] ?? 0) * a) / 255;
    p[i + 1] = ((px[i + 1] ?? 0) * a) / 255;
    p[i + 2] = ((px[i + 2] ?? 0) * a) / 255;
    p[i + 3] = a;
  }
  const n = Math.max(width, height);
  const [line, spare] = [new Float32Array(n), new Float32Array(n)];
  const pass = (lines: number, length: number, start: number, step: number) => {
    for (let l = 0; l < lines; l++)
      for (let c = 0; c < 4; c++) {
        const at = l * start + c;
        for (let i = 0; i < length; i++) line[i] = p[at + i * step] ?? 0;
        blur(line, spare, length);
        for (let i = 0; i < length; i++) p[at + i * step] = line[i] ?? 0;
      }
  };
  pass(height, width, width * 4, 4);
  pass(width, height, 4, width * 4);
  for (let i = 0; i < px.length; i += 4) {
    const a = p[i + 3] ?? 0;
    px[i + 3] = a;
    if (a <= 0) continue;
    px[i] = ((p[i] ?? 0) * 255) / a;
    px[i + 1] = ((p[i + 1] ?? 0) * 255) / a;
    px[i + 2] = ((p[i + 2] ?? 0) * 255) / a;
  }
}

export function colourPixels(px: Uint8ClampedArray, { matrix, alpha }: Colour) {
  const m = Float64Array.from(matrix, (v, i) => (i % 4 === 3 ? v * 255 : v));
  for (let i = 0; i < px.length; i += 4) {
    if (!px[i + 3]) continue;
    const [r, g, b] = [px[i] ?? 0, px[i + 1] ?? 0, px[i + 2] ?? 0];
    for (let k = 0; k < 3; k++) px[i + k] = (m[k * 4] ?? 0) * r + (m[k * 4 + 1] ?? 0) * g + (m[k * 4 + 2] ?? 0) * b + (m[k * 4 + 3] ?? 0);
    if (alpha < 1) px[i + 3] = (px[i + 3] ?? 0) * alpha;
  }
}

function context(width: number, height: number): Ctx {
  const g = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true });
  if (!g) throw new Error('canvas: the browser gave no 2D context for the filter');
  return g;
}

/** Filters all a layer holds */
function filtered(layer: Ctx, steps: Step[]) {
  const { width, height } = layer.canvas;
  layer.setTransform(1, 0, 0, 1, 0, 0);
  for (const s of steps) {
    if ('shadow' in s) {
      const { x, y, blur, colour } = s.shadow;
      const under = context(width, height);
      under.drawImage(layer.canvas, x, y);
      under.globalCompositeOperation = 'source-in';
      under.fillStyle = colour;
      under.fillRect(0, 0, width, height);
      const data = under.getImageData(0, 0, width, height);
      blurPixels(data.data, width, height, blur);
      under.putImageData(data, 0, 0);
      layer.globalCompositeOperation = 'destination-over';
      layer.drawImage(under.canvas, 0, 0);
      layer.globalCompositeOperation = 'source-over';
      continue;
    }
    const data = layer.getImageData(0, 0, width, height);
    if ('blur' in s) blurPixels(data.data, width, height, s.blur);
    else colourPixels(data.data, s);
    layer.putImageData(data, 0, 0);
  }
}

/** What a layer draws with as the canvas does; its alpha, compositing, shadow and clip belong to the result */
const STATE = ['fillStyle', 'strokeStyle', 'lineWidth', 'lineCap', 'lineJoin', 'miterLimit', 'lineDashOffset', 'font', 'textAlign', 'textBaseline', 'direction', 'letterSpacing', 'wordSpacing', 'fontKerning', 'fontStretch', 'fontVariantCaps', 'textRendering', 'lang', 'imageSmoothingEnabled', 'imageSmoothingQuality'];
const PATH = ['moveTo', 'lineTo', 'bezierCurveTo', 'quadraticCurveTo', 'arc', 'arcTo', 'ellipse', 'rect', 'roundRect', 'closePath'];
const DRAW = ['fill', 'stroke', 'fillRect', 'strokeRect', 'fillText', 'strokeText', 'drawImage'];

/**
 * Gives a context a filter: the calls that draw go through it while one is set. Answers how to set it, read it and
 * forget all of it (the canvas was given a new size, which resets the context)
 */
export function filterFor(ctx: Ctx): { get: () => string; set: (text: string) => boolean; forget: () => void } {
  const native = (name: string): ((...a: unknown[]) => unknown) => {
    const f: unknown = Reflect.get(ctx, name);
    return typeof f === 'function' ? (...a) => void Reflect.apply(f, ctx, a) : () => undefined;
  };
  let now: { text: string; steps: Step[] } = { text: 'none', steps: [] };
  let saved: (typeof now)[] = [];
  // The current path, which a context does not tell: made again on the layer, each part under the transform it had
  let path: [name: string, args: unknown[], under: DOMMatrix][] = [];
  const forget = () => {
    now = { text: 'none', steps: [] };
    saved = [];
    path = [];
  };
  const wrap = (name: string, f: (plain: (...a: unknown[]) => unknown, a: unknown[]) => unknown) => {
    const plain = native(name);
    Object.defineProperty(ctx, name, { configurable: true, writable: true, value: (...a: unknown[]) => f(plain, a) });
  };
  const [save, restore] = [native('save'), native('restore')];
  wrap('save', () => (saved.push(now), save()));
  wrap('restore', () => ((now = saved.pop() ?? now), restore()));
  wrap('reset', (plain) => (forget(), plain()));
  wrap('beginPath', (plain) => ((path = []), plain()));
  for (const name of PATH) wrap(name, (plain, a) => (path.push([name, a, ctx.getTransform()]), plain(...a)));
  const drawImage = native('drawImage');
  for (const name of DRAW)
    wrap(name, (plain, a) => {
      if (!now.steps.length) return plain(...a);
      const pad = reachOf(now.steps);
      const layer = context(ctx.canvas.width + 2 * pad, ctx.canvas.height + 2 * pad);
      const under = (m: DOMMatrix) => (layer.setTransform(1, 0, 0, 1, pad, pad), layer.transform(m.a, m.b, m.c, m.d, m.e, m.f));
      for (const k of STATE) if (k in ctx) Reflect.set(layer, k, Reflect.get(ctx, k));
      layer.setLineDash(ctx.getLineDash());
      const call = (n: string, args: unknown[]) => {
        const f: unknown = Reflect.get(layer, n);
        if (typeof f === 'function') Reflect.apply(f, layer, args);
      };
      if ((name === 'fill' || name === 'stroke') && !(a[0] instanceof Path2D))
        for (const [n, args, m] of path) {
          under(m);
          call(n, args);
        }
      under(ctx.getTransform());
      call(name, a);
      filtered(layer, now.steps);
      save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      drawImage(layer.canvas, -pad, -pad);
      restore();
      return undefined;
    });
  const probe = context(1, 1);
  const isColour = (s: string) => {
    probe.fillStyle = '#010203';
    probe.fillStyle = s;
    return probe.fillStyle !== '#010203' || /^#010203$/i.test(s);
  };
  return {
    get: () => now.text,
    set(text) {
      const none = /^\s*(none)?\s*$/i.test(text);
      const steps = none ? [] : parseFilter(text, isColour);
      if (steps) now = { text: none ? 'none' : text, steps };
      return !!steps;
    },
    forget
  };
}
