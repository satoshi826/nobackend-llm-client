// The 3D view: a glTF model (.glb, .gltf) shown in the sandbox with three.js, which the app carries (sandbox/
// libraries.js), framed on a neutral ground with a 1 m grid (meters, +Y up). The app serves this file as it is under lib/
// (scripts/carried.ts) and hands it to a page it makes (src/lib/sandbox/view-3d.on-use.ts) with the model and its resources as
// the page's site files; it reaches no address (a resource at one is refused) and loads nothing until a model is shown.
//   start(o): o = { model: the model's path in the site ('table.glb'), mode: 'orbit' | 'views', labels? }
//   - 'orbit' (the file preview): the model to turn by drag or touch, zoom by wheel or pinch, the keyboard (arrows turn,
//     + and - zoom, 0 resets), and buttons for the views and a reset (labels: { front, right, back, top, reset, failed,
//     view }, in the user's language).
//   - 'views' (preview_3d): the model from the sides asked (views: of 'front', 'right', 'back', 'left', 'top',
//     'bottom'; none: only its numbers), drawn in style ('shaded', 'wireframe' or 'points'), each size px square, in one image with each view
//     named, and its numbers (engine: gltf-transform's module, sandbox/gltf-engine.ts, is the site's gltf-transform.js).
//     window.view3dResult resolves to JSON: { image (a data: URL), report, missing }, or { error, report? }.
//   - 'shot' (the shell's render): the scene through each of its cameras called in shots (none: its first), each
//     width × height px, as a PNG, lit and finished as the scene editor's preview has it (look and sky: see light()),
//     drawn by the app's path tracer where it can (tracer: its module, src/lib/pathtracer, is the site's
//     pathtracer.js; samples and bounces: the scene's render settings; until: when the last shot's samples end, as
//     Date.now() tells it), else by three.js. window.view3dResult resolves to JSON: { shots: [{ image (a data: URL), past?, and samples and of
//     (those each pixel got from the path tracer, of those asked) or rasterized (why three.js drew it) }] }, or
//     { error }.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const BACKGROUND = 0xc4c7cd;
const GRID = 0x8d929b;
const AXES = 0x5f646d;

/** Where each view looks from: the camera's direction from the model, and its up */
const SIDES = {
  front: { from: [0, 0, 1], up: [0, 1, 0] },
  right: { from: [1, 0, 0], up: [0, 1, 0] },
  back: { from: [0, 0, -1], up: [0, 1, 0] },
  left: { from: [-1, 0, 0], up: [0, 1, 0] },
  top: { from: [0, 1, 0], up: [0, 0, -1] },
  bottom: { from: [0, -1, 0], up: [0, 0, 1] }
};

/**
 * A loader that reads what a model holds without fetching it, as the sandbox's CSP lets no fetch reach a data: or blob:
 * URL: a buffer given as a data: URI (base64, as glTF allows) from the URI itself, and a picture it holds (GLTFLoader
 * makes a blob: URL of one in a .glb) as an image element does, where GLTFLoader would fetch it for an ImageBitmap. A
 * picture beside it is still fetched, from the page's files, which no image element reaches
 */
export function withoutFetch(loader) {
  return loader.register((parser) => {
    const load = parser.loadBuffer.bind(parser);
    parser.loadBuffer = (i) => {
      const m = /^data:[^,]*;base64,(.*)$/s.exec(parser.json.buffers[i]?.uri ?? '');
      return m ? Promise.resolve(Uint8Array.from(atob(m[1]), (c) => c.charCodeAt(0)).buffer) : load(i);
    };
    const images = new THREE.TextureLoader(parser.options.manager);
    const loadImage = parser.loadImageSource.bind(parser);
    parser.loadImageSource = (i, loader) => loadImage(i, /^(?!data:)./i.test(parser.json.images[i]?.uri ?? '') ? loader : images);
    return { name: 'without-fetch' };
  });
}

/**
 * The model's file and its resources, from the site: an address is refused, so nothing leaves the sandbox. plugins:
 * more of the loader's plugins, for what it leaves out of a model
 */
async function loadModel(path, missing, plugins = []) {
  const manager = new THREE.LoadingManager();
  manager.setURLModifier((url) => (/^(?:https?:|\/\/)/i.test(url) ? 'data:,' : url));
  manager.onError = (url) => missing.push(url.startsWith('blob:') ? 'a texture' : decodeURIComponent(url.replace(/^.*\/sandbox\/+/, '')));
  const res = await fetch('/' + path);
  if (!res.ok) throw new Error(path + ': no such file');
  const data = await res.arrayBuffer();
  const base = '/' + path.replace(/[^/]*$/, '');
  const loader = plugins.reduce((l, plugin) => l.register(plugin), withoutFetch(new GLTFLoader(manager)));
  return new Promise((resolve, reject) => loader.parse(data, base, resolve, (e) => reject(new Error(String((e && e.message) || e)))));
}

/**
 * A renderer whose pictures are taken gives its WebGL context back at once: dispose() alone leaves it to the garbage
 * collector, and a browser lets a page and its frames hold only so many (WebKit 16, the oldest lost with a console
 * error), which the app's own views count towards
 */
function release(renderer) {
  renderer.dispose();
  renderer.forceContextLoss();
}

/** The model's box, with what to draw it on: a ground of 1 m cells around it, and the axes through the origin */
function stage(scene, model) {
  const box = new THREE.Box3().setFromObject(model);
  const size = box.isEmpty() ? new THREE.Vector3(1, 1, 1) : box.getSize(new THREE.Vector3());
  const reach = Math.max(Math.abs(box.min.x), Math.abs(box.max.x), Math.abs(box.min.z), Math.abs(box.max.z), size.x, size.z, 1);
  const cells = Math.min(200, 2 * Math.ceil(reach + 1));
  const grid = new THREE.GridHelper(cells, cells, AXES, GRID);
  grid.material.transparent = true;
  grid.material.opacity = 0.8;
  scene.add(grid);
  return { box, size };
}

/** Light from the sky and the ground, and a sun from the front right: cheap to draw, also on a software GPU */
function lit(scene) {
  scene.background = new THREE.Color(BACKGROUND);
  scene.add(new THREE.HemisphereLight(0xffffff, 0x8d929b, 2));
  const sun = new THREE.DirectionalLight(0xffffff, 1.5);
  sun.position.set(3, 6, 4);
  scene.add(sun);
}

/** The model as drawn in a style: as it is, its triangles' edges, or its vertices over a pale copy of it */
function styled(model, style) {
  if (style === 'shaded') return model;
  model.traverse((o) => {
    if (!o.isMesh) return;
    if (style === 'wireframe') o.material = new THREE.MeshBasicMaterial({ color: 0x1f2329, wireframe: true });
    else {
      o.material = new THREE.MeshBasicMaterial({ color: 0xf2f3f5, transparent: true, opacity: 0.55, depthWrite: false });
      const points = new THREE.Points(o.geometry, new THREE.PointsMaterial({ color: 0xc0262d, size: 4, sizeAttenuation: false }));
      o.add(points);
    }
  });
  return model;
}

/** An orthographic camera that frames the box from a side, with a margin */
function sideCamera(box, side) {
  const s = SIDES[side];
  const center = box.getCenter(new THREE.Vector3());
  const size = box.getSize(new THREE.Vector3());
  const from = new THREE.Vector3(...s.from);
  const up = new THREE.Vector3(...s.up);
  const right = new THREE.Vector3().crossVectors(up, from).normalize();
  const extent = (v) => Math.abs(v.x) * size.x + Math.abs(v.y) * size.y + Math.abs(v.z) * size.z;
  const half = (Math.max(extent(right), extent(up), 0.01) / 2) * 1.2;
  const cam = new THREE.OrthographicCamera(-half, half, half, -half, 0.001, 1e5);
  const dist = Math.max(size.length(), 1) * 4;
  cam.position.copy(center).addScaledVector(from, dist);
  cam.up.copy(up);
  cam.lookAt(center);
  cam.updateProjectionMatrix();
  return cam;
}

async function views(o) {
  const want = (Array.isArray(o.views) ? o.views : ['front', 'right', 'back', 'top']).filter((v) => SIDES[v]);
  const px = Math.max(128, Math.min(768, Math.round(o.size || 384)));
  const missing = [];
  const engine = o.engine ? await import('./gltf-transform.js') : null;
  const files = { read: async (p) => new Uint8Array(await (await fetchOk(p)).arrayBuffer()) };
  const numbers = engine ? engine.inspectModel('/' + o.model, files).then((r) => ({ report: engine.reportText(r) }), (e) => ({ report: 'gltf-transform inspect: ' + message(e) })) : Promise.resolve({ report: '' });
  if (!want.length) return { ...(await numbers), missing: [] };
  let gltf;
  try {
    gltf = await loadModel(o.model, missing);
  } catch (e) {
    return { error: message(e), ...(await numbers) };
  }
  const model = styled(gltf.scene, o.style || 'shaded');
  const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(1);
  renderer.setSize(px, px);
  const scene = new THREE.Scene();
  lit(scene);
  scene.add(model);
  const { box, size } = stage(scene, model);
  const cols = want.length <= 1 ? 1 : want.length <= 4 ? 2 : 3;
  const rows = Math.ceil(want.length / cols);
  const out = document.createElement('canvas');
  out.width = cols * px;
  out.height = rows * px;
  const g = out.getContext('2d');
  const scale = `1 m grid · ${round(size.x)} × ${round(size.y)} × ${round(size.z)} m (x × y × z)`;
  want.forEach((side, i) => {
    renderer.render(scene, sideCamera(box, side));
    const x = (i % cols) * px;
    const y = Math.floor(i / cols) * px;
    g.drawImage(renderer.domElement, x, y);
    g.font = '600 15px sans-serif';
    g.fillStyle = 'rgba(255,255,255,0.85)';
    g.fillRect(x + 6, y + 6, g.measureText(side).width + 12, 22);
    g.fillStyle = '#1f2329';
    g.fillText(side, x + 12, y + 22);
    g.strokeStyle = 'rgba(31,35,41,0.5)';
    g.strokeRect(x + 0.5, y + 0.5, px - 1, px - 1);
  });
  g.font = '12px sans-serif';
  g.fillStyle = 'rgba(255,255,255,0.85)';
  g.fillRect(0, out.height - 20, g.measureText(scale).width + 12, 20);
  g.fillStyle = '#1f2329';
  g.fillText(scale, 6, out.height - 6);
  release(renderer);
  const n = await numbers;
  return { image: out.toDataURL('image/webp', 0.85), views: want, size: px, ...n, missing: [...new Set(missing)] };
}

async function fetchOk(p) {
  const r = await fetch(p);
  if (!r.ok) throw new Error(p + ': no such file');
  return r;
}

const round = (v) => Math.round(v * 1000) / 1000;
const message = (e) => String((e && e.message) || e);

async function orbit(o) {
  const L = o.labels || {};
  document.documentElement.style.cssText = 'height:100%;margin:0;background:#' + BACKGROUND.toString(16);
  document.body.style.cssText = 'height:100%;margin:0;overflow:hidden;font:13px system-ui,sans-serif';
  const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(Math.min(2, devicePixelRatio || 1));
  const canvas = renderer.domElement;
  canvas.tabIndex = 0;
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', L.view || '3D');
  canvas.style.cssText = 'display:block;width:100%;height:100%;touch-action:none;outline:none';
  document.body.append(canvas);
  const scene = new THREE.Scene();
  lit(scene);
  const camera = new THREE.PerspectiveCamera(40, 1, 0.01, 1e5);
  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  let box = new THREE.Box3(new THREE.Vector3(-0.5, 0, -0.5), new THREE.Vector3(0.5, 1, 0.5));
  /** The camera looking at the model from a direction, far enough to see all of it */
  const look = (dir, up = [0, 1, 0]) => {
    const center = box.getCenter(new THREE.Vector3());
    const radius = Math.max(box.getSize(new THREE.Vector3()).length() / 2, 0.05);
    const dist = radius / Math.sin((camera.fov * Math.PI) / 360) / Math.min(1, camera.aspect) * 1.1;
    camera.up.set(...up);
    camera.position.copy(center).addScaledVector(new THREE.Vector3(...dir).normalize(), dist);
    camera.near = dist / 100;
    camera.far = dist * 100;
    camera.updateProjectionMatrix();
    controls.target.copy(center);
    controls.update();
  };
  // Framed again when the view changes size, until the user turns or zooms it
  let turned = false;
  controls.addEventListener('start', () => (turned = true));
  const home = () => {
    turned = false;
    look([1, 0.8, 1.6]);
  };
  const resize = () => {
    const w = innerWidth;
    const h = innerHeight;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    if (!turned) look([1, 0.8, 1.6]);
  };
  addEventListener('resize', resize);
  resize();
  // Buttons for the views and a reset, the keyboard's and the gesture's alternatives
  const bar = document.createElement('div');
  bar.style.cssText = 'position:fixed;left:8px;bottom:8px;display:flex;flex-wrap:wrap;gap:4px';
  const button = (label, act) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    b.style.cssText = 'min-height:32px;padding:0 12px;border:1px solid rgba(31,35,41,.25);border-radius:10px;background:rgba(255,255,255,.85);color:#1f2329;font:inherit;cursor:pointer';
    b.addEventListener('click', () => {
      turned = true;
      act();
    });
    bar.append(b);
  };
  button(L.front || 'front', () => look(SIDES.front.from));
  button(L.right || 'right', () => look(SIDES.right.from));
  button(L.back || 'back', () => look(SIDES.back.from));
  button(L.top || 'top', () => look([0, 1, 0.0001], [0, 0, -1]));
  button(L.reset || 'reset', home);
  document.body.append(bar);
  canvas.addEventListener('keydown', (e) => {
    const turn = (az, pol) => {
      const off = camera.position.clone().sub(controls.target);
      const sph = new THREE.Spherical().setFromVector3(off);
      sph.theta += az;
      sph.phi = Math.min(Math.PI - 0.01, Math.max(0.01, sph.phi + pol));
      camera.position.copy(controls.target).add(new THREE.Vector3().setFromSpherical(sph));
      controls.update();
    };
    const zoom = (k) => {
      camera.position.copy(controls.target).add(camera.position.clone().sub(controls.target).multiplyScalar(k));
      controls.update();
    };
    const keys = { ArrowLeft: () => turn(-0.26, 0), ArrowRight: () => turn(0.26, 0), ArrowUp: () => turn(0, -0.2), ArrowDown: () => turn(0, 0.2), '+': () => zoom(0.85), '=': () => zoom(0.85), '-': () => zoom(1 / 0.85), 0: home, Home: home };
    const act = keys[e.key];
    if (!act) return;
    e.preventDefault();
    turned = true;
    act();
  });
  const draw = () => {
    controls.update();
    renderer.render(scene, camera);
    requestAnimationFrame(draw);
  };
  try {
    const gltf = await loadModel(o.model, []);
    scene.add(gltf.scene);
    box = stage(scene, gltf.scene).box;
    if (box.isEmpty()) box = new THREE.Box3(new THREE.Vector3(-0.5, 0, -0.5), new THREE.Vector3(0.5, 1, 0.5));
  } catch (e) {
    console.error(message(e));
    const p = document.createElement('p');
    p.setAttribute('role', 'alert');
    p.textContent = L.failed || 'The model could not be shown.';
    p.style.cssText = 'position:fixed;inset:0;display:grid;place-items:center;margin:0;padding:16px;text-align:center;color:#1f2329';
    document.body.append(p);
  }
  home();
  draw();
}

const TONE = { neutral: THREE.NeutralToneMapping, agx: THREE.AgXToneMapping, aces: THREE.ACESFilmicToneMapping };

/**
 * The scene's light and finish as the scene editor's preview has them (o.look: src/lib/scene/preview-look.ts, made by
 * the app from the scene's settings; o.sky: the procedural environment's picture, raw 32-bit floats, in the site's
 * files). Gives the environment's texture, to dispose of
 */
async function light(renderer, scene, o) {
  const look = o.look;
  let sky = null;
  if (o.sky) {
    const res = await fetch('/' + o.sky.file);
    sky = new THREE.DataTexture(new Float32Array(await res.arrayBuffer()), o.sky.width, o.sky.height, THREE.RGBAFormat, THREE.FloatType);
    sky.mapping = THREE.EquirectangularReflectionMapping;
    sky.colorSpace = THREE.LinearSRGBColorSpace;
    sky.magFilter = sky.minFilter = THREE.LinearFilter;
    sky.needsUpdate = true;
  }
  renderer.toneMapping = TONE[look.toneMapping] ?? THREE.NeutralToneMapping;
  renderer.toneMappingExposure = look.exposure;
  scene.environment = sky;
  scene.environmentIntensity = sky ? look.environmentIntensity : 0;
  scene.environmentRotation.set(0, look.environmentRotation, 0);
  const c = look.background.color;
  if (c) scene.background = new THREE.Color().setRGB(c[0], c[1], c[2], THREE.LinearSRGBColorSpace);
  else {
    scene.background = sky ?? new THREE.Color(0);
    scene.backgroundIntensity = sky ? look.environmentIntensity : 1;
    scene.backgroundRotation.set(0, look.environmentRotation, 0);
  }
  return sky;
}

/**
 * The most triangles a scene has for the path tracer to draw it here. It makes the scene ready in one piece, in which
 * the page answers nothing, and a page silent for 5 s is closed (src/lib/sandbox/inspect.ts): on a fast laptop that
 * piece takes about 4 μs a triangle, and as much again for a triangle of a mirror or of clear glass
 */
const TRACED_TRIANGLES = 300_000;

/** The triangles of the meshes under an object, each copy of an instanced one counted */
function triangles(root) {
  let count = 0;
  root.traverse((o) => {
    const position = o.isMesh && o.visible && o.geometry.attributes.position;
    if (position) count += ((o.geometry.index ?? position).count / 3) * (o.isInstancedMesh ? o.count : 1);
  });
  return Math.round(count);
}

/**
 * What the path tracer (its module) draws a scene's shots with: its renderer on a device of its own, and the scene as
 * it takes it; or { why } it draws none
 */
async function tracerOf(tracer, scene) {
  const count = triangles(scene);
  if (count > TRACED_TRIANGLES) return { why: `the scene has ${count} triangles, and the path tracer draws up to ${TRACED_TRIANGLES} here` };
  let renderer;
  try {
    renderer = await tracer.Renderer.create();
    // A device that is lost answers nothing more: what waits on it ends then (also once it is destroyed here, when nothing waits)
    const lost = renderer.device.lost.then((info) => Promise.reject(new Error('the GPU was lost' + (info.message ? ': ' + info.message : ''))));
    lost.catch(() => {});
    return { renderer, lost, scene: tracer.extractScene(scene, [0, 0, 0]), cameraOf: tracer.extractCamera };
  } catch (e) {
    renderer?.destroy();
    return { why: message(e) };
  }
}

/**
 * The scene through a camera by the path tracer (t: tracerOf's), width × height px, with o.samples samples for each
 * pixel at most and o.bounces bounces: { pixels (linear light, r, g, b, 1, rows from the top), samples, of }, or
 * { why } it drew nothing. Its samples end when its share of the time is over: of what is left until `until`
 * (Date.now()) once its first sample is there (the first shot's makes the scene ready and builds the shaders), one
 * part in `shots`, the shots still to draw. Without a first sample by `until`, nothing: the tracer draws no more
 */
async function trace(t, camera, o, width, height, until, shots) {
  if (t.why) return t;
  if (!camera.isPerspectiveCamera) return { why: 'the path tracer has no orthographic camera' };
  const late = new Promise((_, reject) => setTimeout(() => reject(new Error("the line's timeout allowed the path tracer no sample")), Math.max(0, until - Date.now())));
  late.catch(() => {});
  try {
    const of = Math.max(1, Math.round(o.samples || 256));
    const options = { width, height, maxBounces: Math.max(1, Math.round(o.bounces || 12)), rrStart: 3, seed: 1, frame: 0 };
    const view = t.cameraOf(camera);
    let samples = 0;
    let end = until;
    // Step by step, each as many samples as the last step's pace says the time left holds, at most as many again
    // (the first step's time is not a pace: one more sample follows it)
    for (let next = 1; next > samples; ) {
      const from = Date.now();
      const step = t.renderer.render(t.scene, view, { ...options, samples: next });
      // One given up on ends on its own, when the device goes
      step.catch(() => {});
      await Promise.race([step, t.lost, ...(samples ? [] : [late])]);
      const now = Date.now();
      if (!samples) end = now + (until - now) / shots;
      const fit = end <= now ? 0 : samples ? Math.floor(((end - now) * (next - samples)) / Math.max(now - from, 1)) : 1;
      samples = next;
      next = Math.min(of, samples + Math.min(fit, samples));
    }
    return { pixels: await Promise.race([t.renderer.read(), t.lost]), samples, of };
  } catch (e) {
    t.renderer.destroy();
    t.why = message(e);
    return t;
  }
}

/** The path tracer's picture through three.js's tone mapping and sRGB, as a picture three.js draws is finished */
function show(renderer, pixels, width, height) {
  const picture = new THREE.DataTexture(pixels, width, height, THREE.RGBAFormat, THREE.FloatType);
  picture.colorSpace = THREE.LinearSRGBColorSpace;
  picture.needsUpdate = true;
  const material = new THREE.MeshBasicMaterial({ map: picture, side: THREE.DoubleSide });
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
  // Its rows are from the top, a texture's from the bottom: seen through a camera whose top and bottom are swapped
  const camera = new THREE.OrthographicCamera(-1, 1, -1, 1, 0, 2);
  camera.position.z = 1;
  renderer.render(quad, camera);
  quad.geometry.dispose();
  material.dispose();
  picture.dispose();
}

async function shot(o) {
  // What the path tracer needs of a model that three.js's loader leaves out goes with it into the loader
  const tracer = o.tracer && navigator.gpu ? await import('./pathtracer.js') : null;
  const gltf = await loadModel(o.model, [], tracer ? [tracer.diffuseTransmission, tracer.scatter] : []);
  const all = gltf.cameras || [];
  const cameras = (o.shots ?? [undefined]).map((name) => (name === undefined ? all[0] : all.find((c) => c.name === name)));
  const missing = cameras.indexOf(undefined);
  if (missing >= 0) {
    const names = all.map((c) => c.name).filter(Boolean);
    return { error: (o.shots ? 'the scene has no camera called ' + o.shots[missing] : 'the scene has no camera') + (names.length ? ': its cameras are ' + names.join(', ') : '') };
  }
  const width = Math.max(16, Math.min(2048, Math.round(o.width || 1280)));
  const height = Math.max(16, Math.min(2048, Math.round(o.height || 960)));
  const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(1);
  renderer.setSize(width, height);
  const scene = new THREE.Scene();
  const room = await light(renderer, scene, o);
  if (o.look?.sun) {
    const { color, intensity, direction } = o.look.sun;
    const sun = new THREE.DirectionalLight(new THREE.Color().setRGB(color[0], color[1], color[2], THREE.LinearSRGBColorSpace), intensity);
    const box = new THREE.Box3().setFromObject(gltf.scene);
    const centre = box.isEmpty() ? new THREE.Vector3() : box.getCenter(new THREE.Vector3());
    sun.position.set(centre.x + direction[0], centre.y + direction[1], centre.z + direction[2]);
    sun.target.position.copy(centre);
    scene.add(sun, sun.target);
  }
  scene.add(gltf.scene);
  scene.updateMatrixWorld(true);
  const t = tracer ? await tracerOf(tracer, scene) : { why: 'this browser has no WebGPU, which the path tracer needs' };
  const shots = [];
  for (const [i, camera] of cameras.entries()) {
    if (camera.isPerspectiveCamera) {
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
    }
    const traced = await trace(t, camera, o, width, height, o.until, cameras.length - i);
    if (traced.pixels) show(renderer, traced.pixels, width, height);
    else renderer.render(scene, camera);
    const past = framing(gltf.scene, camera);
    shots.push({ image: renderer.domElement.toDataURL('image/png'), ...(past ? { past } : {}), ...(traced.pixels ? { samples: traced.samples, of: traced.of } : { rasterized: traced.why }) });
  }
  if (!t.why) t.renderer.destroy();
  room?.dispose();
  release(renderer);
  return { shots };
}

/**
 * Where the scene's meshes fall outside the camera's picture: the edges they go past ('left', 'right', 'top',
 * 'bottom'; a mesh wholly outside goes past the edges it is beyond), 'all' when none of them is in it, or null when all
 * are in it. A flat mesh (a ground, a backdrop) is left out, and one that goes past all four edges fills the picture,
 * which says nothing of an edge. A mesh is judged by its vertices (about 4000 of each at most)
 */
function framing(root, camera) {
  const past = new Set();
  let counted = 0;
  let inside = 0;
  const v = new THREE.Vector3();
  const box = new THREE.Box3();
  const size = new THREE.Vector3();
  root.traverse((mesh) => {
    const position = mesh.isMesh && mesh.geometry.attributes.position;
    if (!position || !mesh.visible) return;
    box.setFromObject(mesh).getSize(size);
    if (Math.min(size.x, size.y, size.z) <= Math.max(size.x, size.y, size.z) * 0.01) return;
    let [left, right, bottom, top, front] = [Infinity, -Infinity, Infinity, -Infinity, 0];
    const step = Math.max(1, Math.floor(position.count / 4000));
    for (let i = 0; i < position.count; i += step) {
      v.fromBufferAttribute(position, i).applyMatrix4(mesh.matrixWorld).applyMatrix4(camera.matrixWorldInverse);
      if (v.z > -camera.near) continue;
      front++;
      v.applyMatrix4(camera.projectionMatrix);
      [left, right, bottom, top] = [Math.min(left, v.x), Math.max(right, v.x), Math.min(bottom, v.y), Math.max(top, v.y)];
    }
    counted++;
    if (!front) return;
    if (left < -1 && right > 1 && bottom < -1 && top > 1) {
      inside++;
      return;
    }
    if (left <= 1 && right >= -1 && bottom <= 1 && top >= -1) inside++;
    if (left < -1) past.add('left');
    if (right > 1) past.add('right');
    if (top > 1) past.add('top');
    if (bottom < -1) past.add('bottom');
  });
  if (counted && !inside) return 'all';
  return past.size ? [...past] : null;
}

export function start(o) {
  if (o.mode === 'views' || o.mode === 'shot')
    window.view3dResult = (o.mode === 'shot' ? shot(o) : views(o)).then(
      (r) => JSON.stringify(r),
      (e) => JSON.stringify({ error: message(e) })
    );
  else void orbit(o);
}
