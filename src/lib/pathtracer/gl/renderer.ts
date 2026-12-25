// The path tracer on WebGL2, for a browser without WebGPU: the same prepared scene (prepare.ts), drawn by fragment
// shaders (glsl/index.ts, shaders.ts). A picture is begun for a scene, a camera and a size; samples are added to it, a few at a
// time; the filter takes the noise out of what there is, and the canvas shows it.
// A context can be lost at any time (a phone takes it back when memory is short or the page is hidden): what is on
// the device is then made again from the prepared scene, and the picture starts over.
import type { PreparedScene } from '../prepare.ts';
import { cameraBasis, type Camera } from '../scene.ts';
import { uploadScene, type GlScene } from './scene.ts';
import { path } from './glsl/index.ts';
import { MAX_BOUNCES } from './glsl/path.ts';
import { RENDER } from './glsl/storage.ts';
import { CORNER, FILTER, MOMENTS, SHOW } from './shaders.ts';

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
}

/** How a picture's light is shown: how many times it counts, and whether it is tone mapped (Khronos PBR Neutral) */
export interface GlLook {
  exposure: number;
  neutral: boolean;
}

interface Program {
  program: WebGLProgram;
  uniforms: Map<string, WebGLUniformLocation | null>;
}

/** The sums of a picture's samples: the light, the first surface's colour, its normal and distance */
interface Sums {
  frame: WebGLFramebuffer;
  light: WebGLTexture;
  albedo: WebGLTexture;
  normal: WebGLTexture;
}

/** What is on the device: gone with the context */
interface Held {
  programs: Map<string, Program>;
  sums: [Sums, Sums] | undefined;
  filtered: [{ frame: WebGLFramebuffer; texture: WebGLTexture }, { frame: WebGLFramebuffer; texture: WebGLTexture }] | undefined;
  /** The size the targets were made for */
  width: number;
  height: number;
  scene: { of: PreparedScene; on: GlScene } | undefined;
}

/** The filter's passes: the pixels 1, 2, 4, 8 and 16 apart */
const PASSES = 5;

const given = <T>(value: T | null, what: string): T => {
  if (value === null) throw new Error(`The context is lost (${what})`);
  return value;
};

export class GlRenderer {
  readonly gl: WebGL2RenderingContext;
  private readonly canvas: HTMLCanvasElement | OffscreenCanvas;
  private held: Held = { programs: new Map(), sums: undefined, filtered: undefined, width: 0, height: 0, scene: undefined };
  /** The picture begun: what it is of, the samples it has, which of the two sums holds them, and whether the filter's result is of them */
  private of: { scene: PreparedScene; camera: Camera; options: GlOptions } | undefined;
  private taken = 0;
  private current = 0;
  /** Pixels in blocks of 2^block a side take the same path (0: each its own): only to measure what a device loses when neighbours go different ways */
  block = 0;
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
      this.held = { programs: new Map(), sums: undefined, filtered: undefined, width: 0, height: 0, scene: undefined };
      this.taken = 0;
      this.current = 0;
    });
  }

  /** A renderer that shows its pictures on the canvas. Refused with a reason where the browser cannot run it. */
  static create(canvas: HTMLCanvasElement | OffscreenCanvas): GlRenderer {
    const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false, powerPreference: 'high-performance', preserveDrawingBuffer: false });
    if (!(gl instanceof WebGL2RenderingContext)) throw new Error('This browser has no WebGL2');
    // The sums are 32-bit floats, which a context renders to only with this extension
    if (!gl.getExtension('EXT_color_buffer_float')) throw new Error('This device does not render to float textures (EXT_color_buffer_float)');
    return new GlRenderer(canvas, gl);
  }

  /** Whether the context is lost now: nothing is drawn until the browser gives it back */
  get lost(): boolean {
    return this.gone || this.gl.isContextLost();
  }

  /** The samples the picture has */
  get samples(): number {
    return this.taken;
  }

  /** The bytes the scene and the targets hold on the device */
  get bytes(): number {
    return (this.held.scene?.on.bytes ?? 0) + this.held.width * this.held.height * (2 * 3 * 16 + 2 * 8);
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
  private sampling(scene: PreparedScene, camera: Camera, sampler: GlOptions['sampler']): [string, () => string] {
    const render = (camera.lensRadius ?? 0) > 0 ? RENDER.lens : 0;
    const independent = sampler !== 'sobol';
    return [`path-${scene.features >>> 0}-${render}-${independent ? 'independent' : 'sobol'}`, () => path(scene.features, render, independent)];
  }

  /**
   * Builds the shaders a picture of the scene needs before its first sample, and gives the time that took, in ms
   * (the device may build them only when they are first drawn with: time the first sample too)
   */
  build(scene: PreparedScene, camera: Camera, sampler: GlOptions['sampler'] = 'independent'): number {
    const began = performance.now();
    this.program(...this.sampling(scene, camera, sampler));
    this.program('moments', () => MOMENTS);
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
    for (const sums of held.sums ?? []) {
      gl.deleteFramebuffer(sums.frame);
      for (const texture of [sums.light, sums.albedo, sums.normal]) gl.deleteTexture(texture);
    }
    for (const one of held.filtered ?? []) {
      gl.deleteFramebuffer(one.frame);
      gl.deleteTexture(one.texture);
    }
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
      return { frame: frame(light, albedo, normal), light, albedo, normal };
    };
    const filtered = (): { frame: WebGLFramebuffer; texture: WebGLTexture } => {
      const one = texture(gl.RGBA16F);
      return { frame: frame(one), texture: one };
    };
    held.sums = [sums(), sums()];
    held.filtered = [filtered(), filtered()];
    [held.width, held.height] = [w, h];
    if (gl.getError() === gl.OUT_OF_MEMORY) throw new Error('Too large for this device: it has no memory left for a picture of this size');
    return held.sums;
  }

  /** Begins a picture of the scene through the camera: it has no samples yet */
  begin(scene: PreparedScene, camera: Camera, options: GlOptions): void {
    this.of = { scene, camera, options };
    this.taken = 0;
    if (this.lost) return;
    const { gl, held } = this;
    if (held.scene?.of !== scene) {
      held.scene?.on.destroy();
      held.scene = undefined;
      held.scene = { of: scene, on: uploadScene(gl, scene) };
    }
    const sums = this.targets(options.width, options.height);
    gl.bindFramebuffer(gl.FRAMEBUFFER, sums[this.current]?.frame ?? null);
    gl.viewport(0, 0, options.width, options.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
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
    const uniform = this.use(...this.sampling(of.scene, camera, options.sampler));
    gl.uniform1i(uniform('uNodes'), this.bind(0, on.nodes));
    gl.uniform1i(uniform('uTriangles'), this.bind(1, on.triangles));
    gl.uniform1i(uniform('uAttributes'), this.bind(2, on.attributes));
    gl.uniform1i(uniform('uTables'), this.bind(3, on.tables));
    gl.uniform1i(uniform('uPixels'), this.bind(4, on.pixels, gl.TEXTURE_2D_ARRAY));
    gl.uniform1i(uniform('uLight'), this.bind(5, from.light));
    gl.uniform1i(uniform('uAlbedo'), this.bind(6, from.albedo));
    gl.uniform1i(uniform('uNormal'), this.bind(7, from.normal));
    gl.uniform1i(uniform('uBlock'), this.block);
    const basis = cameraBasis(camera, options.width, options.height);
    gl.uniform3f(uniform('params.camPos'), ...basis.position);
    gl.uniform3f(uniform('params.camForward'), ...basis.forward);
    gl.uniform3f(uniform('params.camRight'), ...basis.right);
    gl.uniform3f(uniform('params.camUp'), ...basis.up);
    gl.uniform1f(uniform('params.lens'), basis.lens);
    gl.uniform1f(uniform('params.focus'), basis.focus);
    gl.uniform1ui(uniform('params.width'), options.width);
    gl.uniform1ui(uniform('params.height'), options.height);
    gl.uniform1ui(uniform('params.maxBounces'), Math.min(options.maxBounces, MAX_BOUNCES));
    gl.uniform1ui(uniform('params.rrStart'), options.rrStart);
    gl.uniform1ui(uniform('params.seed'), options.seed >>> 0);
    gl.uniform1ui(uniform('params.frame'), options.frame >>> 0);
    gl.uniform1ui(uniform('params.first'), this.taken);
    gl.uniform1ui(uniform('params.count'), count);
    // Only a camera in the box around the solids (its lens too) can be within one
    const { solids } = of.scene;
    const reach = camera.lensRadius ?? 0;
    const inside = solids?.every((edge, k) => (k < 3 ? (camera.position[k] ?? 0) + reach >= edge : (camera.position[k - 3] ?? 0) - reach <= edge));
    gl.uniform1ui(uniform('params.submerged'), inside ? 1 : 0);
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

  /** The samples' sums and the picture's size, as the filter and the canvas read them */
  private guides(uniform: (name: string) => WebGLUniformLocation | null): boolean {
    const { gl, of } = this;
    const sums = this.held.sums?.[this.current];
    if (!of || !sums || this.taken === 0) return false;
    gl.uniform1i(uniform('uLight'), this.bind(5, sums.light));
    gl.uniform1i(uniform('uAlbedo'), this.bind(6, sums.albedo));
    gl.uniform1i(uniform('uNormal'), this.bind(7, sums.normal));
    gl.uniform1f(uniform('uSamples'), this.taken);
    gl.uniform2i(uniform('uSize'), of.options.width, of.options.height);
    return true;
  }

  /** Takes the noise out of the picture as it is now and shows that; plain: the samples' mean as it is */
  show(look: GlLook, plain = false): void {
    const { gl, of } = this;
    const filtered = this.held.filtered;
    if (this.lost || !of || !filtered) return;
    const { width, height } = of.options;
    gl.viewport(0, 0, width, height);
    if (!plain) {
      const moments = this.use('moments', () => MOMENTS);
      if (!this.guides(moments)) return;
      gl.bindFramebuffer(gl.FRAMEBUFFER, filtered[0].frame);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      const filter = this.use('filter', () => FILTER);
      this.guides(filter);
      for (let pass = 0; pass < PASSES; pass++) {
        const [from, to] = [filtered[pass % 2], filtered[1 - (pass % 2)]];
        if (!from || !to) return;
        gl.uniform1i(filter('uFrom'), this.bind(8, from.texture));
        gl.uniform1i(filter('uStep'), 1 << pass);
        gl.bindFramebuffer(gl.FRAMEBUFFER, to.frame);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      }
    }
    const show = this.use('show', () => SHOW);
    if (!this.guides(show)) return;
    gl.uniform1i(show('uFrom'), this.bind(8, filtered[PASSES % 2 === 0 ? 0 : 1].texture));
    gl.uniform1i(show('uPlain'), plain ? 1 : 0);
    gl.uniform2f(show('uCanvas'), this.canvas.width, this.canvas.height);
    gl.uniform2f(show('uLook'), look.exposure, look.neutral ? 1 : 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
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
        resolve();
      };
      channel.port1.onmessage = look;
      look();
    });
  }

  /** The picture's light: r, g, b, 1 for each pixel as floats, rows from the top, the mean of the samples */
  read(): Float32Array {
    const { gl, of } = this;
    const sums = this.held.sums?.[this.current];
    if (!of || !sums || this.lost) throw new Error('No picture to read');
    const { width, height } = of.options;
    const rows = new Float32Array(width * height * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, sums.frame);
    gl.readBuffer(gl.COLOR_ATTACHMENT0);
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.FLOAT, rows);
    const pixels = new Float32Array(width * height * 4);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const [to, from] = [(y * width + x) * 4, ((height - 1 - y) * width + x) * 4];
        for (let k = 0; k < 3; k++) pixels[to + k] = (rows[from + k] ?? 0) / this.taken;
        pixels[to + 3] = 1;
      }
    }
    return pixels;
  }

  /** Lets go of what it holds on the device */
  close(): void {
    const { gl, held } = this;
    held.scene?.on.destroy();
    for (const sums of held.sums ?? []) {
      gl.deleteFramebuffer(sums.frame);
      for (const texture of [sums.light, sums.albedo, sums.normal]) gl.deleteTexture(texture);
    }
    for (const one of held.filtered ?? []) {
      gl.deleteFramebuffer(one.frame);
      gl.deleteTexture(one.texture);
    }
    for (const { program } of held.programs.values()) gl.deleteProgram(program);
    this.held = { programs: new Map(), sums: undefined, filtered: undefined, width: 0, height: 0, scene: undefined };
    this.of = undefined;
  }
}
