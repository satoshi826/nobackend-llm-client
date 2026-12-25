// glTF-Transform's command line (Don McCurdy's, MIT), the part a model making 3D needs, on its own core and extensions
// (@gltf-transform/core, /extensions): `inspect` in the shape of the real one (its markdown tables), with the model's
// bounds in meters and warnings for the usual mistakes, and the real `center` and `copy`. The build bundles this into
// one ES module the app carries as a file of its own (vite.config.ts carriedPlugin), loaded only when a line first runs
// gltf-transform (sandbox/gltf-command.ts) or a 3D view needs its numbers (sandbox/view-3d.js): never at startup.
// Files are read and written through what it is given, by absolute path; it reaches no address. Not here: the real
// CLI's other commands, and Draco or Meshopt decoding.
import { Accessor, Document, Format, getBounds, ImageUtils, Logger, PlatformIO, Primitive, PropertyType, type Mesh, type Node } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';

export const VERSION = '4.5.1';

/** The hand-off convention a model is checked against, said where it fails */
export const CONVENTION = 'meters, +Y up, origin at the bottom centre';
/** What the warnings hold a model to */
export const BUDGET = { triangles: 100_000, bytes: 10 * 1024 * 1024, tallest: 100, shortest: 0.01 };

/** Files by absolute path: read throws when there is none; write takes a model's files together, and writes none when one is too large */
export interface ModelFiles {
  read(path: string): Promise<Uint8Array>;
  write?(files: ReadonlyMap<string, Uint8Array>): Promise<void>;
}

const dirOf = (p: string) => p.slice(0, p.lastIndexOf('/') + 1) || '/';
function joinPath(base: string, rel: string): string {
  const out: string[] = [];
  for (const part of (rel.startsWith('/') ? rel : `${base}/${rel}`).split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') out.pop();
    else out.push(part);
  }
  return `/${out.join('/')}`;
}
const decoded = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

/** A file's own resources (a .gltf's .bin and images) are read beside it; an address is refused */
class FileIO extends PlatformIO {
  private readonly files: ModelFiles;
  constructor(files: ModelFiles) {
    super();
    this.files = files;
    this.setLogger(new Logger(Logger.Verbosity.SILENT));
    this.registerExtensions(ALL_EXTENSIONS);
  }
  protected readURI(uri: string, type: 'view'): Promise<Uint8Array<ArrayBuffer>>;
  protected readURI(uri: string, type: 'text'): Promise<string>;
  protected async readURI(uri: string, type: 'view' | 'text'): Promise<Uint8Array | string> {
    if (/^[a-z][a-z\d+.-]*:/i.test(uri)) throw new ModelError(`${uri}: a resource at an address is not read; save it beside the model and name it by a relative path`);
    let bytes: Uint8Array;
    try {
      bytes = await this.files.read(uri);
    } catch {
      throw new ModelError(`${uri}: no such file (a resource the model names, read from the model's folder)`);
    }
    return type === 'text' ? new TextDecoder().decode(bytes) : new Uint8Array(bytes);
  }
  protected resolve(base: string, path: string): string {
    return joinPath(base, decoded(path));
  }
  protected dirname(uri: string): string {
    return dirOf(uri);
  }
}

/** A failure told as it is, in words a model can act on */
export class ModelError extends Error {}

/**
 * Read a model (.glb or .gltf) at an absolute path, with its resources, and what made it as the file says
 * (glTF-Transform's reader puts its own name in the document's asset)
 */
export async function readModel(path: string, files: ModelFiles): Promise<{ doc: Document; bytes: number; generator: string }> {
  const io = new FileIO(files);
  let raw: Uint8Array;
  try {
    raw = await files.read(path);
  } catch {
    throw new ModelError(`${path}: no such file`);
  }
  try {
    if (!isGlb(raw)) JSON.parse(new TextDecoder().decode(raw));
    const doc = isGlb(raw) ? await io.readBinary(raw) : await io.read(path);
    return { doc, bytes: raw.byteLength + (isGlb(raw) ? 0 : await resourceBytes(raw, path, files)), generator: generatorOf(raw) };
  } catch (e) {
    if (e instanceof ModelError) throw e;
    const m = e instanceof Error ? e.message : String(e);
    if (/draco|meshopt/i.test(m)) throw new ModelError(`${path} is compressed (Draco or Meshopt), which is not decoded here: export it without compression`);
    if (e instanceof SyntaxError) throw new ModelError(`${path} is not a glTF model: it is neither a .glb nor glTF JSON (${m})`);
    throw new ModelError(`${path} could not be read as glTF: ${m}`);
  }
}

/** The generator a model's JSON names ('' when none) */
function generatorOf(raw: Uint8Array): string {
  try {
    const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    const text = new TextDecoder().decode(isGlb(raw) ? raw.subarray(20, 20 + view.getUint32(12, true)) : raw);
    const json: unknown = JSON.parse(text);
    const asset: unknown = typeof json === 'object' && json !== null && 'asset' in json ? json.asset : undefined;
    const generator: unknown = typeof asset === 'object' && asset !== null && 'generator' in asset ? asset.generator : undefined;
    return typeof generator === 'string' ? generator : '';
  } catch {
    return '';
  }
}

const isGlb = (b: Uint8Array) => b.byteLength >= 12 && b[0] === 0x67 && b[1] === 0x6c && b[2] === 0x54 && b[3] === 0x46;

/** The sizes of a .gltf's external resources (none for those embedded as data: URIs) */
async function resourceBytes(raw: Uint8Array, path: string, files: ModelFiles): Promise<number> {
  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder().decode(raw));
  } catch {
    return 0;
  }
  const uris = new Set<string>();
  const listed = (key: string): unknown[] => {
    const v: unknown = json && typeof json === 'object' ? Reflect.get(json, key) : undefined;
    return Array.isArray(v) ? v : [];
  };
  for (const item of [...listed('buffers'), ...listed('images')]) {
    const uri: unknown = item && typeof item === 'object' ? Reflect.get(item, 'uri') : undefined;
    if (typeof uri === 'string' && !/^data:/i.test(uri)) uris.add(joinPath(dirOf(path), decoded(uri)));
  }
  let n = 0;
  for (const u of uris) n += await files.read(u).then((b) => b.byteLength, () => 0);
  return n;
}

type Vec3 = [number, number, number];
export interface Report {
  path: string;
  bytes: number;
  version: string;
  generator: string;
  extensionsUsed: string[];
  extensionsRequired: string[];
  scenes: { name: string; nodes: number; min: Vec3 | null; max: Vec3 | null }[];
  /** nodes: the names of the nodes that draw it */
  meshes: { name: string; nodes: string[]; modes: string[]; primitives: number; glPrimitives: number; vertices: number; indices: string; attributes: string[]; instances: number; bytes: number }[];
  materials: { name: string; instances: number; textures: string[]; alphaMode: string; doubleSided: boolean }[];
  textures: { name: string; uri: string; slots: string[]; instances: number; mimeType: string; resolution: string; bytes: number; gpuBytes: number | null }[];
  animations: { name: string; channels: number; samplers: number; duration: number; keyframes: number }[];
  /** Triangles drawn: each mesh's, as many times as nodes draw it */
  triangles: number;
  /** The default scene's bounds, or null with nothing drawn */
  bounds: { min: Vec3; max: Vec3 } | null;
  /** The nodes that likely lost their mesh when the file was written (lostMeshes) */
  lost: string[];
  warnings: string[];
}

const MODES: Record<number, string> = { 0: 'POINTS', 1: 'LINES', 2: 'LINE_LOOP', 3: 'LINE_STRIP', 4: 'TRIANGLES', 5: 'TRIANGLE_STRIP', 6: 'TRIANGLE_FAN' };

/** What one primitive draws: triangles of a triangle mode, else its points or lines */
function glPrimitives(p: Primitive): number {
  const n = (p.getIndices() ?? p.getAttribute('POSITION'))?.getCount() ?? 0;
  const mode = p.getMode();
  if (mode === Primitive.Mode.POINTS || mode === Primitive.Mode.LINE_LOOP) return n;
  if (mode === Primitive.Mode.LINES) return Math.floor(n / 2);
  if (mode === Primitive.Mode.LINE_STRIP) return Math.max(0, n - 1);
  if (mode === Primitive.Mode.TRIANGLE_STRIP || mode === Primitive.Mode.TRIANGLE_FAN) return Math.max(0, n - 2);
  return Math.floor(n / 3);
}
const isTriangles = (p: Primitive) => p.getMode() === Primitive.Mode.TRIANGLES || p.getMode() === Primitive.Mode.TRIANGLE_STRIP || p.getMode() === Primitive.Mode.TRIANGLE_FAN;

const accessorBytes = (a: Accessor) => a.getCount() * a.getElementSize() * a.getComponentSize();
/** The nodes that draw a mesh */
const nodesOf = (m: Mesh, nodes: Node[]) => nodes.filter((n) => n.getMesh() === m);

/**
 * The nodes that likely lost their mesh when the file was written. three.js's GLTFExporter writes a mesh with a list of
 * materials and no geometry groups as a node with no mesh, and says nothing; but it has written the geometry by then,
 * which nothing in the file uses. So a node with nothing on it or under it is named only where the file holds vertices
 * that nothing uses: an empty made on purpose (a socket, a target, a group) leaves none, nor does a joint, a camera or
 * a light count as empty
 */
function lostMeshes(doc: Document): string[] {
  const root = doc.getRoot();
  const unused = root.listAccessors().some((a) => a.getType() === Accessor.Type.VEC3 && a.listParents().every((p) => p.propertyType === PropertyType.ROOT));
  if (!unused) return [];
  const joints = new Set(root.listSkins().flatMap((s) => s.listJoints()));
  return root.listNodes().flatMap((n, i) => {
    const empty = !n.getMesh() && !n.getCamera() && !n.listChildren().length && !n.listExtensions().length && !joints.has(n);
    // What a light shines at, which the exporter writes under it
    const target = !n.getName() && !!n.getParentNode()?.listExtensions().length;
    return empty && !target ? [n.getName() ? JSON.stringify(n.getName()) : `nodes[${i}]`] : [];
  });
}
/** To a hundredth of a millimetre: what a model of any size shows, without float noise */
const round = (v: number) => Math.round(v * 1e5) / 1e5 + 0;
const vec = (v: ArrayLike<number>): Vec3 => [round(v[0] ?? 0), round(v[1] ?? 0), round(v[2] ?? 0)];

/** generator: what made the file, as it says */
export function inspectDoc(doc: Document, path: string, bytes: number, generator: string): Report {
  const root = doc.getRoot();
  const graph = doc.getGraph();
  const asset = root.getAsset();
  const scenes = root.listScenes().map((s) => {
    const drawn = s.listChildren().length > 0 && root.listMeshes().length > 0;
    const b = drawn ? getBounds(s) : null;
    const ok = b && b.min.every(Number.isFinite) && b.max.every(Number.isFinite);
    return { name: s.getName(), nodes: s.listChildren().length, min: ok ? vec(b.min) : null, max: ok ? vec(b.max) : null };
  });
  let triangles = 0;
  const meshes = root.listMeshes().map((m) => {
    const prims = m.listPrimitives();
    const nodes = nodesOf(m, root.listNodes());
    const instances = nodes.length;
    const accessors = new Set<Accessor>();
    for (const p of prims) {
      for (const a of p.listAttributes()) accessors.add(a);
      const i = p.getIndices();
      if (i) accessors.add(i);
      for (const t of p.listTargets()) for (const a of t.listAttributes()) accessors.add(a);
    }
    const gl = prims.reduce((n, p) => n + glPrimitives(p), 0);
    triangles += prims.filter(isTriangles).reduce((n, p) => n + glPrimitives(p), 0) * Math.max(1, instances);
    const indexTypes = [...new Set(prims.map((p) => p.getIndices()?.getComponentType()).map((c) => (c === undefined ? 'none' : c === 5125 ? 'u32' : c === 5123 ? 'u16' : 'u8')))];
    return {
      name: m.getName(),
      nodes: nodes.flatMap((n) => n.getName() || []),
      modes: [...new Set(prims.map((p) => MODES[p.getMode()] ?? String(p.getMode())))],
      primitives: prims.length,
      glPrimitives: gl,
      vertices: prims.reduce((n, p) => n + (p.getAttribute('POSITION')?.getCount() ?? 0), 0),
      indices: indexTypes.join(', '),
      attributes: [...new Set(prims.flatMap((p) => p.listSemantics()))].sort(),
      instances,
      bytes: [...accessors].reduce((n, a) => n + accessorBytes(a), 0)
    };
  });
  const materials = root.listMaterials().map((m) => ({
    name: m.getName(),
    instances: m.listParents().filter((p) => p.propertyType === PropertyType.PRIMITIVE).length,
    textures: graph
      .listChildEdges(m)
      .filter((e) => e.getChild().propertyType === PropertyType.TEXTURE)
      .map((e) => e.getName()),
    alphaMode: m.getAlphaMode(),
    doubleSided: m.getDoubleSided()
  }));
  const textures = root.listTextures().map((t) => {
    const image = t.getImage();
    const mime = t.getMimeType() || (image ? (ImageUtils.getMimeType(image) ?? '') : '');
    const size = image && mime ? ImageUtils.getSize(image, mime) : null;
    const slots = [
      ...new Set(
        graph
          .listParentEdges(t)
          .filter((e) => e.getParent().propertyType !== PropertyType.ROOT)
          .map((e) => e.getName())
      )
    ];
    return {
      name: t.getName(),
      uri: t.getURI(),
      slots,
      instances: t.listParents().filter((p) => p.propertyType === PropertyType.MATERIAL).length,
      mimeType: mime,
      resolution: size ? `${size[0]}x${size[1]}` : '',
      bytes: image?.byteLength ?? 0,
      gpuBytes: image && mime ? ImageUtils.getVRAMByteLength(image, mime) : null
    };
  });
  const animations = root.listAnimations().map((a) => {
    const inputs = new Set(a.listSamplers().map((s) => s.getInput()).filter((x): x is Accessor => x !== null));
    return {
      name: a.getName(),
      channels: a.listChannels().length,
      samplers: a.listSamplers().length,
      duration: round(Math.max(0, ...[...inputs].map((i) => i.getMax([0])[0] ?? 0))),
      keyframes: [...inputs].reduce((n, i) => n + i.getCount(), 0)
    };
  });
  const main = root.getDefaultScene() ?? root.listScenes()[0];
  const mainAt = main ? root.listScenes().indexOf(main) : -1;
  const b = mainAt >= 0 ? scenes[mainAt] : undefined;
  const bounds = b?.min && b.max ? { min: b.min, max: b.max } : null;
  const report: Report = {
    path,
    bytes,
    version: asset.version,
    generator,
    extensionsUsed: root.listExtensionsUsed().map((e) => e.extensionName),
    extensionsRequired: root.listExtensionsRequired().map((e) => e.extensionName),
    scenes,
    meshes,
    materials,
    textures,
    animations,
    triangles,
    bounds,
    lost: lostMeshes(doc),
    warnings: []
  };
  report.warnings = warningsOf(report);
  return report;
}

const fmt = (n: number) => n.toLocaleString('en-US');
const mb = (n: number) => `${(n / 1024 / 1024).toFixed(1)} MB`;
/** Nodes a warning names at most, and the table of meshes beside one mesh */
const NAMED = 10;
const NAMED_BY_MESH = 3;
const some = (names: string[], most: number) => `${names.slice(0, most).join(', ')}${names.length > most ? ` and ${names.length - most} more` : ''}`;
const m3 = (v: Vec3) => `(${v.map((x) => round(x)).join(', ')})`;

/** The usual mistakes of a model made for hand-off (CONVENTION, BUDGET), each with what to do */
export function warningsOf(r: Report): string[] {
  const out: string[] = [];
  if (r.lost.length)
    out.push(
      `${r.lost.length === 1 ? 'A node has' : 'Nodes have'} no mesh, and the file holds geometry that nothing uses, so a mesh was likely lost when it was written: ${some(r.lost, NAMED)}. three.js's GLTFExporter does this, without an error, to a mesh with an array of materials whose geometry has no groups: give the mesh one material, or call geometry.addGroup(start, count, materialIndex) for each.`
    );
  if (!r.meshes.length || !r.bounds) {
    out.push('The scene draws nothing: no mesh is placed in it (a mesh must be on a node of the scene).');
    return out;
  }
  if (r.triangles > BUDGET.triangles) out.push(`${fmt(r.triangles)} triangles: over the budget of ${fmt(BUDGET.triangles)} for a model shown in real time. Use fewer segments on curved shapes, or merge what repeats.`);
  if (r.bytes > BUDGET.bytes) out.push(`${mb(r.bytes)}: over the size limit of ${mb(BUDGET.bytes)}. Textures are usually the cause: smaller ones, or JPEG/WebP in place of PNG.`);
  const { min, max } = r.bounds;
  const size = max.map((v, i) => v - (min[i] ?? 0));
  const largest = Math.max(...size);
  const height = size[1] ?? 0;
  const foot = (largest || 1) * 0.01;
  if (largest > BUDGET.tallest) out.push(`It is ${round(largest)} m across. A place or a large structure can be; if the real thing is smaller, its units are likely not meters (centimeters or millimeters?): scale it to meters (${CONVENTION}).`);
  else if (largest < BUDGET.shortest) out.push(`It is ${round(largest * 100)} cm across. If the real thing is larger, its units are likely not meters: scale it to meters (${CONVENTION}).`);
  const bottom: Vec3 = [((min[0] ?? 0) + (max[0] ?? 0)) / 2, min[1] ?? 0, ((min[2] ?? 0) + (max[2] ?? 0)) / 2];
  const off = Math.hypot(bottom[0], bottom[2]);
  if ((min[1] ?? 0) < -Math.max(foot, 0.001)) out.push(`It goes ${round(-(min[1] ?? 0))} m below the ground (y = 0). If it is lying on its side, turn it upright where it was made (glTF is +Y up, bpy +Z up). If it stands upright, its origin should be at its bottom centre (${CONVENTION}): gltf-transform center <in> <out> --pivot below puts it there.`);
  else if ((min[1] ?? 0) > Math.max(foot, 0.001)) out.push(`It floats ${round(min[1] ?? 0)} m above the ground (y = 0): the origin should be at its bottom centre (${CONVENTION}); gltf-transform center <in> <out> --pivot below puts it there.`);
  if (off > Math.max(foot * 10, 0.01)) out.push(`Its bottom centre is at ${m3(bottom)}, ${round(off)} m from the origin: the origin should be at its bottom centre (${CONVENTION}); gltf-transform center <in> <out> --pivot below puts it there.`);
  if (height > 0 && (size[2] ?? 0) > 0 && (size[1] ?? 0) < largest / 20 && largest === (size[2] ?? 0) && largest > 0.05)
    out.push(`It is ${round(height)} m tall and ${round(largest)} m deep. A flat thing can be; if it should stand up, it is lying on its back (Z up): glTF is +Y up.`);
  const missing = r.textures.filter((t) => !t.bytes).map((t) => t.uri || t.name || 'a texture');
  if (missing.length) out.push(`Textures with no image: ${missing.join(', ')}.`);
  return out;
}

/** A markdown table, as the real CLI's --format md prints one */
function table(head: string[], rows: (string | number)[][]): string {
  const line = (cells: (string | number)[]) => `| ${cells.map((c) => String(c).replace(/\|/g, '\\|')).join(' | ')} |`;
  return [line(head), line(head.map(() => '---')), ...rows.map(line)].join('\n');
}

/** The report as inspect prints it */
export function reportText(r: Report): string {
  const out: string[] = [];
  const kb = (n: number) => (n >= 1024 * 1024 ? mb(n) : `${(n / 1024).toFixed(1)} KB`);
  out.push(
    'OVERVIEW',
    table(['key', 'value'], [
      ['version', r.version],
      ['generator', r.generator || '(none)'],
      ['extensionsUsed', r.extensionsUsed.join(', ') || 'none'],
      ['extensionsRequired', r.extensionsRequired.join(', ') || 'none'],
      ['size', kb(r.bytes)],
      ['triangles', fmt(r.triangles)]
    ])
  );
  out.push('', 'SCENES', r.scenes.length ? table(['#', 'name', 'rootNodes', 'bboxMin', 'bboxMax'], r.scenes.map((s, i) => [i, s.name, s.nodes, s.min ? m3(s.min) : '', s.max ? m3(s.max) : ''])) : 'No scenes found.');
  out.push(
    '',
    'MESHES',
    r.meshes.length
      ? table(
          ['#', 'name', 'mode', 'meshPrimitives', 'glPrimitives', 'vertices', 'indices', 'attributes', 'instances', 'size'],
          r.meshes.map((m, i) => [i, m.name || (m.nodes.length ? `(node) ${some(m.nodes, NAMED_BY_MESH)}` : ''), m.modes.join(', '), m.primitives, fmt(m.glPrimitives), fmt(m.vertices), m.indices, m.attributes.join(', '), m.instances, kb(m.bytes)])
        )
      : 'No meshes found.'
  );
  out.push('', 'MATERIALS', r.materials.length ? table(['#', 'name', 'instances', 'textures', 'alphaMode', 'doubleSided'], r.materials.map((m, i) => [i, m.name, m.instances, m.textures.join(', '), m.alphaMode, m.doubleSided ? '✓' : ''])) : 'No materials found.');
  out.push(
    '',
    'TEXTURES',
    r.textures.length
      ? table(['#', 'name', 'uri', 'slots', 'instances', 'mimeType', 'resolution', 'size', 'gpuSize'], r.textures.map((t, i) => [i, t.name, t.uri, t.slots.join(', '), t.instances, t.mimeType, t.resolution, kb(t.bytes), t.gpuBytes === null ? '' : kb(t.gpuBytes)]))
      : 'No textures found.'
  );
  out.push('', 'ANIMATIONS', r.animations.length ? table(['#', 'name', 'channels', 'samplers', 'duration', 'keyframes'], r.animations.map((a, i) => [i, a.name, a.channels, a.samplers, `${a.duration} s`, a.keyframes])) : 'No animations found.');
  if (r.bounds) {
    const size = r.bounds.max.map((v, i) => round(v - (r.bounds?.min[i] ?? 0)));
    out.push('', 'BOUNDS (meters, +Y up)', table(['min', 'max', 'width (x)', 'height (y)', 'depth (z)'], [[m3(r.bounds.min), m3(r.bounds.max), `${size[0]} m`, `${size[1]} m`, `${size[2]} m`]]));
  }
  out.push('', 'WARNINGS', r.warnings.length ? r.warnings.map((w) => `- ${w}`).join('\n') : `None (checked: triangles within ${fmt(BUDGET.triangles)}, size within ${mb(BUDGET.bytes)}, ${CONVENTION}).`);
  return out.join('\n');
}

/** Read and inspect a model */
export async function inspectModel(path: string, files: ModelFiles): Promise<Report> {
  const { doc, bytes, generator } = await readModel(path, files);
  return inspectDoc(doc, path, bytes, generator);
}

/** Write a document as a .glb, or as a .gltf with its resources beside it */
async function writeModel(doc: Document, path: string, files: ModelFiles): Promise<void> {
  if (!files.write) throw new ModelError('files cannot be written here');
  const io = new FileIO(files);
  if (/\.glb$/i.test(path)) return files.write(new Map([[path, await io.writeBinary(doc)]]));
  const base = path.slice(path.lastIndexOf('/') + 1).replace(/\.gltf$/i, '');
  // The buffers named after the file, so its .bin is found beside it
  for (const b of doc.getRoot().listBuffers()) if (!b.getURI()) b.setURI(`${base}.bin`);
  const { json, resources } = await io.writeJSON(doc, { format: Format.GLTF });
  await files.write(new Map([[path, new TextEncoder().encode(JSON.stringify(json, null, 2))], ...Object.entries(resources).map(([uri, data]) => [joinPath(dirOf(path), decoded(uri)), data] as const)]));
}

/** Move the scene so its bounds' centre (or their bottom or top centre) is at the origin, as the real center does */
export function centerDoc(doc: Document, pivot: 'center' | 'above' | 'below'): Vec3 {
  const root = doc.getRoot();
  const scene = root.getDefaultScene() ?? root.listScenes()[0];
  if (!scene) throw new ModelError('the model has no scene');
  const { min, max } = getBounds(scene);
  const c: Vec3 = [(min[0] + max[0]) / 2, pivot === 'below' ? min[1] : pivot === 'above' ? max[1] : (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
  if (!c.every(Number.isFinite)) throw new ModelError('the scene draws nothing, so it has no centre');
  const offset = doc.createNode('').setTranslation([-c[0], -c[1], -c[2]]);
  for (const child of scene.listChildren()) {
    scene.removeChild(child);
    offset.addChild(child);
  }
  scene.addChild(offset);
  return vec(c);
}

const USAGE = `Usage: gltf-transform <command> [options]

Commands:
  inspect <input>                 Inspect the contents of the model: scenes, meshes (vertices, triangles),
                                  materials, textures, animations, its bounds in meters, and warnings
                                  (triangles over ${fmt(BUDGET.triangles)}, a file over ${mb(BUDGET.bytes)}, a scale that is not meters,
                                  an origin not at the bottom centre; glTF is ${CONVENTION})
  center <input> <output>         Center the model at the origin
      --pivot <pivot>             center | above | below (default center); below puts the origin at
                                  its bottom centre
  copy <input> <output>           Copy the model, .glb or .gltf as the output's name says

Options:
  -h, --help                      Show this help
  -v, --version                   Show the version

The other commands of glTF-Transform (optimize, draco, simplify, ...) are not here.
`;

/** Runs a command line of gltf-transform: its exit status. Paths are absolute already, or resolved by `at` */
export async function gltfTransform(args: string[], files: ModelFiles, at: (path: string) => string, out: (s: string) => Promise<void>, err: (s: string) => Promise<void>): Promise<number> {
  const [cmd, ...rest] = args;
  const fail = async (text: string) => (await err(`error: ${text}\n`), 1);
  if (!cmd || cmd === '-h' || cmd === '--help' || cmd === 'help') return (await out(USAGE), cmd ? 0 : 1);
  if (cmd === '-v' || cmd === '--version') return (await out(`${VERSION}\n`), 0);
  const known = ['inspect', 'center', 'copy'];
  if (!known.includes(cmd)) return fail(`unknown command '${cmd}': here gltf-transform has ${known.join(', ')}\n\n${USAGE}`);
  if (rest.includes('-h') || rest.includes('--help')) return (await out(USAGE), 0);
  const pos: string[] = [];
  let pivot: 'center' | 'above' | 'below' = 'center';
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i] ?? '';
    if (a === '--pivot') {
      const v = rest[++i];
      if (v !== 'center' && v !== 'above' && v !== 'below') return fail('--pivot takes center, above or below');
      pivot = v;
    } else if (a === '--format') i++;
    else if (a.startsWith('-')) return fail(`unknown option '${a}'\n\n${USAGE}`);
    else pos.push(a);
  }
  const want = cmd === 'inspect' ? 1 : 2;
  if (pos.length !== want) return fail(`${cmd} takes ${want === 1 ? '<input>' : '<input> <output>'}\n\n${USAGE}`);
  try {
    const input = at(pos[0] ?? '');
    if (cmd === 'inspect') {
      await out(`${reportText(await inspectModel(input, files))}\n`);
      return 0;
    }
    const { doc } = await readModel(input, files);
    const output = at(pos[1] ?? '');
    if (!/\.(glb|gltf)$/i.test(output)) return fail('the output must be a .glb or a .gltf');
    if (cmd === 'center') {
      const c = centerDoc(doc, pivot);
      await writeModel(doc, output, files);
      await out(`center: moved by ${m3([-c[0], -c[1], -c[2]])} (pivot ${pivot})\n`);
    } else await writeModel(doc, output, files);
    return 0;
  } catch (e) {
    return fail(e instanceof Error ? e.message : String(e));
  }
}
