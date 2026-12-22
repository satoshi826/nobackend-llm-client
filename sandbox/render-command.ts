// render: a scene (.gltf or .glb) drawn through its cameras into PNGs, added to the shell's commands by its worker
// (shell-host.ts) as gltf-transform is. It reads the scene and the files a .gltf names through the shell's
// filesystem, and the app draws its shots with the 3D view (src/lib/sandbox/view-3d.on-use.ts, sandbox/view-3d.js),
// lit and finished as the scene editor's preview has it: by the path tracer where the browser has WebGPU, as far as
// the line's time goes, else by three.js, and it says which. What it writes comes back as the line's change.
import type { Command, CommandContext } from '../src/lib/shell/types';
import { errno, resolvePath } from '../src/lib/shell/args';
import { isRecord } from '../src/lib/parse';
import type { Drawn, DrawnBy, Shots } from './shell-protocol';

const USAGE = 'render <scene.gltf|scene.glb> [--shot <camera>[,<camera>…]] [--size <width>x<height>] [-o <out.png>]';
/** The longest side drawn, in px */
const MOST = 2048;

/** sees: the one the output is for sees images, so it is told read_file shows the picture */
export function renderCommand(draw: (shots: Shots) => Promise<Drawn[]>, sees: boolean): Command {
  return {
    name: 'render',
    summary: "draw a scene through its cameras into PNGs, path traced where the browser has WebGPU and rasterized elsewhere, lit as the scene editor's preview",
    usage: USAGE,
    async run(ctx) {
      const fail = async (why: string) => {
        await ctx.stderr.write(`render: ${why}\n`);
        return 1;
      };
      const a = argsOf(ctx.argv.slice(1));
      if (typeof a === 'string') return fail(`${a}\nusage: ${USAGE}`);
      const path = resolvePath(ctx.cwd, a.scene);
      const name = path.slice(path.lastIndexOf('/') + 1);
      const dir = path.slice(0, path.lastIndexOf('/') + 1);
      const files: Record<string, Uint8Array> = {};
      try {
        files[name] = await ctx.fs.read(path);
      } catch (e) {
        return fail(`${a.scene}: ${errno(e) ?? String(e)}`);
      }
      let size = a.size;
      const gltf = /\.gltf$/i.test(name);
      if (!gltf && !/\.glb$/i.test(name)) return fail(`${a.scene}: not a .gltf or .glb`);
      const json = gltf ? jsonOf(files[name]) : glbJsonOf(files[name]);
      // A camera three cannot read fails deep in its loader: what is wrong is said here, by the camera's name
      const wrong = json && camerasWrong(json);
      if (wrong) return fail(`${a.scene}: ${wrong}`);
      if (gltf) {
        if (!json) return fail(`${a.scene}: not a .gltf (its JSON could not be read)`);
        for (const uri of urisOf(json)) {
          try {
            files[uri] = await ctx.fs.read(resolvePath(dir, uri));
          } catch (e) {
            return fail(`${a.scene} names ${uri}: ${errno(e) ?? String(e)}`);
          }
        }
        size ??= sizeOf(json);
      }
      const [width, height] = size ?? [1280, 960];
      // The shots are drawn together (the scene is read and made ready once), each into a picture of its own
      let drawn: Drawn[];
      try {
        drawn = await draw({ path: name, files, width, height, ...(a.shots ? { shots: a.shots } : {}) });
      } catch (e) {
        return fail(e instanceof Error ? e.message : String(e));
      }
      for (const [i, shot] of (a.shots ?? [undefined]).entries()) {
        const picture = drawn[i];
        if (!picture) return fail(`${shot ?? a.scene}: no picture came back`);
        const out = resolvePath(ctx.cwd, a.out ?? `${a.scene.replace(/\.gl(tf|b)$/i, '')}${shot ? `-${shot}` : ''}.png`);
        const said = `wrote ${out} (${width}×${height} px, ${howOf(picture)})${pastOf(picture.past)}${sees ? ': read_file shows it to you' : ''}`;
        const code = await write(ctx, out, new Uint8Array(await picture.png.arrayBuffer()), said);
        if (code) return code;
      }
      return 0;
    }
  };
}

/**
 * How the picture was drawn, after its size. Fewer samples than the scene asks for name what gives more; what
 * three.js's picture lacks is said, so it is not taken for the scene's fault
 */
function howOf(drawn: DrawnBy): string {
  if ('rasterized' in drawn) return `rasterized, without shadows or refraction${drawn.rasterized ? `: ${drawn.rasterized}` : ''}`;
  const { samples, of } = drawn;
  return samples < of ? `path traced with ${samples} of its ${of} samples: the line's timeout allowed no more` : `path traced with ${samples} sample${samples === 1 ? '' : 's'}`;
}

/** Where the scene's objects fall outside the picture, as a clause after its size; nothing when all are in it */
function pastOf(past: Drawn['past']): string {
  if (past === undefined) return '';
  if (past === 'all') return ', with none of the scene in the picture';
  const edges = past.length > 1 ? `${past.slice(0, -1).join(', ')} and ${past.at(-1)} edges` : `${past[0]} edge`;
  return `, the scene going past its ${edges}`;
}

/** Write the picture, then print `said` */
async function write(ctx: CommandContext, out: string, data: Uint8Array, said: string): Promise<number> {
  try {
    await ctx.fs.write(out, data);
  } catch (e) {
    await ctx.stderr.write(`render: ${out}: ${errno(e) ?? String(e)}\n`);
    return 1;
  }
  await ctx.stdout.write(`${said}\n`);
  return 0;
}

interface Args {
  scene: string;
  /** The cameras to draw through, in order (none: the scene's first) */
  shots?: string[];
  size?: [number, number];
  out?: string;
}

/** The arguments, or what is wrong with them */
function argsOf(argv: string[]): Args | string {
  const loose: string[] = [];
  const a: Partial<Args> = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? '';
    const value = argv[i + 1];
    if (arg === '--shot' || arg === '--size' || arg === '-o') {
      if (value === undefined) return `${arg} needs a value`;
      i++;
      if (arg === '--shot') {
        a.shots = value.split(',').map((s) => s.trim());
        if (a.shots.some((s) => !s)) return '--shot takes camera names, separated by commas';
      }
      else if (arg === '-o') a.out = value;
      else {
        const m = /^(\d+)x(\d+)$/.exec(value);
        const w = Number(m?.[1]);
        const h = Number(m?.[2]);
        if (!m || w < 16 || h < 16 || w > MOST || h > MOST) return `--size is <width>x<height>, each 16 to ${MOST} px`;
        a.size = [w, h];
      }
    } else if (arg.startsWith('-')) return `unknown option ${arg}`;
    else loose.push(arg);
  }
  if (loose.length !== 1 || !loose[0]) return loose.length ? 'one scene at a time' : 'which scene?';
  if (a.out && a.shots && a.shots.length > 1) return '-o names the picture of one shot: leave it out to write one per shot';
  return { ...a, scene: loose[0] };
}

function jsonOf(bytes: Uint8Array | undefined): Record<string, unknown> | undefined {
  try {
    const v: unknown = JSON.parse(new TextDecoder().decode(bytes));
    return isRecord(v) ? v : undefined;
  } catch {
    return undefined;
  }
}

/** A .glb's JSON chunk */
function glbJsonOf(bytes: Uint8Array | undefined): Record<string, unknown> | undefined {
  if (!bytes || bytes.length < 20) return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0, true) !== 0x46546c67 || view.getUint32(16, true) !== 0x4e4f534a) return undefined;
  return jsonOf(bytes.subarray(20, 20 + view.getUint32(12, true)));
}

const positive = (v: unknown) => typeof v === 'number' && v > 0;

/** What is wrong with the first of the scene's cameras that glTF's rules refuse, by its name and field, and why; undefined when none is */
export function camerasWrong(json: Record<string, unknown>): string | undefined {
  for (const [i, c] of listOf(json.cameras).entries()) {
    const name = `camera ${i}${isRecord(c) && typeof c.name === 'string' ? ` "${c.name}"` : ''}`;
    if (!isRecord(c)) return `${name} is not an object`;
    if (c.type !== 'perspective' && c.type !== 'orthographic') return `${name}: "type" is ${JSON.stringify(c.type)}, not "perspective" or "orthographic"`;
    const type = c.type;
    const p = c[type];
    const fields = c.type === 'perspective' ? 'yfov, znear and, if it has them, zfar and aspectRatio' : 'xmag, ymag, znear and zfar';
    if (!isRecord(p)) {
      const flat = ['yfov', 'xmag', 'znear', 'zfar'].filter((k) => k in c);
      return `${name} has no "${c.type}" object: ${fields} go in it, as "${c.type}": { … }${flat.length ? ` (${flat.join(', ')} ${flat.length > 1 ? 'are' : 'is'} on the camera itself)` : ''}`;
    }
    const bad = (field: string, why: string) => `${name}: ${type}.${field} is ${JSON.stringify(p[field])}: ${why}`;
    if (c.type === 'perspective') {
      if (!positive(p.yfov)) return bad('yfov', 'it must be the vertical field of view in radians, above 0');
      if (!positive(p.znear)) return bad('znear', 'it must be a distance above 0');
      if (p.zfar !== undefined && !(positive(p.zfar) && Number(p.zfar) > Number(p.znear))) return bad('zfar', 'it must be farther than znear, or left out');
      if (p.aspectRatio !== undefined && !positive(p.aspectRatio)) return bad('aspectRatio', 'it must be above 0, or left out');
    } else {
      for (const f of ['xmag', 'ymag']) if (typeof p[f] !== 'number' || p[f] === 0) return bad(f, 'it must be a number other than 0');
      if (!(typeof p.znear === 'number' && p.znear >= 0)) return bad('znear', 'it must be a distance of 0 or more');
      if (!(positive(p.zfar) && Number(p.zfar) > Number(p.znear))) return bad('zfar', 'it must be farther than znear');
    }
  }
  return undefined;
}

const listOf = (v: unknown): unknown[] => (Array.isArray(v) ? Array.from<unknown>(v) : []);

/** The relative files a .gltf names (its buffers' and images' uri), decoded */
function urisOf(json: Record<string, unknown>): string[] {
  const uris = [...listOf(json.buffers), ...listOf(json.images)].flatMap((b) => {
    const uri = isRecord(b) ? b.uri : undefined;
    return typeof uri === 'string' && !/^[a-z][\w+.-]*:/i.test(uri) ? [decodeURIComponent(uri)] : [];
  });
  return [...new Set(uris)];
}

/** The picture's size the scene keeps (the editor's render settings: its scene's extras), within the limits */
function sizeOf(json: Record<string, unknown>): [number, number] | undefined {
  const first = listOf(json.scenes)[typeof json.scene === 'number' ? json.scene : 0];
  const render = isRecord(first) && isRecord(first.extras) ? first.extras.render : undefined;
  if (!isRecord(render)) return undefined;
  const { width: w, height: h } = render;
  if (typeof w !== 'number' || typeof h !== 'number' || !(w >= 16 && h >= 16)) return undefined;
  const k = Math.min(1, MOST / Math.max(w, h));
  return [Math.round(w * k), Math.round(h * k)];
}
