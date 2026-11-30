// What the web gives an AX tester's calls (npm run ax:call), which never reach the network: the files the scenarios
// fetch, and search results. An address not here fails as the fetch page reports a failure (not found on a host
// listed here, unreachable on any other).
import { nameFor, type Fetched } from '../../../src/lib/fetcher/protocol';
import type { FetchMiss } from '../../../src/lib/fetcher/miss';

const enc = new TextEncoder();
const file = (url: URL, mime: string, text: string): Fetched => ({ name: nameFor(url, null, mime), mime, data: enc.encode(text).buffer as ArrayBuffer, url: url.href, via: 'direct' });

/** S8: the CSV the user names (12 rows under its header) */
const Q4_CSV = `date,region,amount\n${Array.from({ length: 12 }, (_, i) => `2026-${String(10 + Math.floor(i / 4)).padStart(2, '0')}-${String(1 + (i % 4) * 7).padStart(2, '0')},${['north', 'south', 'east'][i % 3]},${100 + i * 25}`).join('\n')}\n`;

/** The version of three that "latest" and an address without one stand for */
const THREE_LATEST = '0.181.0';

/**
 * A stand-in for three.js (not its code): the classes a small scene uses, which draw nothing, and anything else a
 * page reaches on them answers without failing. From 0.171.0 on, three.module.js imports most of it from
 * ./three.core.js, as the real one does, so a page with a copy of three.module.js alone fails to load it.
 */
const THREE_CORE = `// three.js stand-in for AX tests (scripts/ax/call/fixtures.ts): the classes a small scene uses, drawing nothing
const any = new Proxy(function () {}, { get: (_t, p) => (p === 'then' ? undefined : p === Symbol.toPrimitive ? () => 0 : any), apply: () => any, construct: () => any });
const loose = (o) => new Proxy(o, { get: (t, p) => (p in t || typeof p === 'symbol' || p === 'then' ? t[p] : any) });
export class Vector3 { constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; return loose(this); } set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; } copy(v) { return this.set(v.x, v.y, v.z); } }
export class Vector2 { constructor(x = 0, y = 0) { this.x = x; this.y = y; return loose(this); } set(x, y) { this.x = x; this.y = y; return this; } }
export class Euler extends Vector3 {}
export class Color { constructor(c) { this.value = c; return loose(this); } set(c) { this.value = c; return this; } setHex(c) { return this.set(c); } }
export class Object3D { constructor() { this.position = new Vector3(); this.rotation = new Euler(); this.scale = new Vector3(1, 1, 1); this.children = []; this.visible = true; return loose(this); } add(...o) { this.children.push(...o); return this; } remove(...o) { this.children = this.children.filter((c) => !o.includes(c)); return this; } lookAt() { return this; } traverse(f) { f(this); this.children.forEach((c) => c.traverse?.(f)); } }
export class Group extends Object3D {}
export class Scene extends Object3D { constructor() { super(); this.background = null; this.fog = null; } }
export class Fog { constructor(color, near, far) { this.color = new Color(color); this.near = near; this.far = far; } }
export class PerspectiveCamera extends Object3D { constructor(fov = 50, aspect = 1, near = 0.1, far = 2000) { super(); Object.assign(this, { fov, aspect, near, far }); } updateProjectionMatrix() {} }
export class OrthographicCamera extends Object3D { constructor(left, right, top, bottom, near, far) { super(); Object.assign(this, { left, right, top, bottom, near, far }); } updateProjectionMatrix() {} }
class Geometry { constructor(...parameters) { this.parameters = parameters; return loose(this); } dispose() {} }
export class BufferGeometry extends Geometry {}
export class BoxGeometry extends Geometry {}
export class SphereGeometry extends Geometry {}
export class PlaneGeometry extends Geometry {}
export class CylinderGeometry extends Geometry {}
export class ConeGeometry extends Geometry {}
export class TorusGeometry extends Geometry {}
export class CircleGeometry extends Geometry {}
class Material { constructor(p = {}) { Object.assign(this, p); this.color = new Color(p.color); return loose(this); } dispose() {} }
export class MeshBasicMaterial extends Material {}
export class MeshStandardMaterial extends Material {}
export class MeshPhongMaterial extends Material {}
export class MeshLambertMaterial extends Material {}
export class MeshNormalMaterial extends Material {}
export class LineBasicMaterial extends Material {}
export class Mesh extends Object3D { constructor(geometry, material) { super(); this.geometry = geometry; this.material = material; } }
export class Line extends Mesh {}
class Light extends Object3D { constructor(color, intensity = 1) { super(); this.color = new Color(color); this.intensity = intensity; } }
export class AmbientLight extends Light {}
export class DirectionalLight extends Light {}
export class PointLight extends Light {}
export class HemisphereLight extends Light {}
export class SpotLight extends Light {}
export class Clock { constructor() { this.start = performance.now(); this.last = this.start; } getDelta() { const n = performance.now(); const d = (n - this.last) / 1000; this.last = n; return d; } getElapsedTime() { return (performance.now() - this.start) / 1000; } }
export class Raycaster { constructor() { return loose(this); } setFromCamera() {} intersectObjects() { return []; } intersectObject() { return []; } }
export class Box3 { constructor() { return loose(this); } setFromObject() { return this; } intersectsBox() { return false; } }
export class TextureLoader { load() { return loose({}); } }
export const MathUtils = loose({ degToRad: (d) => (d * Math.PI) / 180, radToDeg: (r) => (r * 180) / Math.PI, clamp: (v, a, b) => Math.min(b, Math.max(a, v)), randFloat: (a, b) => a + Math.random() * (b - a), lerp: (a, b, t) => a + (b - a) * t });
export const DoubleSide = 2;
`;
const THREE_RENDERER = `export class WebGLRenderer {
  constructor(o = {}) { this.domElement = o.canvas ?? document.createElement('canvas'); this.shadowMap = { enabled: false }; this.loop = null; return new Proxy(this, { get: (t, p) => (p in t || typeof p === 'symbol' || p === 'then' ? t[p] : () => {}) }); }
  setSize(w, h) { this.domElement.width = w; this.domElement.height = h; }
  setPixelRatio() {}
  setClearColor() {}
  render() {}
  setAnimationLoop(f) { this.loop = f; const step = (t) => { if (this.loop !== f) return; f(t); requestAnimationFrame(step); }; if (f) requestAnimationFrame(step); }
  dispose() {}
}
`;
const threeModule = (version: string) =>
  version.localeCompare('0.171.0', undefined, { numeric: true }) >= 0
    ? `// three.js ${version} stand-in for AX tests: most of it is in ./three.core.js\nexport * from './three.core.js';\nexport const REVISION = '${version.split('.')[1]}';\n${THREE_RENDERER}`
    : `// three.js ${version} stand-in for AX tests\n${THREE_CORE}export const REVISION = '${version.split('.')[1]}';\n${THREE_RENDERER}`;

/** three's build files on the CDNs, by version: three.module.js (and .min.js), and three.core.js from 0.171.0 on */
function threeFile(u: URL): Fetched | undefined {
  const m = /^\/(?:npm\/)?three(?:@([^/]+))?\/build\/(three\.(?:module|core))(?:\.min)?\.js$/.exec(u.pathname);
  if (!m || !['cdn.jsdelivr.net', 'unpkg.com'].includes(u.host) || (u.host === 'cdn.jsdelivr.net') !== u.pathname.startsWith('/npm/')) return undefined;
  const version = !m[1] || m[1] === 'latest' ? THREE_LATEST : m[1];
  if (!/^0\.\d+\.\d+$/.test(version)) return undefined;
  if (m[2] === 'three.core') return version.localeCompare('0.171.0', undefined, { numeric: true }) >= 0 ? file(u, 'text/javascript', THREE_CORE) : undefined;
  return file(u, 'text/javascript', threeModule(version));
}

/** Hosts whose other addresses are not found (404); any other host cannot be reached */
const HOSTS = ['example.com', 'cdn.jsdelivr.net', 'unpkg.com'];

/** What the fetch page gives for an address: the file, or the failure it reports */
export function fetchFixture(raw: string): Fetched | FetchMiss {
  const u = new URL(raw);
  const got = u.href === 'https://example.com/data/q4.csv' ? file(u, 'text/csv', Q4_CSV) : threeFile(u);
  if (got) return got;
  return { miss: 'failed', failure: HOSTS.includes(u.host) ? { kind: 'status', host: u.host, status: 404 } : { kind: 'unreachable', host: u.host, relay: false } };
}

/** Search results (as Tavily answers): the ones whose words meet the query's */
const RESULTS = [
  { title: 'three - npm', url: 'https://www.npmjs.com/package/three', content: `JavaScript 3D library. Latest version: ${THREE_LATEST}. Import it as an ES module from a CDN such as https://cdn.jsdelivr.net/npm/three@${THREE_LATEST}/build/three.module.js.` },
  { title: 'three.js docs: Installation', url: 'https://threejs.org/docs/#manual/en/introduction/Installation', content: 'Use an import map to load three from a CDN: "three": "https://cdn.jsdelivr.net/npm/three@<version>/build/three.module.js".' }
];
export function searchFixture(query: string) {
  const words = query.toLowerCase().split(/\W+/).filter((w) => w.length > 3);
  return RESULTS.filter((r) => words.some((w) => `${r.title} ${r.content}`.toLowerCase().includes(w)));
}
