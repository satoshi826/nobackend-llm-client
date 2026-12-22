// An SVG drawn for the shell's rsvg-convert, on the sandbox page: a worker cannot draw one. The SVG is drawn as an image
// (<img>), in which browsers run no script and load no address, whatever it holds; and the page itself has no origin
// and the sandbox's CSP. What it names that is so left out is told, never dropped in silence. The app may share this
// page's thread, so it is drawn in parts, each asked for by the command (svg-command.ts) once it has the one before;
// and one that would unfold into very many elements, which would hold the browser before any part, is refused.
import { missingFonts } from './font-check';

const SVG = 'http://www.w3.org/2000/svg';
const XLINK = 'http://www.w3.org/1999/xlink';
const MAX_SIDE = 16384;
/** The canvas library's: the file may take as much memory as these pixels do */
const MAX_PIXELS = 36e6;
/** Longest one part may hold the page, about: beyond, the SVG is refused */
const MAX_PART_MS = 1000;
/** Most elements, each counted as often as it is drawn (<use>, markers, patterns, masks, filters) */
const MAX_DRAWN = 50_000;
/** Most text, its pictures' data aside: it is read whole at once */
const MAX_TEXT = 8e6;

/** files: the pictures it names, by the name it has for each, as data: URLs */
export interface SvgJob {
  svg: string;
  files: Record<string, string>;
  width?: number;
  height?: number;
  /** Within width and height, its proportions kept */
  keep: boolean;
  zoomX: number;
  zoomY: number;
  background?: string;
}
/** Asked by the command: the SVG to draw, then parts of it, rows from y */
export type ToPage = { open: SvgJob } | { y: number; rows: number };
/** notes: what the picture leaves out, or has otherwise than the SVG says. pixels: RGBA; ms: how long they took */
export type FromPage = { width: number; height: number; notes: string[] } | { pixels: ArrayBuffer; ms: number } | { error: string };

const PX: Record<string, number> = { '': 1, px: 1, pt: 4 / 3, pc: 16, in: 96, cm: 96 / 2.54, mm: 96 / 25.4, em: 16, rem: 16, ex: 8 };

const lengthOf = (v: string | null) => {
  const m = /^\s*([\d.]+(?:e[+-]?\d+)?)\s*([a-z]*)\s*$/i.exec(v ?? '');
  const n = Number(m?.[1]) * (PX[(m?.[2] ?? '').toLowerCase()] ?? NaN);
  return n > 0 ? n : undefined;
};

/** The SVG's own size in px: its width and height, else its viewBox's */
function sizeOf(root: Element): [number, number] | undefined {
  const box = (root.getAttribute('viewBox') ?? '').trim().split(/[\s,]+/).map(Number);
  const [, , bw, bh] = box.length === 4 && box.every(Number.isFinite) ? box : [];
  const w = lengthOf(root.getAttribute('width'));
  const h = lengthOf(root.getAttribute('height'));
  if (w && h) return [w, h];
  if (!bw || !bh || bw <= 0 || bh <= 0) return undefined;
  return w ? [w, (w * bh) / bw] : h ? [(h * bw) / bh, h] : [bw, bh];
}

function sized(o: SvgJob, [w, h]: [number, number]): [number, number, boolean] {
  if (o.width && o.height) {
    if (!o.keep) return [o.width, o.height, true];
    const k = Math.min(o.width / w, o.height / h);
    return [w * k, h * k, false];
  }
  if (o.width) return [o.width, (h * o.width) / w, false];
  if (o.height) return [(w * o.height) / h, o.height, false];
  return [w * o.zoomX, h * o.zoomY, o.zoomX !== o.zoomY];
}

const some = (list: Iterable<string>) => {
  const all = [...new Set(list)].map((s) => (s.length > 80 ? `${s.slice(0, 77)}…` : s));
  return `${all.slice(0, 5).join(', ')}${all.length > 5 ? ` and ${all.length - 5} more` : ''}`;
};

/** How many elements are drawn, each as often as something that names it is; one inside itself is not drawn again */
function drawnCount(doc: Document): number {
  const byId = new Map(Array.from(doc.querySelectorAll('[id]'), (el) => [el.id, el]));
  const named = (s: string) => Array.from(s.matchAll(/url\(\s*['"]?#([^'")]+)/g), (m) => m[1] ?? '');
  const byStyle = new Map<Element, string[]>();
  for (const style of doc.querySelectorAll('style'))
    for (const [, selector = '', rule = ''] of (style.textContent ?? '').matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const ids = named(rule);
      if (!ids.length) continue;
      let of: Iterable<Element>;
      try {
        of = doc.querySelectorAll(selector.trim());
      } catch {
        of = doc.querySelectorAll('*');
      }
      for (const el of of) byStyle.set(el, [...(byStyle.get(el) ?? []), ...ids]);
    }
  const counts = new Map<Element, number>();
  const count = (el: Element): number => {
    const known = counts.get(el);
    if (known !== undefined) return known;
    counts.set(el, 0);
    let n = 1;
    const ids = [...(byStyle.get(el) ?? [])];
    for (const a of Array.from(el.attributes)) ids.push(...(a.localName === 'href' && a.value.startsWith('#') ? [a.value.slice(1)] : named(a.value)));
    for (const id of el.localName === 'a' ? [] : ids) {
      const target = byId.get(id);
      if (target) n += count(target);
    }
    for (const c of el.children) n += count(c);
    counts.set(el, n);
    return n;
  };
  return count(doc.documentElement);
}

type Opened = { width: number; height: number; notes: string[]; part(y: number, rows: number): ArrayBuffer };

async function openSvg(o: SvgJob): Promise<Opened> {
  if (o.svg.length > MAX_TEXT && o.svg.replace(/data:[^"')]*/g, '').length > MAX_TEXT) throw new Error(`it is too heavy to draw here: more than ${MAX_TEXT / 1e6} MB of shapes and text; draw fewer`);
  const doc = new DOMParser().parseFromString(o.svg, 'image/svg+xml');
  const bad = doc.querySelector('parsererror');
  if (bad) {
    const text = (bad.textContent ?? '').replace(/\s+/g, ' ');
    throw new Error(`not well-formed XML: ${/error on line .*?(?= Below is|$)/.exec(text)?.[0].trim().slice(0, 300) ?? text.slice(0, 300)}`);
  }
  const root = doc.documentElement;
  if (root.localName !== 'svg' || root.namespaceURI !== SVG) throw new Error(`its root is <${root.nodeName}>${root.localName === 'svg' ? ' without xmlns="http://www.w3.org/2000/svg"' : ', not <svg>'}`);
  const own = sizeOf(root);
  if (!own && !(o.width && o.height)) throw new Error('it has no width and height nor a viewBox: add one, or give -w and -h');
  const [fw, fh, stretch] = sized(o, own ?? [o.width ?? 1, o.height ?? 1]);
  const [w, h] = [Math.max(1, Math.round(fw)), Math.max(1, Math.round(fh))];
  if (w > MAX_SIDE || h > MAX_SIDE || w * h > MAX_PIXELS) throw new Error(`${w}×${h} px is too large: at most ${MAX_SIDE} px a side and ${MAX_PIXELS / 1e6} megapixels. Give a smaller -w`);

  const elements = drawnCount(doc);
  if (elements > MAX_DRAWN) throw new Error(`it is too heavy to draw here: its elements are drawn ${elements < 1e9 ? elements.toLocaleString('en') : 'billions of'} times, counting what <use>, patterns, markers, masks and filters repeat; at most ${MAX_DRAWN.toLocaleString('en')}`);

  const notes: string[] = [];
  const left: string[] = [];
  let scripts = false;
  const families = new Set<string>();
  const outside = (css: string) => {
    for (const m of css.matchAll(/url\(\s*(['"]?)([^'")]+)\1\s*\)|@import\s+(['"])([^'"]+)\3/gi)) {
      const url = (m[2] ?? m[4] ?? '').trim();
      if (url && !/^(#|data:)/i.test(url)) left.push(url);
    }
    for (const m of css.matchAll(/font-family\s*:\s*([^;}]+)/gi)) if (m[1]) families.add(m[1].trim());
  };
  for (const n of doc.childNodes) if (n.nodeType === Node.PROCESSING_INSTRUCTION_NODE && /href=/.test(n.nodeValue ?? '')) left.push(/href=["']([^"']+)/.exec(n.nodeValue ?? '')?.[1] ?? 'a stylesheet');
  for (const m of o.svg.matchAll(/<!ENTITY\s[^>]*?\bSYSTEM\s+["']([^"']+)/g)) left.push(m[1] ?? '');
  for (const el of doc.querySelectorAll('*')) {
    if (el.localName === 'script') scripts = true;
    if (el.localName === 'style') outside(el.textContent ?? '');
    for (const a of Array.from(el.attributes)) {
      if (/^on/i.test(a.name)) scripts = true;
      else if (a.localName === 'font-family') families.add(a.value);
      else if ((a.localName === 'href' && el.localName !== 'a') || (a.localName === 'src' && el.localName !== 'script')) {
        const url = a.value.trim();
        const file = o.files[url];
        if (file) {
          el.setAttribute('href', file);
          if (a.namespaceURI === XLINK) el.removeAttributeNS(XLINK, 'href');
          if (a.localName === 'src') el.setAttribute('src', file);
        } else if (url && !/^(#|data:)/i.test(url) && el.localName !== 'script') left.push(url);
      } else outside(a.localName === 'style' ? a.value : a.value.includes('url(') ? a.value : '');
    }
  }
  if (scripts) notes.push('its scripts do not run: what they would draw is not in the picture');
  if (left.length) notes.push(`left out of the picture: ${some(left)} (an SVG loads no address here; an <image> of a file by its relative path is drawn)`);
  const canvas = document.createElement('canvas');
  const g = canvas.getContext('2d', { willReadFrequently: true });
  if (!g) throw new Error('this browser gave no canvas to draw on');
  const faces = new Set([...doc.querySelectorAll('style')].flatMap((s) => [...(s.textContent ?? '').matchAll(/@font-face\s*\{[^}]*?font-family\s*:\s*(['"]?)([^;'"}]+)\1/gi)].map((m) => (m[2] ?? '').trim())));
  const missing = [...families].flatMap((f) => (missingFonts(f, (list, text) => ((g.font = `40px ${list}`), g.measureText(text).width)) ?? []).filter((x) => !faces.has(x)));
  if (missing.length) notes.push(`no font ${some(missing)} here: that text is in the browser's default font`);

  // Drawn at the size asked for, not drawn small and enlarged
  if (!root.getAttribute('viewBox') && own) root.setAttribute('viewBox', `0 0 ${own[0]} ${own[1]}`);
  if (stretch) root.setAttribute('preserveAspectRatio', 'none');
  const background = o.background === 'none' ? undefined : o.background;
  if (background !== undefined) {
    g.fillStyle = '#010203';
    g.fillStyle = background;
    if (g.fillStyle === '#010203') throw new Error(`-b: ${JSON.stringify(background)} is no CSS colour`);
  }
  const imageOf = async (width: number, height: number) => {
    root.setAttribute('width', String(width));
    root.setAttribute('height', String(height));
    const img = new Image();
    // As a data: URL: from a blob: URL, an SVG with HTML in it (foreignObject) makes a canvas no page may read
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(root))}`;
    try {
      await img.decode();
    } catch {
      throw new Error('the browser could not draw it');
    }
    return img;
  };

  // One row can take as long as the whole where a browser filters all of it for any part (Safari), and nothing stops it
  // once begun: it is drawn at growing sizes first, up to the one whose next would take too long
  let before = Infinity;
  for (const k of [16, 8, 4, 2]) {
    const [kw, kh] = [Math.max(1, w / k), Math.max(1, h / k)];
    const small = await imageOf(kw, kh);
    canvas.width = Math.ceil(kw);
    canvas.height = 1;
    const from = performance.now();
    g.drawImage(small, 0, 0, kw, kh);
    g.getImageData(0, 0, 1, 1);
    const ms = performance.now() - from;
    const next = ms * Math.max(1, Math.min(4, ms / before));
    if (next > MAX_PART_MS) throw new Error(`it is too heavy to draw here at ${w}×${h} px (a single row of it would take a second or more, and the app would stand still): give a smaller -w, or use fewer or smaller filters and shapes`);
    before = ms;
  }
  const img = await imageOf(w, h);

  return {
    width: w,
    height: h,
    notes,
    part(y, rows) {
      canvas.width = w;
      canvas.height = rows;
      if (background !== undefined) {
        g.fillStyle = background;
        g.fillRect(0, 0, w, rows);
      }
      g.drawImage(img, 0, -y, w, h);
      return g.getImageData(0, 0, w, rows).data.buffer;
    }
  };
}

/** Answers the command behind `port` until it goes */
export function serveSvg(port: MessagePort) {
  let svg: Opened | undefined;
  const answer = async (m: ToPage): Promise<FromPage> => {
    if ('open' in m) {
      svg = await openSvg(m.open);
      return { width: svg.width, height: svg.height, notes: svg.notes };
    }
    if (!svg) throw new Error('no SVG is open');
    const from = performance.now();
    const pixels = svg.part(m.y, m.rows);
    return { pixels, ms: performance.now() - from };
  };
  port.onmessage = (e: MessageEvent<ToPage>) =>
    void answer(e.data).then(
      (m) => {
        port.postMessage(m, 'pixels' in m ? [m.pixels] : []);
      },
      (err: unknown) => {
        port.postMessage({ error: err instanceof Error ? err.message : String(err) } satisfies FromPage);
      }
    );
}
