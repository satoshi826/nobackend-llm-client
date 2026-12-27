// The path tracer on WebGL2, for a browser without WebGPU: the same prepared scene (prepare.ts), drawn by fragment
// shaders (glsl/index.ts, shaders.ts). A picture is begun for a scene, a camera and a size; samples are added to it, a
// few at a time; the filter takes the noise out of what there is, and the canvas shows it.
// A draw takes every pixel's path one segment further (the paths' state is kept in textures), so a pixel whose path
// has ended goes on with its next sample while a neighbour's path is still on its way: the GPUs measured run
// neighbours in step, and a draw that takes each path from the camera to its end makes them wait for the longest.
// A context can be lost at any time (a phone takes it back when memory is short or the page is hidden): what is on
// the device is then made again from the prepared scene, and the picture starts over.
import { NODE_WORDS } from '../bvh.ts';
import { ATTRIBUTE_WORDS, TRIANGLE_WORDS } from '../layout.ts';
import type { PlacedScene, PreparedScene } from '../prepare.ts';
import { cameraBasis, type Camera } from '../scene.ts';
import { shrinkFor, TooLarge, uploadScene, type GlScene } from './scene.ts';
import { guides } from './glsl/guides.ts';
import { path, segment } from './glsl/index.ts';
import { MAX_BOUNCES } from './glsl/path.ts';
import { RENDER } from './glsl/storage.ts';
import { CORNER, FILTER, MOMENTS, PROBE, RESOLVE, SHOW, TEMPORAL } from './shaders.ts';

/** What a picture is drawn with (RenderOptions' part that this renderer has) */
export interface GlOptions {
  width: number;
  height: number;
  maxBounces: number;
  rrStart: number;
  seed: number;
  frame: number;
  /** How a pixel's samples are spread: independent numbers without it (the Sobol sequence takes an eighth more time here) */
  sampler?: 'sobol' | 'independent';
  /**
   * Light without an area (a sun, a point or spot light) goes straight on through clear things to the surfaces
   * behind them, tinted by them: a lighter shadow in place of the light they gather, which this renderer leaves out
   * (glsl/storage.ts RENDER.clear)
   */
  clear?: boolean;
  /**
   * With clear: the most light a path brings that came upon it by itself after a rough surface, as the brightest of
   * its r, g, b (glsl/path.ts cameUpon); none: any
   */
  most?: number;
  /**
   * With paths a segment at a time: the samples each pixel takes and no more, and read() draws until each has them
   * (a picture to compare with another). Without it a pixel takes a sample whenever its path has ended.
   */
  samples?: number;
}

/** GlOptions.most for a picture shown at an exposure: so many times the light that shows as white */
export const mostAt = (exposure: number): number => 8 / exposure;

/** How a picture's light is shown: how many times it counts, and whether it is tone mapped (Khronos PBR Neutral) */
export interface GlLook {
  exposure: number;
  neutral: boolean;
}

interface Program {
  program: WebGLProgram;
  uniforms: Map<string, WebGLUniformLocation | null>;
}

/**
 * The sums of a picture's samples: the light, the first surface's colour, its normal and distance. mean, first: the
 * light alone as a target, and the other two.
 */
interface Sums {
  frame: WebGLFramebuffer;
  mean: WebGLFramebuffer;
  first: WebGLFramebuffer;
  light: WebGLTexture;
  albedo: WebGLTexture;
  normal: WebGLTexture;
}

/** A target of one texture */
interface Target {
  frame: WebGLFramebuffer;
  texture: WebGLTexture;
}

/** What a frame of a picture that moves is found by: the first surfaces' colour, and their normal and distance */
interface Guides {
  frame: WebGLFramebuffer;
  albedo: WebGLTexture;
  normal: WebGLTexture;
}

/** A picture carried from frame to frame: its light and the frames it is the mean of, and its luminance's moments */
interface History {
  frame: WebGLFramebuffer;
  light: WebGLTexture;
  moments: WebGLTexture;
}

/** The paths on their way, a segment further with each draw (glsl/index.ts SEGMENT): six textures of integers */
interface Paths {
  frame: WebGLFramebuffer;
  textures: WebGLTexture[];
}

/** What is on the device: gone with the context */
interface Held {
  programs: Map<string, Program>;
  sums: [Sums, Sums] | undefined;
  paths: [Paths, Paths] | undefined;
  probe: Target | undefined;
  filtered: [Target, Target] | undefined;
  guides: [Guides, Guides] | undefined;
  history: [History, History] | undefined;
  /** The size the targets were made for */
  width: number;
  height: number;
  scene: { of: PreparedScene; on: GlScene } | undefined;
}

/** The filter's passes: the pixels 1, 2, 4, 8 and 16 apart */
const PASSES = 5;
/** The most frames a pixel of a picture that moves is the mean of */
const FRAMES = 24;
/** The same where the scene has changed since the frame before: its light may be another at the same points */
const FRAMES_CHANGED = 4;
/**
 * The samples a picture carried over all those frames counts as, once the camera stands: enough that the picture
 * does not jump at the stop, few enough that the samples soon replace it (its edges are one ray a pixel, and its
 * light was lifted from a smaller picture)
 */
const CARRIED_WORTH = 4;
/** The pixels, each way, whose samples are counted (PROBE) */
const PROBED = 16;
/** The draws for a sample of each pixel: the most, and what a renderer starts with */
const MOST_DRAWS = 64;
const FIRST_DRAWS = 2;
/** With paths a segment at a time: the rays through each pixel that find its first surface, one more with each time samples are added */
const FOUND = 16;

/**
 * The bytes a scene and its picture may take on this device: an eighth of its memory as far as the browser tells it
 * (Chrome does, in steps and up to a most), or of 4 GB where it tells nothing. A page that takes more than the device
 * gives is ended by the browser, with all the person has in it.
 */
export function deviceBytes(): number {
  const told: unknown = typeof navigator === 'undefined' ? undefined : Reflect.get(navigator, 'deviceMemory');
  return ((typeof told === 'number' && told > 0 ? told : 4) * 2 ** 30) / 8;
}

const nothing = (): Held => ({ programs: new Map(), sums: undefined, paths: undefined, probe: undefined, filtered: undefined, guides: undefined, history: undefined, width: 0, height: 0, scene: undefined });

const given = <T>(value: T | null, what: string): T => {
  if (value === null) throw new Error(`The context is lost (${what})`);
  return value;
};

export class GlRenderer {
  readonly gl: WebGL2RenderingContext;
  private readonly canvas: HTMLCanvasElement | OffscreenCanvas;
  private held: Held = nothing();
  /** The picture begun: what it is of, the samples asked of it, and which of the two sums holds them */
  private of: { scene: PreparedScene; camera: Camera; options: GlOptions } | undefined;
  private taken = 0;
  private current = 0;
  /**
   * Paths a segment at a time: which of the two states holds them; the draws since the picture began; the samples a
   * pixel has finished, in the mean (counted when the device has drawn: done()), and whether the count is of the
   * paths as they are; the draws that give each pixel a sample, in the mean, as the last count found
   */
  private pathsAt = 0;
  /** The rays through each pixel that have found its first surface (the sums' other two are of so many) */
  private found = 1;
  private drawn = 0;
  private counted = 0;
  private probed = true;
  private draws = FIRST_DRAWS;
  /**
   * Each path whole in one draw, from the camera to its end: what a device without six targets of integers gets,
   * and what is measured against
   */
  whole = false;
  /**
   * The picture carried while the camera moves: its size, the camera of its last frame, which of the two histories
   * and guides hold it. shown: the frame on the canvas is its.
   */
  /** Whether the scene has changed since the last frame carried (moved) */
  private changed = false;
  private carried: { width: number; height: number; camera: Camera; at: number; shown: boolean } | undefined;
  /** With whole paths: pixels in blocks of 2^block a side take the same path (0: each its own), only to measure what a device loses when neighbours go different ways */
  block = 0;
  /**
   * The bytes the scene and the targets may take on the device. A scene that takes more has its textures' pixels made
   * fewer, and one that still takes more is refused (TooLarge), as is a picture too large for what is left.
   */
  memory = deviceBytes();
  /** The size of the largest picture to come: the targets are made for it (room) */
  private largest = { width: 0, height: 0 };
  /** How often the context was lost */
  losses = 0;
  private gone = false;

  private constructor(canvas: HTMLCanvasElement | OffscreenCanvas, gl: WebGL2RenderingContext) {
    this.canvas = canvas;
    this.gl = gl;
    canvas.addEventListener('webglcontextlost', (event) => {
      // (prevented: the browser then gives the context back when it can)
      event.preventDefault();
      this.gone = true;
      this.losses++;
    });
    canvas.addEventListener('webglcontextrestored', () => {
      this.gone = false;
      // (a context given back has no extension on: asked for again)
      gl.getExtension('EXT_color_buffer_float');
      this.held = nothing();
      this.taken = 0;
      this.current = 0;
      this.counted = 0;
      this.probed = true;
      this.carried = undefined;
    });
    this.whole = Number(gl.getParameter(gl.MAX_DRAW_BUFFERS)) < 6;
  }

  /**
   * A renderer that shows its pictures on the canvas, which keeps the last one (it can be copied at any time).
   * Refused with a reason where the browser cannot run it.
   */
  static create(canvas: HTMLCanvasElement | OffscreenCanvas): GlRenderer {
    const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false, powerPreference: 'high-performance', preserveDrawingBuffer: true });
    if (!(gl instanceof WebGL2RenderingContext)) throw new Error('This browser has no WebGL2');
    // The sums are 32-bit floats, which a context renders to only with this extension
    if (!gl.getExtension('EXT_color_buffer_float')) throw new Error('This device does not render to float textures (EXT_color_buffer_float)');
    return new GlRenderer(canvas, gl);
  }

  /** Whether the browser draws this context without a GPU, by the name it gives its renderer: far too slow to trace paths */
  get software(): boolean {
    const { gl } = this;
    const named = gl.getExtension('WEBGL_debug_renderer_info');
    const name: unknown = gl.getParameter(named ? named.UNMASKED_RENDERER_WEBGL : gl.RENDERER);
    return typeof name === 'string' && /swiftshader|llvmpipe|softpipe|software|basic render/i.test(name);
  }

  /** Whether the context is lost now: nothing is drawn until the browser gives it back */
  get lost(): boolean {
    return this.gone || this.gl.isContextLost();
  }

  /** The samples the picture has: of paths a segment at a time, those a pixel has finished, in the mean */
  get samples(): number {
    if (this.whole) return this.taken;
    this.count();
    return this.counted;
  }

  /** The samples the sums are of */
  private get summed(): number {
    return this.whole ? this.taken : this.found;
  }

  /** The bytes the targets for pictures up to a size take: the sums, the paths, the filter's, the guides and the picture carried, two of each */
  private targetBytes(width: number, height: number): number {
    return width * height * (2 * 3 * 16 + (this.whole ? 0 : 2 * 6 * 16) + 2 * 8 + 2 * (8 + 16) + 2 * 2 * 8);
  }

  /** The bytes the scene and the targets hold on the device */
  get bytes(): number {
    return (this.held.scene?.on.bytes ?? 0) + this.targetBytes(this.held.width, this.held.height);
  }

  /** The textures of the scene on the device have their sides halved so many times, for its memory */
  get shrunk(): number {
    return this.held.scene?.on.shrink ?? 0;
  }

  /**
   * Pictures up to this size are to come: a picture that moves is carried at its own size, which is larger than the
   * frames begun for it
   */
  room(width: number, height: number): void {
    this.largest = { width, height };
  }

  private program(name: string, fragment: () => string): Program {
    const { gl } = this;
    const had = this.held.programs.get(name);
    if (had) return had;
    const shader = (type: number, source: string): WebGLShader => {
      const one = given(gl.createShader(type), 'a shader');
      gl.shaderSource(one, source);
      gl.compileShader(one);
      return one;
    };
    const program = given(gl.createProgram(), 'a program');
    const [vertex, pixel] = [shader(gl.VERTEX_SHADER, CORNER), shader(gl.FRAGMENT_SHADER, fragment())];
    gl.attachShader(program, vertex);
    gl.attachShader(program, pixel);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error(`The shader '${name}' was not built: ${gl.getProgramInfoLog(program) ?? ''} ${gl.getShaderInfoLog(pixel) ?? ''}`);
    gl.deleteShader(vertex);
    gl.deleteShader(pixel);
    const made = { program, uniforms: new Map<string, WebGLUniformLocation | null>() };
    this.held.programs.set(name, made);
    return made;
  }

  /** The samples' shader for a scene, a camera and the samples' numbers: one for each set of features */
  private sampling(scene: PreparedScene, camera: Camera, { sampler, clear }: Pick<GlOptions, 'sampler' | 'clear'>): [string, () => string] {
    const render = ((camera.lensRadius ?? 0) > 0 ? RENDER.lens : 0) | (clear ? RENDER.clear : 0);
    const independent = sampler !== 'sobol';
    return [`${this.whole ? 'path' : 'segment'}-${scene.features >>> 0}-${render}-${independent ? 'independent' : 'sobol'}`, () => (this.whole ? path : segment)(scene.features, render, independent)];
  }

  /**
   * Builds the shaders a picture of the scene needs before its first sample, and gives the time that took, in ms
   * (the device may build them only when they are first drawn with: time the first sample too)
   */
  build(scene: PreparedScene, camera: Camera, options: Pick<GlOptions, 'sampler' | 'clear'> = {}): number {
    const began = performance.now();
    this.program(...this.sampling(scene, camera, options));
    this.program(`guides-${scene.features >>> 0}`, () => guides(scene.features));
    this.program('temporal', () => TEMPORAL);
    this.program('moments', () => MOMENTS);
    if (!this.whole) this.program('resolve', () => RESOLVE);
    this.program('filter', () => FILTER);
    this.program('show', () => SHOW);
    return performance.now() - began;
  }

  private use(name: string, fragment: () => string): (uniform: string) => WebGLUniformLocation | null {
    const { gl } = this;
    const { program, uniforms } = this.program(name, fragment);
    gl.useProgram(program);
    return (uniform) => {
      if (!uniforms.has(uniform)) uniforms.set(uniform, gl.getUniformLocation(program, uniform));
      return uniforms.get(uniform) ?? null;
    };
  }

  private bind(unit: number, texture: WebGLTexture, target: number = this.gl.TEXTURE_2D): number {
    this.gl.activeTexture(this.gl.TEXTURE0 + unit);
    this.gl.bindTexture(target, texture);
    return unit;
  }

  /** The targets, for pictures up to this size */
  private targets(width: number, height: number): NonNullable<Held['sums']> {
    const { gl, held } = this;
    if (held.sums && held.width >= width && held.height >= height) return held.sums;
    this.dropSums();
    this.dropCarried();
    const [w, h] = [Math.max(width, held.width), Math.max(height, held.height)];
    const texture = (format: number): WebGLTexture => {
      const one = given(gl.createTexture(), 'a target');
      gl.bindTexture(gl.TEXTURE_2D, one);
      gl.texStorage2D(gl.TEXTURE_2D, 1, format, w, h);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      return one;
    };
    const frame = (...textures: WebGLTexture[]): WebGLFramebuffer => {
      const one = given(gl.createFramebuffer(), 'a target');
      gl.bindFramebuffer(gl.FRAMEBUFFER, one);
      textures.forEach((attached, k) => gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + k, gl.TEXTURE_2D, attached, 0));
      gl.drawBuffers(textures.map((_, k) => gl.COLOR_ATTACHMENT0 + k));
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE && !gl.isContextLost()) throw new Error('This device does not render to these targets');
      return one;
    };
    const sums = (): Sums => {
      const [light, albedo, normal] = [texture(gl.RGBA32F), texture(gl.RGBA32F), texture(gl.RGBA32F)];
      return { frame: frame(light, albedo, normal), mean: frame(light), first: frame(albedo, normal), light, albedo, normal };
    };
    const paths = (): Paths => {
      const textures = [0, 1, 2, 3, 4, 5].map(() => texture(gl.RGBA32UI));
      return { frame: frame(...textures), textures };
    };
    const filtered = (): Target => {
      const one = texture(gl.RGBA16F);
      return { frame: frame(one), texture: one };
    };
    const found = (): Guides => {
      const [albedo, normal] = [texture(gl.RGBA16F), texture(gl.RGBA32F)];
      return { frame: frame(albedo, normal), albedo, normal };
    };
    held.sums = [sums(), sums()];
    if (!this.whole) held.paths = [paths(), paths()];
    const first = filtered();
    held.filtered = [first, filtered()];
    held.guides = [found(), found()];
    // (a frame joined to the picture is written with the filter's first input beside it)
    const carried = (): History => {
      const [light, moments] = [texture(gl.RGBA16F), texture(gl.RGBA16F)];
      return { frame: frame(light, moments, first.texture), light, moments };
    };
    held.history = [carried(), carried()];
    [held.width, held.height] = [w, h];
    if (gl.getError() === gl.OUT_OF_MEMORY) throw new TooLarge('Too large for this device: it has no memory left for a picture of this size');
    return held.sums;
  }

  private dropSums(): void {
    const { gl, held } = this;
    for (const sums of held.sums ?? []) {
      for (const frame of [sums.frame, sums.mean, sums.first]) gl.deleteFramebuffer(frame);
      for (const texture of [sums.light, sums.albedo, sums.normal]) gl.deleteTexture(texture);
    }
    for (const paths of held.paths ?? []) {
      gl.deleteFramebuffer(paths.frame);
      for (const texture of paths.textures) gl.deleteTexture(texture);
    }
    held.sums = held.paths = undefined;
  }

  /** Lets go of the targets beside the sums */
  private dropCarried(): void {
    const { gl, held } = this;
    for (const one of held.filtered ?? []) {
      gl.deleteFramebuffer(one.frame);
      gl.deleteTexture(one.texture);
    }
    for (const one of held.guides ?? []) {
      gl.deleteFramebuffer(one.frame);
      for (const texture of [one.albedo, one.normal]) gl.deleteTexture(texture);
    }
    for (const one of held.history ?? []) {
      gl.deleteFramebuffer(one.frame);
      for (const texture of [one.light, one.moments]) gl.deleteTexture(texture);
    }
    held.filtered = held.guides = held.history = undefined;
    this.carried = undefined;
  }

  /** Begins a picture of the scene through the camera: it has no samples yet */
  begin(scene: PreparedScene, camera: Camera, options: GlOptions): void {
    this.of = { scene, camera, options };
    this.taken = 0;
    if (this.carried) this.carried.shown = false;
    if (this.lost) return;
    const { gl, held } = this;
    const [width, height] = [Math.max(options.width, this.largest.width, held.width), Math.max(options.height, this.largest.height, held.height)];
    const free = this.memory - this.targetBytes(width, height);
    if (free <= 0) throw new TooLarge(`Too large for this device: a picture of ${width} × ${height} takes ${Math.ceil(this.targetBytes(width, height) / 2 ** 20)} MB, and ${Math.floor(this.memory / 2 ** 20)} MB are taken as what it has`);
    // (a scene that is on the device with smaller textures than it needs now stays as it is)
    const shrink = shrinkFor(scene, free);
    if (held.scene?.of !== scene || held.scene.on.shrink < shrink) {
      held.scene?.on.destroy();
      held.scene = undefined;
      held.scene = { of: scene, on: uploadScene(gl, scene, shrink) };
    }
    const sums = this.targets(width, height);
    gl.bindFramebuffer(gl.FRAMEBUFFER, sums[this.current]?.frame ?? null);
    gl.viewport(0, 0, options.width, options.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    const paths = held.paths?.[this.pathsAt];
    const [first, other] = [sums[this.current]?.first, sums[1 - this.current]];
    const on = held.scene?.on;
    if (this.whole || !paths || !first || !other || !on) return;
    // No path is on its way, and no pixel has a sample
    gl.bindFramebuffer(gl.FRAMEBUFFER, paths.frame);
    for (let k = 0; k < paths.textures.length; k++) gl.clearBufferuiv(gl.COLOR, k, [0, 0, 0, 0]);
    [this.drawn, this.counted, this.probed] = [0, 0, true];
    // The first surfaces, which whole paths find as they go: here by a ray through each pixel's middle
    const look = this.use(`guides-${scene.features >>> 0}`, () => guides(scene.features));
    this.looking(look, on, scene, camera, options);
    this.through(look, 0, other);
    gl.bindFramebuffer(gl.FRAMEBUFFER, first);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    this.found = 1;
  }

  /**
   * Which of a pixel's rays the guides' shader sends: the first goes through its middle, the others are added to
   * what those before found (the first reads those sums too, which must not be what it draws to, and adds nothing)
   */
  private through(look: (name: string) => WebGLUniformLocation | null, ray: number, before: Sums): void {
    const { gl } = this;
    // (points that fill the pixel evenly, however many are taken)
    gl.uniform2f(look('uWithin'), (0.5 + ray * 0.7548776662) % 1, (0.5 + ray * 0.569840291) % 1);
    // (and the lens: the first through its middle)
    const [far, round] = [Math.sqrt((ray * 0.6180339887) % 1), 2 * Math.PI * ((ray * 0.3247179572) % 1)];
    gl.uniform2f(look('uLensAt'), far * Math.cos(round), far * Math.sin(round));
    gl.uniform1f(look('uShare'), (0.5 + ray * 0.4142135624) % 1);
    gl.uniform1i(look('uBefore'), ray > 0 ? 1 : 0);
    gl.uniform1i(look('uAlbedo'), this.bind(6, before.albedo));
    gl.uniform1i(look('uNormal'), this.bind(7, before.normal));
  }

  /** One more ray through each pixel to its first surface, through another point of the pixel, added to those before */
  private find(): void {
    const { gl, of, held } = this;
    const [from, to] = [held.sums?.[this.current], held.sums?.[1 - this.current]];
    if (!of || !from || !to || !held.scene) return;
    const look = this.use(`guides-${of.scene.features >>> 0}`, () => guides(of.scene.features));
    this.looking(look, held.scene.on, of.scene, of.camera, of.options);
    this.through(look, this.found, from);
    gl.bindFramebuffer(gl.FRAMEBUFFER, to.first);
    gl.viewport(0, 0, of.options.width, of.options.height);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    this.current = 1 - this.current;
    this.found++;
  }

  /**
   * The scene made the one whose things have moved, whose lights or materials have changed (prepare.ts placeScene,
   * with the scene's own tables as what is kept: { bytes: scene.tables.byteLength, head: scene.head }). The scene's
   * buffers are written over, so it is what a lost context is made again from; on the device only the tree over the
   * instances and the tables' head are sent again, or all the tables where they are others, and the rows of the
   * meshes posed otherwise (placed.posed). A picture begun is of the scene as it was: begin another.
   */
  moved(scene: PreparedScene, placed: PlacedScene): void {
    new Uint8Array(scene.nodes).set(new Uint8Array(placed.nodes));
    const head = placed.tables.byteLength === placed.head && placed.head === scene.head;
    if (head) new Uint8Array(scene.tables).set(new Uint8Array(placed.tables));
    else scene.tables = placed.tables;
    scene.head = placed.head;
    scene.features = placed.features;
    scene.links = placed.links;
    scene.tried = placed.tried;
    if (placed.solids) scene.solids = placed.solids;
    else delete scene.solids;
    const posed = (placed.posed ?? []).map((part) => {
      const [node, triangle, attribute] = [part.node * NODE_WORDS, part.triangle * TRIANGLE_WORDS, part.triangle * ATTRIBUTE_WORDS];
      new Uint32Array(scene.nodes).set(part.nodes, node);
      scene.triangles.set(part.triangles, triangle);
      scene.attributes.set(part.attributes, attribute);
      const range = (from: number, length: number): [number, number] => [from, from + length];
      return { nodes: range(node, part.nodes.length), triangles: range(triangle, part.triangles.length), attributes: range(attribute, part.attributes.length) };
    });
    this.changed = true;
    if (!this.lost && this.held.scene?.of === scene) this.held.scene.on.update(scene, placed.nodes.byteLength, head ? placed.head : 'all', posed);
  }

  /** The scene and the camera, as the shaders that send rays read them */
  private looking(uniform: (name: string) => WebGLUniformLocation | null, on: GlScene, scene: PreparedScene, camera: Camera, options: GlOptions): void {
    const { gl } = this;
    gl.uniform1i(uniform('uNodes'), this.bind(0, on.nodes));
    gl.uniform1i(uniform('uTriangles'), this.bind(1, on.triangles));
    gl.uniform1i(uniform('uAttributes'), this.bind(2, on.attributes));
    gl.uniform1i(uniform('uTables'), this.bind(3, on.tables));
    gl.uniform1i(uniform('uPixels'), this.bind(4, on.pixels, gl.TEXTURE_2D_ARRAY));
    gl.uniform1i(uniform('uShrink'), on.shrink);
    const basis = cameraBasis(camera, options.width, options.height);
    gl.uniform3f(uniform('params.camPos'), ...basis.position);
    gl.uniform3f(uniform('params.camForward'), ...basis.forward);
    gl.uniform3f(uniform('params.camRight'), ...basis.right);
    gl.uniform3f(uniform('params.camUp'), ...basis.up);
    gl.uniform1f(uniform('params.lens'), basis.lens);
    gl.uniform1f(uniform('params.focus'), basis.focus);
    gl.uniform1f(uniform('params.most'), options.most ?? 0);
    gl.uniform1ui(uniform('params.width'), options.width);
    gl.uniform1ui(uniform('params.height'), options.height);
    gl.uniform1ui(uniform('params.maxBounces'), Math.min(options.maxBounces, MAX_BOUNCES));
    gl.uniform1ui(uniform('params.rrStart'), options.rrStart);
    gl.uniform1ui(uniform('params.seed'), options.seed >>> 0);
    gl.uniform1ui(uniform('params.frame'), options.frame >>> 0);
    // Only a camera in the box around the solids (its lens too) can be within one
    const reach = camera.lensRadius ?? 0;
    const inside = scene.solids?.every((edge, k) => (k < 3 ? (camera.position[k] ?? 0) + reach >= edge : (camera.position[k - 3] ?? 0) - reach <= edge));
    gl.uniform1ui(uniform('params.submerged'), inside ? 1 : 0);
  }

  /**
   * Adds samples to the picture: so many for each pixel. bands: the draws the picture is cut into, top to bottom
   * (a device ends a draw that takes too long, and the context with it).
   */
  add(count: number, bands = 1): void {
    const { gl, of } = this;
    if (!of) throw new Error('No picture is begun');
    if (this.lost) return;
    // (after a lost context: the scene and the targets again, and the picture from its first sample)
    if (!this.held.scene || !this.held.sums) this.begin(of.scene, of.camera, of.options);
    const { options, camera } = of;
    const on = this.held.scene?.on;
    const from = this.held.sums?.[this.current];
    const to = this.held.sums?.[1 - this.current];
    if (!on || !from || !to) return;
    // (a picture that is added to again stands)
    // (with a lens twice as many, two at a time: what is out of focus is spread over many pixels)
    const lens = (camera.lensRadius ?? 0) > 0 ? 2 : 1;
    for (let k = 0; k < lens && !this.whole && this.drawn > 0 && this.found < FOUND * lens; k++) this.find();
    const uniform = this.use(...this.sampling(of.scene, camera, options));
    this.looking(uniform, on, of.scene, camera, options);
    if (!this.whole) {
      this.taken += count;
      gl.uniform1ui(uniform('params.count'), options.samples ?? 0xffffffff);
      this.advance(uniform, Math.ceil(count * this.draws));
      return;
    }
    gl.uniform1i(uniform('uLight'), this.bind(5, from.light));
    gl.uniform1i(uniform('uAlbedo'), this.bind(6, from.albedo));
    gl.uniform1i(uniform('uNormal'), this.bind(7, from.normal));
    gl.uniform1i(uniform('uBlock'), this.block);
    gl.uniform1ui(uniform('params.first'), this.taken);
    gl.uniform1ui(uniform('params.count'), count);
    gl.bindFramebuffer(gl.FRAMEBUFFER, to.frame);
    gl.viewport(0, 0, options.width, options.height);
    gl.enable(gl.SCISSOR_TEST);
    for (let band = 0; band < bands; band++) {
      const [low, high] = [Math.floor((band * options.height) / bands), Math.floor(((band + 1) * options.height) / bands)];
      gl.scissor(0, options.height - high, options.width, high - low);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      if (bands > 1) gl.flush();
    }
    gl.disable(gl.SCISSOR_TEST);
    this.current = 1 - this.current;
    this.taken += count;
  }

  /** So many draws, each of which takes the paths a segment further (the samples' shader is in use), and the pixels' samples counted after them */
  private advance(uniform: (name: string) => WebGLUniformLocation | null, draws: number): void {
    const { gl, of, held } = this;
    if (!of || !held.paths) return;
    const { width, height } = of.options;
    gl.viewport(0, 0, width, height);
    for (let k = 0; k < draws; k++) {
      const [from, to] = [held.paths[this.pathsAt], held.paths[1 - this.pathsAt]];
      if (!from || !to) return;
      gl.uniform1iv(
        uniform('uState'),
        from.textures.map((texture, unit) => this.bind(5 + unit, texture))
      );
      gl.bindFramebuffer(gl.FRAMEBUFFER, to.frame);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      this.pathsAt = 1 - this.pathsAt;
    }
    this.drawn += draws;
    const counts = held.paths[this.pathsAt]?.textures[4];
    if (!counts) return;
    if (!held.probe) {
      const texture = given(gl.createTexture(), 'a target');
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32F, PROBED, PROBED);
      const frame = given(gl.createFramebuffer(), 'a target');
      gl.bindFramebuffer(gl.FRAMEBUFFER, frame);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
      held.probe = { frame, texture };
    }
    const probe = this.use('probe', () => PROBE);
    gl.uniform1i(probe('uCounts'), this.bind(5, counts));
    gl.uniform2i(probe('uSize'), width, height);
    gl.uniform1f(probe('uSide'), PROBED);
    gl.bindFramebuffer(gl.FRAMEBUFFER, held.probe.frame);
    gl.viewport(0, 0, PROBED, PROBED);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    this.probed = false;
  }

  /**
   * Reads the pixels' samples counted after the last draws (it waits for the device where that has not drawn them
   * yet), and with them the draws that give each pixel a sample in the mean
   */
  private count(): void {
    const { gl, held } = this;
    if (this.probed || this.lost || !held.probe) return;
    this.probed = true;
    const read = new Float32Array(PROBED * PROBED * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, held.probe.frame);
    gl.readBuffer(gl.COLOR_ATTACHMENT0);
    gl.readPixels(0, 0, PROBED, PROBED, gl.RGBA, gl.FLOAT, read);
    let samples = 0;
    for (let i = 0; i < read.length; i += 4) samples += read[i] ?? 0;
    this.counted = samples / (PROBED * PROBED);
    if (this.counted >= 0.5 && this.of?.options.samples === undefined) this.draws = Math.min(MOST_DRAWS, Math.max(1, this.drawn / this.counted));
  }

  /** The paths' state as the light's sum of one sample (RESOLVE), which the filter and the canvas read */
  private resolve(): void {
    const { gl, of, held } = this;
    const paths = held.paths?.[this.pathsAt];
    const sums = held.sums?.[this.current];
    const [radiance, counts, light] = [paths?.textures[3], paths?.textures[4], paths?.textures[5]];
    if (this.whole || !of || !sums || !radiance || !counts || !light) return;
    const resolve = this.use('resolve', () => RESOLVE);
    gl.uniform1i(resolve('uPath'), this.bind(5, radiance));
    gl.uniform1i(resolve('uCounts'), this.bind(6, counts));
    gl.uniform1i(resolve('uSums'), this.bind(7, light));
    gl.uniform1f(resolve('uTimes'), this.found);
    gl.bindFramebuffer(gl.FRAMEBUFFER, sums.mean);
    gl.viewport(0, 0, of.options.width, of.options.height);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  /** What the filter and the canvas read beside the light: the first surfaces' colour and normal as sums of so many samples, and the picture's size */
  private guided(uniform: (name: string) => WebGLUniformLocation | null, light: WebGLTexture, albedo: WebGLTexture, normal: WebGLTexture, samples: number, width: number, height: number): void {
    const { gl } = this;
    gl.uniform1i(uniform('uLight'), this.bind(5, light));
    gl.uniform1i(uniform('uAlbedo'), this.bind(6, albedo));
    gl.uniform1i(uniform('uNormal'), this.bind(7, normal));
    gl.uniform1f(uniform('uSamples'), samples);
    gl.uniform1f(uniform('uCount'), this.whole ? this.taken : Math.max(1, this.counted));
    // (an integer texture in any case: a sampler must have one of its kind)
    const counts = this.held.paths?.[this.pathsAt]?.textures[4] ?? this.held.scene?.on.nodes;
    if (counts) gl.uniform1i(uniform('uCounts'), this.bind(13, counts));
    gl.uniform1i(uniform('uCounted'), this.whole ? 0 : 1);
    gl.uniform2i(uniform('uSize'), width, height);
    const camera = this.of?.camera;
    const lens = camera?.lensRadius ?? 0;
    const focus = camera ? (camera.focusDistance ?? Math.hypot(...camera.target.map((v, k) => v - (camera.position[k] ?? 0)))) : 1;
    gl.uniform2f(uniform('uLens'), camera && lens > 0 ? (lens * height) / (2 * focus * Math.tan((camera.fovY * Math.PI) / 360)) : 0, focus);
  }

  /**
   * A frame of a picture that moves: the samples so far, taken of a smaller picture (begin and add), are joined to the frames before at the picture's own size, each pixel with what the picture had where
   * its surface was seen from the camera of the frame before. show() then shows the picture so carried.
   */
  carry(width: number, height: number): void {
    const { gl, of, held } = this;
    const sums = held.sums?.[this.current];
    const on = held.scene?.on;
    if (this.lost || !of || !sums || !on || !held.filtered || !held.guides || !held.history || this.taken === 0) return;
    const { camera, options } = of;
    const had = this.carried?.width === width && this.carried.height === height ? this.carried : undefined;
    const at = had ? 1 - had.at : 0;
    const [found, joined] = [held.guides[at], held.history[at]];
    const [foundBefore, joinedBefore] = [held.guides[1 - at], held.history[1 - at]];
    if (!found || !joined || !foundBefore || !joinedBefore) return;
    this.resolve();
    // The first surfaces at the picture's own size
    const look = this.use(`guides-${of.scene.features >>> 0}`, () => guides(of.scene.features));
    this.looking(look, on, of.scene, camera, { ...options, width, height });
    this.through(look, 0, sums);
    gl.bindFramebuffer(gl.FRAMEBUFFER, found.frame);
    gl.viewport(0, 0, width, height);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    // The smaller picture's light over its first surfaces' colour
    const moments = this.use('moments', () => MOMENTS);
    this.guided(moments, sums.light, sums.albedo, sums.normal, this.summed, options.width, options.height);
    gl.uniform1i(moments('uHistory'), this.bind(10, sums.light));
    gl.uniform1f(moments('uWorth'), 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, held.filtered[1].frame);
    gl.viewport(0, 0, options.width, options.height);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    // Joined to the frames before
    const join = this.use('temporal', () => TEMPORAL);
    this.guided(join, sums.light, found.albedo, found.normal, 1, width, height);
    gl.uniform1i(join('uFrom'), this.bind(8, held.filtered[1].texture));
    gl.uniform1i(join('uLowNormal'), this.bind(9, sums.normal));
    gl.uniform1f(join('uLowSamples'), this.summed);
    gl.uniform2i(join('uLowSize'), options.width, options.height);
    gl.uniform1i(join('uHistory'), this.bind(10, joinedBefore.light));
    gl.uniform1i(join('uHistoryMoments'), this.bind(11, joinedBefore.moments));
    gl.uniform1i(join('uWas'), this.bind(12, foundBefore.normal));
    gl.uniform1f(join('uCap'), had ? (this.changed ? FRAMES_CHANGED : FRAMES) : 0);
    this.changed = false;
    const basis = (through: Camera): number[] => {
      const { position, forward, right, up } = cameraBasis(through, width, height);
      return [...position, ...forward, ...right, ...up];
    };
    gl.uniform3fv(join('uCamera'), basis(camera));
    gl.uniform3fv(join('uCameraWas'), basis(had?.camera ?? camera));
    gl.bindFramebuffer(gl.FRAMEBUFFER, joined.frame);
    gl.viewport(0, 0, width, height);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    this.carried = { width, height, camera, at, shown: true };
  }

  /** The filter over its first input, by those guides */
  private filter(light: WebGLTexture, albedo: WebGLTexture, normal: WebGLTexture, samples: number, width: number, height: number): void {
    const { gl } = this;
    const filtered = this.held.filtered;
    if (!filtered) return;
    gl.viewport(0, 0, width, height);
    const filter = this.use('filter', () => FILTER);
    this.guided(filter, light, albedo, normal, samples, width, height);
    for (let pass = 0; pass < PASSES; pass++) {
      const [from, to] = [filtered[pass % 2], filtered[1 - (pass % 2)]];
      if (!from || !to) return;
      gl.uniform1i(filter('uFrom'), this.bind(8, from.texture));
      gl.uniform1i(filter('uStep'), 1 << pass);
      gl.bindFramebuffer(gl.FRAMEBUFFER, to.frame);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
  }

  /**
   * The filter's result (plain: the samples' own mean) as a picture: on the canvas by a look, or without one as the
   * light itself, in the filter's target that does not hold the result
   */
  private onCanvas(look: GlLook | undefined, plain: boolean, light: WebGLTexture, albedo: WebGLTexture, normal: WebGLTexture, samples: number, width: number, height: number): void {
    const { gl } = this;
    const filtered = this.held.filtered;
    if (!filtered) return;
    const [result, other] = PASSES % 2 === 0 ? [filtered[0], filtered[1]] : [filtered[1], filtered[0]];
    const [across, down] = look ? [this.canvas.width, this.canvas.height] : [width, height];
    const show = this.use('show', () => SHOW);
    this.guided(show, light, albedo, normal, samples, width, height);
    gl.uniform1i(show('uFrom'), this.bind(8, result.texture));
    gl.uniform1i(show('uPlain'), plain ? 1 : 0);
    gl.uniform2f(show('uCanvas'), across, down);
    gl.uniform1i(show('uLinear'), look ? 0 : 1);
    gl.uniform2f(show('uLook'), look?.exposure ?? 1, look?.neutral ? 1 : 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, look ? null : other.frame);
    gl.viewport(0, 0, across, down);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  /**
   * Takes the noise out of the picture as it is now and shows that: the picture carried, after carry(); else the
   * picture begun, and with it what was carried to the same camera, which the samples replace as they add up.
   * plain: the samples' mean as it is.
   */
  show(look: GlLook, plain = false): void {
    const { of, held, carried } = this;
    const filtered = held.filtered;
    if (this.lost || !of || !filtered) return;
    if (carried?.shown && !plain) {
      const found = held.guides?.[carried.at];
      const joined = held.history?.[carried.at];
      if (found && joined) {
        this.filter(joined.light, found.albedo, found.normal, 1, carried.width, carried.height);
        this.onCanvas(look, false, joined.light, found.albedo, found.normal, 1, carried.width, carried.height);
      }
      return;
    }
    const sums = held.sums?.[this.current];
    if (!sums || this.taken === 0) return;
    const { width, height } = of.options;
    this.resolve();
    if (plain) {
      this.onCanvas(look, true, sums.light, sums.albedo, sums.normal, this.summed, width, height);
      return;
    }
    const joined = carried && carried.width === width && carried.height === height && JSON.stringify(carried.camera) === JSON.stringify(of.camera) ? held.history?.[carried.at] : undefined;
    this.clean(sums, joined);
    this.onCanvas(look, false, sums.light, sums.albedo, sums.normal, this.summed, width, height);
  }

  /** The noise taken out of the picture begun (its sums), with what was carried to the same camera beside its samples */
  private clean(sums: Sums, joined?: History): void {
    const { gl, of, held } = this;
    if (!of || !held.filtered) return;
    const { width, height } = of.options;
    const moments = this.use('moments', () => MOMENTS);
    this.guided(moments, sums.light, sums.albedo, sums.normal, this.summed, width, height);
    gl.uniform1i(moments('uHistory'), this.bind(10, joined?.light ?? sums.light));
    gl.uniform1f(moments('uWorth'), joined ? CARRIED_WORTH / FRAMES : 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, held.filtered[0].frame);
    gl.viewport(0, 0, width, height);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    this.filter(sums.light, sums.albedo, sums.normal, this.summed, width, height);
  }

  /** Ends when the device has done all that was asked of it so far */
  done(): Promise<void> {
    const { gl } = this;
    if (this.lost) return Promise.resolve();
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    return new Promise((resolve) => {
      // The browser tells of it between tasks only: asked again in a task of its own each time
      const channel = new MessageChannel();
      const look = (): void => {
        if (sync && !this.lost && gl.clientWaitSync(sync, 0, 0) === gl.TIMEOUT_EXPIRED) {
          channel.port2.postMessage(0);
          return;
        }
        gl.deleteSync(sync);
        channel.port1.close();
        this.count();
        resolve();
      };
      channel.port1.onmessage = look;
      look();
    });
  }

  /** With paths a segment at a time and a count of samples: draws until every pixel has them (it waits for the device) */
  private finish(): void {
    const { gl, of, held } = this;
    const asked = of?.options.samples;
    if (this.whole || !of || !held.paths || !held.scene || asked === undefined) return;
    const { width, height } = of.options;
    const counts = new Uint32Array(width * height * 4);
    for (let round = 0; round < 1024; round++) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, held.paths[this.pathsAt]?.frame ?? null);
      gl.readBuffer(gl.COLOR_ATTACHMENT4);
      gl.readPixels(0, 0, width, height, gl.RGBA_INTEGER, gl.UNSIGNED_INT, counts);
      let least = asked;
      for (let i = 0; i < counts.length; i += 4) least = Math.min(least, counts[i] ?? 0);
      if (least >= asked) return;
      const uniform = this.use(...this.sampling(of.scene, of.camera, of.options));
      this.looking(uniform, held.scene.on, of.scene, of.camera, of.options);
      gl.uniform1ui(uniform('params.count'), asked);
      this.advance(uniform, 8);
    }
  }

  /**
   * The picture's light: r, g, b, 1 for each pixel as floats, rows from the top, the mean of the samples (of all of
   * the picture's count, where it has one). cleaned: with the noise taken out, as show() shows it
   */
  read(cleaned = false): Float32Array {
    const { gl, of, held } = this;
    const sums = held.sums?.[this.current];
    if (!of || !sums || this.lost) throw new Error('No picture to read');
    this.finish();
    this.resolve();
    const { width, height } = of.options;
    const rows = new Float32Array(width * height * 4);
    const other = held.filtered?.[PASSES % 2 === 0 ? 1 : 0];
    let times = this.summed;
    if (cleaned && other) {
      this.clean(sums);
      this.onCanvas(undefined, false, sums.light, sums.albedo, sums.normal, this.summed, width, height);
      gl.bindFramebuffer(gl.FRAMEBUFFER, other.frame);
      times = 1;
    } else gl.bindFramebuffer(gl.FRAMEBUFFER, sums.frame);
    gl.readBuffer(gl.COLOR_ATTACHMENT0);
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.FLOAT, rows);
    const pixels = new Float32Array(width * height * 4);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const [to, from] = [(y * width + x) * 4, ((height - 1 - y) * width + x) * 4];
        for (let k = 0; k < 3; k++) pixels[to + k] = (rows[from + k] ?? 0) / times;
        pixels[to + 3] = 1;
      }
    }
    return pixels;
  }

  /** Lets go of what it holds on the device */
  close(): void {
    const { gl, held } = this;
    held.scene?.on.destroy();
    this.dropSums();
    this.dropCarried();
    if (held.probe) {
      gl.deleteFramebuffer(held.probe.frame);
      gl.deleteTexture(held.probe.texture);
    }
    for (const { program } of held.programs.values()) gl.deleteProgram(program);
    this.held = nothing();
    this.of = undefined;
  }
}
