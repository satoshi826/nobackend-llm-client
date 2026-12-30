// The 3D view: a glTF model (.glb, .gltf) shown in the sandbox with three.js, which the app carries (sandbox/
// libraries.js), framed on a neutral ground with a 1 m grid (meters, +Y up). The app serves this file as it is under lib/
// (scripts/carried.ts) and hands it to a page it makes (src/lib/sandbox/view-3d.on-use.ts) with the model and its resources as
// the page's site files; it reaches no address (a resource at one is refused) and loads nothing until a model is shown.
//   start(o): o = { model: the model's path in the site ('table.glb'), mode: 'orbit' | 'views', labels? }
//   - 'orbit' (the file preview): the model to turn by drag or touch, zoom by wheel or pinch and by the keyboard (arrows
//     turn, + and - zoom, 0 resets), in the light and from the side the app's controls tell it (orbit(); label: its
//     name, in the user's language; ground: the colours of its plain ground, from its middle out; sunInFile: whether
//     the file has a sun of its own). In the style 'traced' the app's path tracer draws it over the view, also
//     while it turns (tracedOver(); the app tells its modules as `tracer` when the style is first chosen; three.js
//     draws until its first picture is there, and once it fails): on a floor that sends up the light of what is
//     behind the scene (floorLike()), so that of the floor only the model's shadow and the light it throws back are
//     seen, as three.js's shadow is.
//   - 'views' (preview_3d): the model as each of views sees it (a side: 'front', 'right', 'back', 'left', 'top',
//     'bottom'; '45,30': degrees round from the front to the right, and up; or a camera of the file, by name; none: only
//     its numbers), framed on object where one is named, drawn in style ('shaded', 'wireframe' or 'points'), each size
//     px square, in one image with each view named, and its numbers (engine: gltf-transform's module, sandbox/
//     gltf-engine.ts, is the site's gltf-transform.js). over (a picture, a file of the site's; boxes: the part of it
//     for each view, [x, y, width, height] in its px): the model's lines instead, over the picture.
//     window.view3dResult resolves to JSON: { image (a data: URL), report, missing, widths? (over: how wide the model
//     is by what is drawn, both as high) }, or { error, report? }.
//   - 'shot' (the shell's render): the scene through each of its cameras called in shots (none: its first), each
//     width × height px, as a PNG, lit and finished as the scene editor's preview has it (look and sky: see finish()),
//     drawn by the app's path tracer where it can (tracer: 'webgpu', its module, src/lib/pathtracer, is the site's
//     pathtracer.js, and what takes the noise out of its pictures, sandbox/denoiser.ts, the site's denoiser.js;
//     'webgl2', that file is the one for a browser without WebGPU, src/lib/pathtracer/webgl2.ts, which takes the noise out itself;
//     state: the scene as the app read it, a file of the site's, where its lens blurs; sunAngle: the angle its sun's
//     disc spans, in radians; samples and bounces: the scene's render settings; lost: why it is not tried again, once
//     the GPU was lost while it drew; slow: why the WebGL2 one is not tried) in the time the app says is left, in ms,
//     by nbl.files.read('left') (the clock is sandbox/clock.js, the site's clock.js), else by three.js.
//     window.view3dResult resolves to JSON: { shots: [{ image (a data: URL), past?, burnt ('out' or 'black': nearly
//     all of it is) with the stops of exposure that would suit, and samples and of (those each pixel got from the path tracer, of those asked; webgl2: what of the scene the WebGL2 one left out) or rasterized
//     (why three.js drew it) }] }, or { error }; with lost where the GPU was lost, and slow where the WebGL2 one gave
//     up as too slow for the time ('always': for any).
//   - 'video' (the shell's render --frames): the scene's animation (clip: the clip played, else all) through one camera
//     (shot, else its first), played as the scene editor plays it (state, as above), frames from to to (n / fps
//     seconds in), as H.264 (codec, bitrate): lit as a shot is, by the path tracer as a film (each frame joined with
//     those around it, so that what is left of the noise does not move from frame to frame) or all by three.js. It
//     tells the app of each frame drawn by nbl.files.write('frame', its number from 1), and goes on once that is
//     answered. window.view3dResult resolves to a Blob of the encoded frames end to end, after nbl.files.write(
//     'video.json', what plays them: { frames: [[bytes, picture, key]], description (base64), color?, poster (a data:
//     URL), rasterized?, lost? }), or to JSON: { error, lost? }. It waits for nothing a hidden tab's page does not get
//     (no timer, no animation frame).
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
 * more of the loader's plugins, for what it leaves out of a model; data: the file's bytes, where they are not the site's
 */
async function loadModel(path, missing, plugins = [], data) {
  const manager = new THREE.LoadingManager();
  manager.setURLModifier((url) => (/^(?:https?:|\/\/)/i.test(url) ? 'data:,' : url));
  manager.onError = (url) => missing.push(url.startsWith('blob:') ? 'a texture' : decodeURIComponent(url.replace(/^.*\/sandbox\/+/, '')));
  const read = async () => {
    const res = await fetch('/' + path);
    if (!res.ok) throw new Error(path + ': no such file');
    return res.arrayBuffer();
  };
  data ??= await read();
  const base = '/' + path.replace(/[^/]*$/, '');
  const loader = plugins.reduce((l, plugin) => l.register(plugin), withoutFetch(new GLTFLoader(manager)));
  return withOwn(await new Promise((resolve, reject) => loader.parse(data, base, resolve, (e) => reject(new Error(String((e && e.message) || e))))));
}

/** A disc as the rectangle that is as large: the path tracer's and three.js's area lights are rectangles */
const ROUND = Math.sqrt(Math.PI / 4);

/**
 * What a model of the app's own says in its extras, which glTF has no word for and three.js's loader leaves in
 * userData (a .blend's model: src/lib/bpy/own.ts says what each means), put where three.js and the path tracer read it:
 * - a light's area ({ shape, size, sizeY }, on the spot that stands for it elsewhere): a RectAreaLight under the spot,
 *   which is put out. It sends what the spot does straight ahead, as an even surface does: all in all the light's power,
 *   whatever its spread;
 * - a lamp's radius, which softens the shadows the path tracer draws;
 * - a material's subsurface ({ weight, radius: how far red, green and blue get, anisotropy }): for the path tracer, which
 *   reads these of any material, a solid that scatters inside, to the surface's colour, what it meets within each
 *   radius (userData.under: the weight, which under() lets in for it); for three.js, which draws none, the surface as
 *   it is
 */
export async function withOwn(gltf) {
  const areas = [];
  gltf.scene.traverse((x) => {
    if (x.isSpotLight && x.userData.area) areas.push(x);
    if ((x.isPointLight || x.isSpotLight) && x.userData.radius > 0) x.radius = x.userData.radius;
    for (const m of x.isMesh ? [x.material].flat() : []) {
      const { weight, radius, anisotropy = 0 } = m.userData.subsurface ?? {};
      // (the path tracer takes black for no scattering: glass)
      if (!(weight > 0) || !Array.isArray(radius) || !m.isMeshStandardMaterial || m.userData.scatterColor || !(m.map || Math.max(...m.color.toArray()) > 0)) continue;
      const reach = [0, 1, 2].map((i) => Math.max(Number(radius[i]) || 0, 1e-6));
      const far = Math.max(...reach);
      m.thickness = m.attenuationDistance = far;
      m.attenuationColor = new THREE.Color().setRGB(...reach.map((r) => Math.exp(-far / r)), THREE.LinearSRGBColorSpace);
      // The colour is what comes out. Of the light on its way out the surface sends the share `back` in again, where
      // more of it is taken: the inside scatters to a lighter colour, so that what leaves after all is this one (a
      // picture's colours are left as they are)
      const n = m.ior ?? 1.5;
      const back = Math.min(0.99, Math.max(0, -1.44 / (n * n) + 0.71 / n + 0.668 + 0.0636 * n));
      const scatterColor = m.color.toArray().map((c) => (m.map ? c : c / (1 - back + back * c)));
      Object.assign(m.userData, { under: weight, scatterColor, scatterStrength: 1, scatterAnisotropy: anisotropy, ...(m.map ? { scatterColorMap: m.map } : {}) });
    }
  });
  if (areas.length) (await import('three/addons/lights/RectAreaLightUniformsLib.js')).RectAreaLightUniformsLib.init();
  for (const spot of areas) {
    const { shape, size, sizeY } = spot.userData.area;
    const round = shape === 'DISK' || shape === 'ELLIPSE' ? ROUND : 1;
    const [width, height] = [size * round, (shape === 'SQUARE' || shape === 'DISK' ? size : sizeY) * round];
    if (!(width > 0 && height > 0)) continue;
    const half = Math.max(spot.angle, 0.01);
    const area = new THREE.RectAreaLight(spot.color, (spot.intensity * (1 - half / Math.tan(half))) / (width * height), width, height);
    area.name = spot.name;
    spot.intensity = 0;
    spot.add(area);
  }
  return gltf;
}

/**
 * The materials light goes under (withOwn) as the path tracer reads them (on), glass that scatters, or as three.js
 * draws them (off): around each reading of the scene by the path tracer
 */
export function under(root, on) {
  root.traverse((x) => {
    for (const m of x.isMesh ? [x.material].flat() : []) if (m.userData.under) m.transmission = on ? m.userData.under : 0;
  });
}
/** A scene as the path tracer takes it */
function tracedSceneOf(tracer, root, sunAngle) {
  under(root, true);
  try {
    return tracer.extractScene(root, [0, 0, 0], { sunAngle });
  } finally {
    under(root, false);
  }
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

/** The name an object has in the file, which three.js changes where it holds spaces or dots, or is there twice */
const nameOf = (o) => o.userData.name ?? o.name;
const names = (objects) => {
  const all = [...new Set(objects.map(nameOf).filter(Boolean))];
  return all.slice(0, 40).join(', ') + (all.length > 40 ? ` and ${all.length - 40} more` : '');
};

/**
 * Where a view looks from: a side's direction and up, or those of degrees ('45,30': 45 round from the front to the
 * right, 30 up), or the file's camera of that name
 */
export function viewOf(view, cameras) {
  if (Object.hasOwn(SIDES, view)) return SIDES[view];
  const degrees = /^\s*([-+]?\d+(?:\.\d+)?)\s*,\s*([-+]?\d+(?:\.\d+)?)\s*$/.exec(view);
  if (!degrees) {
    const camera = cameras.find((c) => nameOf(c) === view);
    if (camera) return { camera };
    throw new Error(`no view called ${JSON.stringify(view)}: give ${Object.keys(SIDES).join(', ')}, two numbers of degrees such as "45,30" (round from the front to the right, then up), or a camera of the file (${names(cameras) || 'it has none'})`);
  }
  const [round, up] = [degrees[1], degrees[2]].map((d) => THREE.MathUtils.degToRad(Number(d)));
  return {
    from: [Math.sin(round) * Math.cos(up), Math.sin(up), Math.cos(round) * Math.cos(up)],
    up: [-Math.sin(round) * Math.sin(up), Math.cos(up), -Math.cos(round) * Math.sin(up)]
  };
}

/** An orthographic camera that looks at an object of the scene from a side, and the object's box as the camera has it, about its middle */
export function facing(scene, object, { from, up }) {
  const back = new THREE.Vector3(...from);
  const top = new THREE.Vector3(...up);
  const turned = new THREE.Matrix4().makeBasis(new THREE.Vector3().crossVectors(top, back), top, back);
  // The box is taken with the whole scene turned to the camera
  scene.quaternion.setFromRotationMatrix(turned).invert();
  scene.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(object, true);
  if (box.isEmpty()) throw new Error(`${nameOf(object) || 'the model'} holds nothing to draw`);
  const whole = new THREE.Box3().setFromObject(scene);
  scene.quaternion.identity();
  scene.updateMatrixWorld(true);
  const middle = box.getCenter(new THREE.Vector3());
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, whole.max.z - whole.min.z + 2);
  camera.position.set(middle.x, middle.y, whole.max.z + 1).applyMatrix4(turned);
  camera.quaternion.setFromRotationMatrix(turned);
  return { camera, size: box.getSize(new THREE.Vector3()) };
}

/** The camera taking in width × height px, a meter `perMeter` px long */
function frame(camera, width, height, perMeter) {
  Object.assign(camera, { left: -width / 2 / perMeter, right: width / 2 / perMeter, top: height / 2 / perMeter, bottom: -height / 2 / perMeter });
  camera.updateProjectionMatrix();
}

/**
 * Draws a scene's lines: its outline, where one thing stands before another, and its edges (over 25 degrees), clear
 * between them
 */
function liner(renderer) {
  const flat = new THREE.MeshNormalMaterial({ flatShading: true, side: THREE.DoubleSide });
  const target = new THREE.WebGLRenderTarget(1, 1, { depthTexture: new THREE.DepthTexture(1, 1, THREE.FloatType), minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
  const material = new THREE.ShaderMaterial({
    uniforms: { normals: { value: target.texture }, depths: { value: target.depthTexture }, near: { value: 0 }, far: { value: 0 }, perspective: { value: false }, pixel: { value: 0 } },
    vertexShader: 'void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: `
      uniform sampler2D normals;
      uniform highp sampler2D depths;
      uniform float near, far, pixel;
      uniform bool perspective;
      // How far a pixel's surface is, and how far one pixel reaches there
      float away(ivec2 p) { float d = texelFetch(depths, p, 0).x; return perspective ? near * far / (far - d * (far - near)) : near + d * (far - near); }
      bool line(ivec2 a, ivec2 b) {
        vec4 na = texelFetch(normals, a, 0), nb = texelFetch(normals, b, 0);
        if (na.a == 0.0 || nb.a == 0.0) return na.a != nb.a;
        vec3 u = na.xyz * 2.0 - 1.0, v = nb.xyz * 2.0 - 1.0;
        if (dot(u, v) < 0.9) return true;
        // What a slope alone makes between two pixels is no step
        float da = away(a), db = away(b), reach = pixel * (perspective ? min(da, db) : 1.0), z = max(min(abs(u.z), abs(v.z)), 0.01);
        return abs(da - db) > reach * (3.0 + 2.5 * sqrt(1.0 - min(1.0, z * z)) / z);
      }
      void main() {
        ivec2 p = ivec2(gl_FragCoord.xy), last = textureSize(normals, 0) - 1;
        if (!line(p, min(p + ivec2(1, 0), last)) && !line(p, min(p + ivec2(0, 1), last))) discard;
        gl_FragColor = vec4(0.88, 0.0, 0.0, 1.0);
      }`
  });
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
  quad.frustumCulled = false;
  return (scene, camera, width, height) => {
    target.setSize(width, height);
    const { background } = scene;
    Object.assign(scene, { overrideMaterial: flat, background: null });
    renderer.setRenderTarget(target);
    renderer.render(scene, camera);
    renderer.setRenderTarget(null);
    Object.assign(scene, { overrideMaterial: null, background });
    const u = material.uniforms;
    u.near.value = camera.near;
    u.far.value = camera.far;
    u.perspective.value = !!camera.isPerspectiveCamera;
    u.pixel.value = camera.isPerspectiveCamera ? (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2)) / height : (camera.top - camera.bottom) / height;
    renderer.render(quad, camera);
  };
}

/** What is drawn in a part of a picture ([x, y, width, height] in its px; none: all of it): the box of all that has not its first pixel's colour */
function drawnIn(picture, part) {
  const [x, y, width, height] = part ?? [0, 0, picture.width, picture.height];
  const said = `${picture.width} × ${picture.height} px`;
  if (!(x >= 0 && y >= 0 && width >= 1 && height >= 1 && x + width <= picture.width && y + height <= picture.height))
    throw new Error(`the box ${JSON.stringify(part)} is not within the picture, which is ${said}: a box is [x, y, width, height] in its px, x and y from its top left`);
  const canvas = new OffscreenCanvas(width, height);
  const g = canvas.getContext('2d', { willReadFrequently: true });
  g.fillStyle = '#fff';
  g.fillRect(0, 0, width, height);
  g.drawImage(picture, -x, -y);
  const { data } = g.getImageData(0, 0, width, height);
  let [left, top, right, bottom] = [canvas.width, canvas.height, -1, -1];
  for (let i = 0; i < data.length; i += 4) {
    if (Math.abs(data[i] - data[0]) + Math.abs(data[i + 1] - data[1]) + Math.abs(data[i + 2] - data[2]) <= 40) continue;
    const at = i / 4;
    const [c, r] = [at % canvas.width, Math.floor(at / canvas.width)];
    [left, top, right, bottom] = [Math.min(left, c), Math.min(top, r), Math.max(right, c), Math.max(bottom, r)];
  }
  if (right < 0) throw new Error(`nothing is drawn in the box ${JSON.stringify([x, y, width, height])} of the picture, which is ${said}: a box is [x, y, width, height] in its px, x and y from its top left`);
  return { canvas, left, top, width: right - left + 1, height: bottom - top + 1 };
}

/** Lets the page take the messages waiting for it, in a hidden tab too, whose timers wait a second */
const answering = () =>
  new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      port1.close();
      resolve();
    };
    port2.postMessage(0);
  });

async function views(o) {
  const px = o.size;
  const missing = [];
  const engine = o.engine ? await import('./gltf-transform.js') : null;
  const files = { read: async (p) => new Uint8Array(await (await fetchOk(p)).arrayBuffer()) };
  const numbers = engine ? engine.inspectModel('/' + o.model, files).then((r) => ({ report: engine.reportText(r) }), (e) => ({ report: 'gltf-transform inspect: ' + message(e) })) : Promise.resolve({ report: '' });
  if (!o.views.length) return { ...(await numbers), missing: [] };
  let renderer;
  try {
    const { scene: loaded } = await loadModel(o.model, missing);
    const [cameras, objects] = [[], []];
    loaded.updateMatrixWorld(true);
    // three.js keeps a node's own name there: what else it makes (a mesh's parts) has none
    loaded.traverse((x) => (x.isCamera ? cameras.push(x) : x.userData.name !== undefined && !x.isLight && objects.push(x)));
    const from = o.views.map((v) => viewOf(v, cameras));
    const object = o.object === undefined ? loaded : objects.find((x) => nameOf(x) === o.object);
    if (!object) throw new Error(`the model has no object called ${JSON.stringify(o.object)}: its objects are ${names(objects)}`);
    const picture = o.over ? await createImageBitmap(await (await fetchOk('/' + o.over)).blob()).catch(() => { throw new Error('the picture could not be read: give a PNG, JPEG or WebP'); }) : null;
    const parts = picture && from.map((_, i) => drawnIn(picture, o.boxes?.[i]));
    const model = styled(loaded, picture ? 'shaded' : o.style || 'shaded');
    renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true, alpha: !!picture });
    renderer.setPixelRatio(1);
    const scene = new THREE.Scene();
    scene.add(model);
    const lines = picture ? liner(renderer) : null;
    if (!picture) lit(scene);
    const { size } = picture ? {} : stage(scene, model);
    const cameraTo = from.map((v) => (v.camera ? { camera: v.camera } : facing(scene, object, v)));
    const cols = o.views.length <= 1 ? 1 : o.views.length <= 4 ? 2 : 3;
    const out = document.createElement('canvas');
    out.width = cols * px;
    out.height = Math.ceil(o.views.length / cols) * px;
    // In memory, so each view is drawn as it is asked for, and not all of them at the end
    const g = out.getContext('2d', { willReadFrequently: true });
    g.fillStyle = '#fff';
    g.fillRect(0, 0, out.width, out.height);
    const label = (text, x, y) => {
      g.fillStyle = 'rgba(255,255,255,0.85)';
      g.fillRect(x, y, g.measureText(text).width + 12, 22);
      g.fillStyle = '#1f2329';
      g.fillText(text, x + 6, y + 16);
    };
    const widths = [];
    for (const [i, { camera, size }] of cameraTo.entries()) {
      const [x, y] = [(i % cols) * px, Math.floor(i / cols) * px];
      const part = parts?.[i];
      let [width, height] = [px, px];
      let wide;
      g.globalAlpha = 0.55;
      if (!size) {
        // A camera of the file: its whole picture, in its own shape, or the part's
        const shape = part ? part.canvas.width / part.canvas.height : camera.isPerspectiveCamera ? camera.aspect : (camera.right - camera.left) / (camera.top - camera.bottom);
        [width, height] = shape >= 1 ? [px, Math.max(1, Math.round(px / shape))] : [Math.max(1, Math.round(px * shape)), px];
        if (camera.isPerspectiveCamera) camera.aspect = shape;
        else frame(camera, width, height, height / (camera.top - camera.bottom));
        camera.updateProjectionMatrix();
        if (part) g.drawImage(part.canvas, x + (px - width) / 2, y + (px - height) / 2, width, height);
      } else if (part) {
        // Brought to one height with what is drawn, the middle of one on the middle of the other
        const scale = (px * 0.88) / Math.max(part.width, part.height);
        const perMeter = (part.height * scale) / Math.max(size.y, 1e-6);
        frame(camera, px, px, perMeter);
        g.drawImage(part.canvas, part.left, part.top, part.width, part.height, x + (px - part.width * scale) / 2, y + (px - part.height * scale) / 2, part.width * scale, part.height * scale);
        wide = (size.x * perMeter) / (part.width * scale);
      } else frame(camera, px, px, px / (Math.max(size.x, size.y, 0.01) * 1.2));
      g.globalAlpha = 1;
      renderer.setSize(width, height);
      if (lines) lines(scene, camera, width, height);
      else renderer.render(scene, camera);
      g.drawImage(renderer.domElement, x + Math.round((px - width) / 2), y + Math.round((px - height) / 2));
      g.font = '600 15px sans-serif';
      label(o.views[i], x + 6, y + 6);
      g.strokeStyle = 'rgba(31,35,41,0.5)';
      g.strokeRect(x + 0.5, y + 0.5, px - 1, px - 1);
      widths.push(wide);
      // Many triangles without a GPU take seconds a view: the page answers the app between them, or it is taken for stuck
      await answering();
    }
    if (size) {
      g.font = '12px sans-serif';
      label(`1 m grid · ${round(size.x)} × ${round(size.y)} × ${round(size.z)} m (x × y × z)`, 0, out.height - 22);
    }
    return { image: out.toDataURL('image/webp', 0.85), ...(await numbers), missing: [...new Set(missing)], ...(picture ? { widths } : {}) };
  } catch (e) {
    return { error: message(e), ...(await numbers) };
  } finally {
    if (renderer) release(renderer);
  }
}

async function fetchOk(p) {
  const r = await fetch(p);
  if (!r.ok) throw new Error(p + ': no such file');
  return r;
}

const round = (v) => Math.round(v * 1000) / 1000;
const message = (e) => String((e && e.message) || e);

/** Why the path tracer draws nothing more: the GPU was lost while it drew (src/lib/pathtracer/gpu-lost.ts) */
let lost;
/**
 * Whether the WebGL2 path tracer gave up a picture as too slow for its time, or ('always') for any
 * (src/lib/pathtracer/gl/shot.ts)
 */
let slow = false;
/** What an error says, a lost GPU and a picture given up as too slow remembered */
function said(e) {
  if (e?.name === 'GpuLost') lost = message(e);
  if (e?.name === 'TooSlow') slow = e.always ? 'always' : slow || true;
  return message(e);
}

/** A frame that takes longer than this (ms) is slow; after a run of them the view draws less */
const SLOW_MS = 45;
/**
 * What a slow GPU leaves out, step by step: pixels for each CSS pixel at most, how fine what is seen through glass is
 * (which is drawn on its own first), then the shadow
 */
const STEPS = [
  { pixels: 2, through: 1, shadow: true },
  { pixels: 1, through: 0.25, shadow: true },
  { pixels: 0.75, through: 0.25, shadow: false }
];

/**
 * A ground that shows nothing but the shadow on it, blurred over `spread` of the shadow's picture (0 to 1): three.js's
 * own takes 5 samples, too few for a soft one
 */
function shadowGround() {
  const material = new THREE.ShadowMaterial({ depthWrite: false });
  const spread = { value: 0 };
  material.onBeforeCompile = (shader) => {
    shader.uniforms.spread = spread;
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <shadowmask_pars_fragment>',
      `uniform float spread;
      float getShadowMask() {
        float lit = 1.0;
        #if NUM_DIR_LIGHT_SHADOWS > 0
          vec3 at = vDirectionalShadowCoord[ 0 ].xyz / vDirectionalShadowCoord[ 0 ].w;
          at.z += directionalLightShadows[ 0 ].shadowBias;
          if ( at.z <= 1.0 ) {
            float turn = interleavedGradientNoise( gl_FragCoord.xy ) * PI2;
            lit = 0.0;
            for ( int i = 0; i < 32; i ++ ) {
              vec2 to = at.xy + vogelDiskSample( i, 32, turn ) * spread;
              bool seen = all( greaterThan( to, vec2( 0.0 ) ) ) && all( lessThan( to, vec2( 1.0 ) ) );
              lit += seen ? texture( directionalShadowMap[ 0 ], vec3( to, at.z ) ) : 1.0;
            }
            lit /= 32.0;
          }
        #endif
        return lit;
      }`
    );
  };
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), material);
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  return { ground, spread };
}

/** The app's plain ground, as it paints it (styles.css view-ground): its colours from a little above the middle out */
function plainGround(colors) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 512;
  const g = canvas.getContext('2d');
  const light = g.createRadialGradient(256, 215, 0, 256, 215, 420);
  colors.forEach((c, i) => light.addColorStop(i / (colors.length - 1), c));
  g.fillStyle = light;
  g.fillRect(0, 0, 512, 512);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

/**
 * What gives points of the model's surface in the world, in the pose it stands in: of each mesh the vertices farthest
 * out in directions all around, which hold its outline, and some between, which a pose may bring out
 */
function surfaceOf(model) {
  const meshes = [];
  model.traverse((x) => x.isMesh && x.geometry.attributes.position?.count && meshes.push(x));
  const all = meshes.reduce((n, x) => n + x.geometry.attributes.position.count, 0);
  // Directions spread evenly over a sphere
  const around = Array.from({ length: 48 }, (_, i) => new THREE.Vector3().setFromSphericalCoords(1, Math.acos(1 - (2 * i + 1) / 48), i * Math.PI * (3 - Math.sqrt(5))));
  const p = new THREE.Vector3();
  const chosen = meshes.map((mesh) => {
    const { position } = mesh.geometry.attributes;
    const far = around.map(() => -Infinity);
    const at = around.map(() => 0);
    for (let i = 0; i < position.count; i += Math.ceil(all / 50000)) {
      p.fromBufferAttribute(position, i);
      around.forEach((dir, k) => {
        const d = p.dot(dir);
        if (d > far[k]) [far[k], at[k]] = [d, i];
      });
    }
    for (let i = 0; i < position.count; i += Math.ceil(all / 400)) at.push(i);
    return { mesh, at: [...new Set(at)] };
  });
  return () => {
    model.updateMatrixWorld(true);
    const points = chosen.flatMap(({ mesh, at }) => at.map((i) => mesh.getVertexPosition(i, new THREE.Vector3()).applyMatrix4(mesh.matrixWorld)));
    if (points.length) return points;
    // Lines or points alone: the corners of what holds them
    const { min, max } = new THREE.Box3().setFromObject(model);
    return [min.x, max.x].flatMap((x) => [min.y, max.y].flatMap((y) => [min.z, max.z].map((z) => new THREE.Vector3(x, y, z)))).filter((q) => q.toArray().every(Number.isFinite));
  };
}

/** Whether an object is drawn: it and all that holds it visible */
const isDrawn = (x) => !x || (x.visible && isDrawn(x.parent));

/** The bone that moves a skinned mesh's vertex most */
function boneOf(mesh, vertex) {
  const { skinIndex, skinWeight } = mesh.geometry.attributes;
  let most = 0;
  for (let k = 1; k < 4; k++) if (skinWeight.getComponent(vertex, k) > skinWeight.getComponent(vertex, most)) most = k;
  return mesh.skeleton.bones[skinIndex.getComponent(vertex, most)];
}

/** A mesh of `geometry` in `material` where another stands, whatever moves that one */
function twinOf(mesh, geometry, material) {
  const twin = new mesh.constructor(geometry, material);
  if (mesh.isSkinnedMesh) twin.bind(mesh.skeleton, mesh.bindMatrix);
  twin.morphTargetInfluences = mesh.morphTargetInfluences;
  return Object.assign(twin, { matrix: mesh.matrixWorld, matrixWorld: mesh.matrixWorld, matrixAutoUpdate: false, matrixWorldAutoUpdate: false, frustumCulled: false });
}

/**
 * How a model is drawn: 'shaded', as it is; 'wireframe', the edges of its faces on a plain shape; 'through', so that
 * what is inside and behind shows. whole: the model with what is drawn beside it for that; joinerOf: joined.js's;
 * moved(): the model's parts are elsewhere; wear(): takes the shapes and materials of the same model with better ones
 */
function drawing(model, joinerOf) {
  const edges = new THREE.Group();
  const whole = new THREE.Group().add(model, edges);
  const joined = joinerOf(whole);
  const moved = () => {
    whole.updateMatrixWorld(true);
    joined.update();
  };
  const meshes = [];
  model.traverse((x) => x.isMesh && meshes.push({ mesh: x, material: x.material }));
  const seeThrough = (m) => Object.assign(m.clone(), { transparent: true, opacity: m.opacity * 0.3, depthWrite: false, transmission: 0 });
  let made = [];
  return {
    whole: new THREE.Group().add(whole, joined.group),
    moved,
    wear(better) {
      const others = [];
      better.traverse((x) => x.isMesh && others.push(x));
      if (others.length === meshes.length) meshes.forEach((x, i) => {
        x.mesh.geometry.dispose();
        for (const m of [x.material].flat()) {
          for (const v of Object.values(m)) if (v?.isTexture) v.dispose();
          m.dispose();
        }
        x.mesh.geometry = others[i].geometry;
        x.material = others[i].material;
      });
    },
    as(style = 'shaded') {
      edges.clear();
      for (const m of made) m.dispose();
      made = [];
      const plain = new THREE.MeshStandardMaterial({ color: 0x9aa3b5, roughness: 0.9, flatShading: true, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
      const line = new THREE.MeshBasicMaterial({ color: 0x0b0e16, wireframe: true, transparent: true, opacity: 0.45 });
      for (const { mesh, material } of meshes) {
        mesh.material = material;
        if (style === 'wireframe') {
          mesh.material = plain;
          if (isDrawn(mesh)) edges.add(twinOf(mesh, mesh.geometry, line));
        } else if (style === 'through') made.push((mesh.material = seeThrough(material)));
      }
      made.push(plain, line);
      moved();
    }
  };
}

/** Which node of the file each object of the loaded model is */
function nodesOf(gltf) {
  const node = (x) => gltf.parser.associations.get(x)?.nodes;
  return {
    /** The part under a hit of a ray: the node of the mesh, of a skinned one the bone's that moves it there; or null */
    under(hit) {
      const bone = hit.object.isSkinnedMesh ? node(boneOf(hit.object, hit.face.a)) : undefined;
      if (bone !== undefined) return bone;
      for (let x = hit.object; x; x = x.parent) if (node(x) !== undefined) return node(x);
      return null;
    },
    /** What there is to see of a node: the meshes in it, and of a skinned mesh the faces its bones move, each to be drawn in `material` where it stands */
    shapes(index, material) {
      const inside = (x) => !!x && (node(x) === index || inside(x.parent));
      const shapes = [];
      gltf.scene.traverse((mesh) => {
        if (!mesh.isMesh) return;
        let { geometry } = mesh;
        if (!inside(mesh)) {
          if (!mesh.isSkinnedMesh || !mesh.skeleton.bones.some(inside)) return;
          const { index: order, attributes, morphAttributes, morphTargetsRelative } = geometry;
          const vertex = (i) => (order ? order.getX(i) : i);
          const moved = new Map(mesh.skeleton.bones.map((b) => [b, inside(b)]));
          const faces = [];
          for (let i = 0; i < (order ?? attributes.position).count; i += 3) if (moved.get(boneOf(mesh, vertex(i)))) faces.push(vertex(i), vertex(i + 1), vertex(i + 2));
          geometry = Object.assign(new THREE.BufferGeometry(), { attributes, morphAttributes, morphTargetsRelative });
          geometry.setIndex(faces);
        }
        shapes.push(twinOf(mesh, geometry, material));
      });
      return shapes;
    }
  };
}

/** How wide the line around a part is, and its shade, in CSS pixels */
const LINE = 2;
const LINE_SHADE = 4;

/** A line around parts of the model, seen through what is before them, laid over the finished picture (joinerOf: joined.js's) */
function outline(renderer, joinerOf) {
  const mask = new THREE.Scene();
  const parts = new THREE.Group();
  const joined = joinerOf(parts);
  mask.add(parts, joined.group);
  mask.background = new THREE.Color(0);
  const white = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide, toneMapped: false });
  const target = new THREE.WebGLRenderTarget(1, 1, { samples: 4 });
  const material = new THREE.ShaderMaterial({
    uniforms: { mask: { value: target.texture }, pixel: { value: new THREE.Vector2() } },
    vertexShader: 'varying vec2 at; void main() { at = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: `uniform sampler2D mask; uniform vec2 pixel; varying vec2 at;
      float around(float r) {
        float most = 0.0;
        for (int i = 0; i < 16; i++) most = max(most, texture2D(mask, at + vec2(cos(float(i) * 0.3927), sin(float(i) * 0.3927)) * r * pixel).r);
        return most;
      }
      void main() {
        float outside = 1.0 - texture2D(mask, at).r;
        float line = around(${LINE}.0) * outside;
        gl_FragColor = vec4(vec3(line), max(line, around(${LINE_SHADE}.0) * outside * 0.4));
      }`,
    transparent: true,
    depthTest: false,
    depthWrite: false
  });
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
  quad.frustumCulled = false;
  const size = new THREE.Vector2();
  return {
    /** shapes: nodesOf's */
    around(shapes) {
      parts.clear();
      if (shapes.length) parts.add(...shapes);
      joined.update();
    },
    /** The parts are elsewhere */
    moved: () => joined.update(),
    white,
    draw(camera) {
      if (!parts.children.length) return;
      renderer.getDrawingBufferSize(size);
      target.setSize(size.x, size.y);
      renderer.setRenderTarget(target);
      renderer.render(mask, camera);
      renderer.setRenderTarget(null);
      material.uniforms.pixel.value.set(renderer.getPixelRatio() / size.x, renderer.getPixelRatio() / size.y);
      renderer.autoClear = false;
      renderer.render(quad, camera);
      renderer.autoClear = true;
    }
  };
}

/** The model's numbers, for the app to show */
function factsOf(model, box, clips) {
  const materials = new Set();
  let triangles = 0;
  let vertices = 0;
  model.traverse((x) => {
    if (!x.isMesh) return;
    const { index, attributes } = x.geometry;
    triangles += (index ?? attributes.position).count / 3;
    vertices += attributes.position.count;
    for (const m of [x.material].flat()) materials.add(m);
  });
  return { size: box.getSize(new THREE.Vector3()).toArray(), triangles: Math.round(triangles), vertices, materials: materials.size, lengths: clips.map((c) => c.duration) };
}

/** The shadow of a clear material, thinner than a solid one's: every fourth texel of it, which the blur evens out */
function thinShadow() {
  const material = new THREE.MeshDepthMaterial();
  material.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace('void main() {', 'void main() {\nif ( mod( floor( gl_FragCoord.x ), 2.0 ) + mod( floor( gl_FragCoord.y ), 2.0 ) > 0.5 ) discard;');
  };
  return material;
}

/** The path of a model that is told: it is whole, and names no file beside it */
const GIVEN = 'model.glb';

/** Where the user's view looks from at first: the front, a little from the right and above */
const HOME = [1, 0.45, 1.6];

/** The most the sun's disc shines, where white is about 1 */
const BRIGHTEST = 60;

/**
 * What a canvas shows as a PNG. Chromium makes one in the time its frames leave, and waits up to 8 s for some where the
 * page draws none: frames are asked for until it is there
 */
function pngOf(canvas) {
  let waits = true;
  const frame = () => waits && requestAnimationFrame(frame);
  frame();
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/png')).finally(() => (waits = false));
}

/** Whether the browser draws WebGL without a GPU */
function withoutGpu(renderer) {
  const gl = renderer.getContext();
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  return /swiftshader|llvmpipe|software/i.test(String(info && gl.getParameter(info.UNMASKED_RENDERER_WEBGL)));
}

/**
 * The view for the user. The app's controls over it tell it how to show the model (window.appTold, and the event
 * 'app-told': sandbox.html), each part where it changes:
 *   sky: { width, height, data } the environment's picture, or null
 *   look: preview-look.ts's, with soft (how wide its sun looks, in degrees), ground (whether a ground takes the shadow)
 *     and plain (its colour behind is no one's choice: the app's plain ground is drawn)
 *   play: { clip (an index, or 'all': all as one), playing, time (s), since }: at time, and from there on since `since`
 *     (Date.now()) while playing
 *   side: { name } of 'front', 'right', 'back', 'left', 'top', 'bottom', 'reset': turned to it once
 *   covered: { top, right, bottom, left } what lies over the view's edges, in CSS pixels: the model is framed in the rest
 *   picture: { width, height }: a picture of it that large, made once
 *   style: how it is drawn ('shaded', unless told; 'wireframe', 'through': see drawing())
 *   model: a Blob, the same model with better shapes and materials, which it wears from then on; of a page begun without
 *     a model (o.model) the first is the model it waits for, told with sunInFile, all else it needs being ready by then
 *   better: that model is the one with the better shapes and materials, also where it is the first the page finds
 *   point: { nodes, picks } the parts with a line around them, and whether a press of the model tells which part is there
 * It draws only when something changes, and tells the app (window.tellApp) { type }:
 *   'shown': its first frame is drawn, and again the first in what it was told later (better); size (m), triangles,
 *     vertices, materials, lengths (each clip's, in s)
 *   'failed': the model cannot be shown
 *   'turned': the user turned it away from the side it was told
 *   'picture': picture (a PNG, or null when there is none)
 *   'pointed': node, the part pressed (its node in the file), or null beside the model
 */
async function orbit(o) {
  const say = (said) => window.tellApp?.(said);
  const modelTold = () => new Promise((resolve) => {
    const look = () => {
      if (!window.appTold?.model) return;
      removeEventListener('app-told', look);
      resolve(window.appTold);
    };
    addEventListener('app-told', look);
    look();
  });
  document.documentElement.style.cssText = 'height:100%;margin:0';
  document.body.style.cssText = 'height:100%;margin:0;overflow:hidden;font:13px system-ui,sans-serif';
  let renderer;
  let gltf;
  let first = {};
  const { joinerOf, JOINED } = await import('./joined.js');
  try {
    renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    // The browser gives a page only so many contexts, a closed view's among them until it is collected
    addEventListener('pagehide', () => release(renderer));
    if (!o.model) first = await modelTold();
    gltf = await loadModel(o.model ?? GIVEN, [], [], await first.model?.arrayBuffer());
  } catch (e) {
    console.error(message(e));
    return say({ type: 'failed' });
  }
  const { scene: model, animations: clips } = gltf;
  const canvas = renderer.domElement;
  canvas.tabIndex = 0;
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', o.label || '3D');
  // Not seen until its first frame: the app's ground is behind it
  canvas.style.cssText = 'display:block;width:100%;height:100%;touch-action:none;outline:none;opacity:0;transition:opacity 200ms';
  document.body.append(canvas);
  const scene = new THREE.Scene();

  // The app tells of the file's sun as it does of any other (sunInFile): the model's own is not drawn beside it
  let sun = null;
  const thin = thinShadow();
  model.traverse((x) => {
    if ((o.sunInFile || first.sunInFile) && !sun && x.isDirectionalLight) sun = x;
    if (x.isMesh) {
      x.castShadow = x.receiveShadow = true;
      if ([x.material].flat().every((m) => m.transmission > 0.5)) x.customDepthMaterial = thin;
    }
    // Its bounds are of the pose it was loaded in
    if (x.isSkinnedMesh) x.frustumCulled = false;
  });
  // What hangs under it stays
  if (sun) sun.isLight = false;

  const box = new THREE.Box3().setFromObject(model);
  if (box.isEmpty()) box.set(new THREE.Vector3(-0.5, 0, -0.5), new THREE.Vector3(0.5, 1, 0.5));
  const center = box.getCenter(new THREE.Vector3());
  const radius = Math.max(box.getSize(new THREE.Vector3()).length() / 2, 1e-4);

  const { ground, spread } = shadowGround();
  ground.scale.setScalar(radius * 60);
  ground.position.set(center.x, box.min.y - radius * 1e-3, center.z);
  scene.add(ground);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.shadowMap.autoUpdate = false;
  const lamp = new THREE.DirectionalLight();
  lamp.shadow.mapSize.set(1024, 1024);
  lamp.shadow.bias = -0.0005;
  lamp.shadow.normalBias = radius * 0.01;
  lamp.shadow.radius = 2.5;
  lamp.target.position.copy(center);
  scene.add(lamp, lamp.target);
  // The sun as it is seen: the sky's picture leaves it out, as the lamp gives its light
  const disc = new THREE.Mesh(new THREE.CircleGeometry(1, 48), new THREE.MeshBasicMaterial({ depthWrite: false }));
  disc.frustumCulled = false;
  scene.add(disc);

  const camera = new THREE.PerspectiveCamera(30, 1, 0.01, 1e5);
  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  const mixer = clips.length ? new THREE.AnimationMixer(model) : null;
  let told = { model: first.model };
  let surface = surfaceOf(model);
  const drawn = drawing(model, joinerOf);
  scene.add(drawn.whole);
  const nodes = nodesOf(gltf);
  const line = outline(renderer, joinerOf);
  // The style 'traced': the path tracer's picture over the view (null: not asked for; false: on its way, or failed),
  // of the scene as it takes it (read anew once the light, the style or the pose is another), on a floor that only
  // the path tracer draws: matt, of what floorLike() says, there in its middle and less and less so towards its
  // edge, where what is behind the scene is seen in its place
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(radius * 8, radius * 8, 32, 32), new THREE.MeshPhysicalMaterial({ roughness: 1, specularIntensity: 0, vertexColors: true, transparent: true }));
  const there = new Float32Array(floor.geometry.attributes.position.count * 4).fill(1);
  for (let i = 0; i < there.length / 4; i++) {
    const out = Math.min(1, Math.max(0, (Math.hypot(floor.geometry.attributes.position.getX(i), floor.geometry.attributes.position.getY(i)) / (radius * 4) - 0.3) / 0.7));
    there[i * 4 + 3] = 1 - out * out * (3 - 2 * out);
  }
  floor.geometry.setAttribute('color', new THREE.BufferAttribute(there, 4));
  floor.rotation.x = -Math.PI / 2;
  floor.position.set(center.x, box.min.y - radius * 2e-3, center.z);
  floor.updateMatrixWorld();
  let traced = null;
  let tracedScene = null;
  /**
   * The path tracer draws the view as it is now, where it is the style and nothing is drawn over the model (a part
   * pointed at has three.js's line around it): whether it does
   */
  const trace = () => {
    if (!traced || told.style !== 'traced' || told.point?.nodes?.length || !innerWidth || !innerHeight) return false;
    const { top = 0, right = 0, bottom = 0, left = 0 } = told.covered ?? {};
    // The camera looks at the middle of what is not covered: a picture around that middle that holds all of the
    // view, of which the view shows its part (the path tracer's camera looks at the middle of its picture)
    const [width, height] = [Math.max(40, innerWidth - left - right), Math.max(40, innerHeight - top - bottom)];
    const [wide, high] = [width + 2 * Math.max(left, right), height + 2 * Math.max(top, bottom)];
    if (!tracedScene) {
      // The file's own sun is not a light here (above), and is not read as one
      if (sun) sun.isDirectionalLight = false;
      // A plain colour behind the scene is three.js's as it is told, not tone mapped: the path tracer, which tone
      // maps all of its picture, is given the light that comes out as that colour
      const behind = told.look.behind ? { background: new THREE.Color().setRGB(...told.look.behind, THREE.LinearSRGBColorSpace) } : {};
      tracedScene = traced.sceneOf(Object.assign(Object.create(scene), { children: [model, lamp, ...(told.look.ground ? [floor] : [])], ...behind }), told.look.disc || (told.look.soft * Math.PI) / 180);
      if (sun) sun.isDirectionalLight = true;
    }
    camera.updateMatrixWorld();
    return traced.draw({
      scene: tracedScene,
      camera: { fov: (Math.atan(Math.tan((camera.fov * Math.PI) / 360) * (high / height)) * 360) / Math.PI, matrixWorld: camera.matrixWorld },
      place: { left: left - Math.max(left, right), top: top - Math.max(top, bottom), width: wide, height: high },
      look: tracedLook()
    });
  };
  /** The look's finish, in the path tracer's words */
  const tracedLook = () => ({ exposure: told.look.exposure, neutral: told.look.toneMapping === 'neutral', ...(told.look.toneMapping === 'neutral' ? {} : { tone: told.look.toneMapping }) });
  /** Points of the model as it is framed, from its middle: of the pose it stands in, and those its clips take it to */
  let points = [];
  /**
   * Seen from a direction, what the camera looks at and from how far, for all of the model to just fit in the middle of
   * what is not covered: what is nearer looks larger, so that is not the model's middle
   */
  const frame = (dir) => {
    const right = new THREE.Vector3().crossVectors(camera.up, dir).normalize();
    const up = new THREE.Vector3().crossVectors(dir, right);
    const half = Math.tan((camera.fov * Math.PI) / 360);
    const at = center.clone();
    let far = radius * 0.1;
    for (const [axis, slope] of [[right, half * camera.aspect], [up, half]]) {
      // The distance at which each edge of the view just holds the model, looking at its middle
      const edge = (sign) => points.reduce((most, p) => Math.max(most, p.dot(dir) + (sign * p.dot(axis)) / slope), 0);
      const [one, other] = [edge(1), edge(-1)];
      at.addScaledVector(axis, ((one - other) * slope) / 2);
      far = Math.max(far, (one + other) / 2);
    }
    return { at, far: far * 1.06 };
  };
  /** Where the camera stands: from where it looks, how far from that distance (share), and how far beside that middle */
  const stand = () => {
    const off = camera.position.clone().sub(controls.target);
    const { theta, phi, radius: away } = new THREE.Spherical().setFromVector3(off);
    const { at, far } = frame(off.normalize());
    return { theta, phi, share: away / far, beside: controls.target.clone().sub(at) };
  };
  const put = ({ theta, phi, share, beside }) => {
    const dir = new THREE.Vector3().setFromSphericalCoords(1, phi, theta);
    const { at, far: whole } = frame(dir);
    const far = whole * share;
    controls.target.copy(at).add(beside);
    camera.position.copy(controls.target).addScaledVector(dir, far);
    camera.near = far / 100;
    camera.far = far * 100;
    camera.updateProjectionMatrix();
    controls.update();
    request();
  };
  /** What changes the frame leaves the model as large in it as it was */
  const reframe = (change) => {
    const was = points.length ? stand() : null;
    change();
    if (was) put(was);
  };
  let glide = null;
  /** Turned to a side, all of it in sight: over a moment, the shorter way round, or at once */
  const face = (name, ms = matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 300) => {
    const dir = new THREE.Vector3(...(SIDES[name]?.from ?? HOME));
    const { theta, phi } = new THREE.Spherical().setFromVector3(dir).makeSafe();
    const from = stand();
    const to = { beside: new THREE.Vector3(), theta: from.theta + Math.atan2(Math.sin(theta - from.theta), Math.cos(theta - from.theta)), phi, share: 1 };
    glide = ms ? { from, to, ms, since: performance.now() } : null;
    if (!glide) put(to);
    request();
  };
  const gliding = (now) => {
    const { from, to, ms, since } = glide;
    const t = Math.min(1, Math.max(0, (now - since) / ms));
    const k = 1 - (1 - t) ** 3;
    const mix = (a, b) => a + (b - a) * k;
    put({ beside: from.beside.clone().lerp(to.beside, k), theta: mix(from.theta, to.theta), phi: mix(from.phi, to.phi), share: mix(from.share, to.share) });
    if (t === 1) glide = null;
  };
  // The side it was told, until the user turns it away
  let side = null;
  const turned = () => {
    if (!side || glide) return;
    const dir = camera.position.clone().sub(controls.target).normalize();
    if (dir.dot(new THREE.Vector3(...(SIDES[side]?.from ?? HOME)).normalize()) > 0.9995) return;
    side = null;
    say({ type: 'turned' });
  };
  controls.addEventListener('start', () => (glide = null));

  // Without a GPU the first frame alone could take so long that the app closes the view as stuck
  let step = withoutGpu(renderer) ? STEPS.length - 1 : 0;
  const resize = () => {
    // A view folded away has no size
    if (!innerWidth || !innerHeight) return;
    renderer.setPixelRatio(Math.min(STEPS[step].pixels, devicePixelRatio || 1));
    renderer.transmissionResolutionScale = STEPS[step].through;
    renderer.setSize(innerWidth, innerHeight, false);
    const { top = 0, right = 0, bottom = 0, left = 0 } = told.covered ?? {};
    const [width, height] = [Math.max(40, innerWidth - left - right), Math.max(40, innerHeight - top - bottom)];
    reframe(() => camera.setViewOffset(width, height, -left, -top, innerWidth, innerHeight));
    request();
  };

  let sky = null;
  let backdrop = null;
  const pictureOf = (told) => (told ? skyTexture(told.data, told.width, told.height, true) : null);
  /** Resolves once the GPU has done all it was given: a frame asked for before that holds the page up until then */
  const caughtUp = async () => {
    const gl = renderer.getContext();
    const done = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    while (!gl.isContextLost() && gl.getSyncParameter(done, gl.SYNC_STATUS) !== gl.SIGNALED) await new Promise((r) => setTimeout(r, 10));
    gl.deleteSync(done);
  };
  /** Its shaders are built while the page goes on answering: on a slow GPU they take seconds */
  let ready = false;
  const build = () => {
    ready = false;
    void renderer
      .compileAsync(scene, camera)
      .then(caughtUp)
      .finally(() => {
        ready = true;
        request();
      });
  };
  let shown = false;
  /** It wears the better shapes and materials (model) */
  let better = !!first.better;
  let news = false;
  const plain = plainGround(o.ground);
  /** The look's sun, with its shadow */
  const shine = () => {
    const { sun: light, soft, shade, disc: angle, ground: grounded } = told.look;
    const { shadow } = STEPS[step];
    lamp.visible = !!light;
    // Its light over its size, kept to what stays white and does not flood what is seen through glass
    disc.visible = !!light && !!angle && !told.look.background.color && Math.max(...light.color) > 0;
    if (disc.visible) {
      const over = light.intensity / (Math.PI * (angle / 2) ** 2);
      const most = Math.max(...light.color) * over;
      disc.material.color.setRGB(...light.color.map((c) => c * over * Math.min(1, BRIGHTEST / most)), THREE.LinearSRGBColorSpace);
      disc.userData.toward = new THREE.Vector3(...light.direction);
      disc.userData.size = Math.tan(angle / 2);
    }
    ground.visible = !!light && grounded && shadow && light.direction[1] > 0.02;
    // The style 'traced' has the path tracer's floor, and its shadow as deep as that one's
    const like = grounded && told.style === 'traced' ? floorLike(renderer, scene, light, told.look.behind) : null;
    if (like) {
      floor.material.color.setRGB(...like.color, THREE.LinearSRGBColorSpace);
      floor.material.emissive.setRGB(...like.glow, THREE.LinearSRGBColorSpace);
    }
    ground.material.opacity = like ? like.shade : shade;
    renderer.shadowMap.needsUpdate = true;
    if (!light) return;
    lamp.color.setRGB(...light.color, THREE.LinearSRGBColorSpace);
    lamp.intensity = light.intensity;
    lamp.castShadow = shadow;
    // What moves may leave the box it was loaded in
    const reach = radius * (mixer ? 1.5 : 1.05);
    lamp.position.copy(center).addScaledVector(new THREE.Vector3(...light.direction), reach * 2);
    const cam = lamp.shadow.camera;
    cam.left = cam.bottom = -reach;
    cam.right = cam.top = reach;
    cam.near = reach * 0.01;
    // As far as the shadow falls on the ground behind the model
    cam.far = reach * (3 + 2 / Math.max(light.direction[1], 0.1));
    cam.updateProjectionMatrix();
    // As wide as the edge of a shadow cast from half the model's height
    spread.value = Math.max(0.004, Math.tan((Math.min(soft, 40) * Math.PI) / 360) * (radius / reach) * 0.3);
  };
  /** What plays; the pose the model was loaded in is no clip's */
  let actions = [];
  let length = 0;
  const pose = (time) => {
    // One that ends before the others stands at its end until all start again
    for (const action of actions) action.time = Math.min(time, action.getClip().duration);
    mixer.update(0);
    drawn.moved();
    line.moved();
    renderer.shadowMap.needsUpdate = true;
    tracedScene = null;
  };
  const timeOf = ({ playing, time, since }) => (playing && length ? (time + (Date.now() - since) / 1000) % length : time);
  const play = ({ clip }) => {
    const next = clip === 'all' ? clips : clips.slice(clip, clip + 1);
    if (!next.length || (next.length === actions.length && actions[0].getClip() === next[0])) return;
    mixer.stopAllAction();
    actions = next.map((c) => mixer.clipAction(c).play());
    length = Math.max(...next.map((c) => c.duration));
    reframe(measurePoints);
  };
  /** The model's points in the poses it takes as it plays, a few of each: what moves stays in sight */
  function measurePoints() {
    const poses = length ? [0, 0.2, 0.4, 0.6, 0.8] : [null];
    points = [];
    for (const share of poses) {
      if (share !== null) pose(share * length);
      points.push(...surface().map((p) => p.sub(center)));
    }
  }
  /**
   * A picture of it as it is seen, all of the view in it: the path tracer's where its picture is what is seen
   * (pixels: that one once it is drawn, null where it failed, and three.js's is taken)
   */
  const picture = (asked, pixels) => {
    const { width, height } = asked;
    const seen = stand();
    const lens = camera.clone();
    const target = controls.target.clone();
    camera.clearViewOffset();
    camera.aspect = width / height;
    put(seen);
    if (pixels === undefined && tracedScene && traced.shown()) {
      camera.updateMatrixWorld();
      const drawn = (pixels) => {
        picture(asked, pixels);
        request();
      };
      traced.still(tracedScene, { fov: camera.fov, matrixWorld: camera.matrixWorld.clone() }, width, height).then(drawn, () => drawn(null));
    } else {
      renderer.setPixelRatio(1);
      renderer.transmissionResolutionScale = 1;
      renderer.setSize(width, height, false);
      if (pixels) show(renderer, pixels, width, height);
      else render();
      void pngOf(renderer.domElement).then((blob) => say({ type: 'picture', picture: blob }));
    }
    camera.copy(lens);
    controls.target.copy(target);
    resize();
  };
  const take = () => {
    news = false;
    const was = told;
    told = window.appTold || {};
    if (!told.look) return;
    if (told.sky !== was.sky) {
      sky?.dispose();
      backdrop?.dispose();
      sky = pictureOf(told.sky);
      backdrop = pictureOf(told.backdrop);
    }
    if (told.look !== was.look || told.sky !== was.sky || told.style !== was.style) {
      finish(renderer, scene, told.look, sky);
      if (backdrop && scene.background === sky) scene.background = backdrop;
      // (the path tracer has no ground painted behind the scene: its style has the colour alone, in both ways of drawing)
      if (told.look.plain && told.style !== 'traced') scene.background = plain;
      shine();
      tracedScene = null;
    }
    if (told.tracer && traced === null) {
      traced = false;
      void tracedOver(told.tracer, say, request).then(
        (made) => {
          traced = made;
          request();
        },
        (e) => console.error(message(e))
      );
    }
    if (told.covered !== was.covered) resize();
    if (mixer && told.play && told.play !== was.play) {
      play(told.play);
      pose(timeOf(told.play));
    }
    if (told.side && told.side !== was.side) {
      side = told.side.name;
      face(side);
    }
    if (told.picture && told.picture !== was.picture) wanted = told.picture;
    if (told.model && told.model !== was.model)
      void told.model.arrayBuffer().then((data) => loadModel(o.model ?? GIVEN, [], [], data)).then(({ scene: other }) => {
        drawn.wear(other);
        surface = surfaceOf(model);
        drawn.as(told.style);
        // The path tracer reads the scene anew, at the next frame
        tracedScene = null;
        better = true;
        shown = false;
        build();
      }, console.error);
    if (!was.look || told.style !== was.style) {
      drawn.as(told.style);
      build();
    }
    if (told.point !== was.point) {
      line.around((told.point?.nodes ?? []).flatMap((n) => nodes.shapes(n, line.white)));
      canvas.style.cursor = told.point?.picks ? 'crosshair' : '';
    }
    request();
  };

  let wanted = null;
  const render = () => {
    if (disc.visible) {
      const far = camera.far * 0.9;
      disc.position.copy(camera.position).addScaledVector(disc.userData.toward, far);
      disc.scale.setScalar(disc.userData.size * far);
      disc.lookAt(camera.position);
    }
    renderer.render(scene, camera);
  };
  // Frames asked for right after one another tell how long one takes; one after a pause does not
  let pending = 0;
  let last = 0;
  let times = [];
  const measure = (now) => {
    if (last) times.push(now - last);
    if (times.length < 8) return;
    const middle = times.sort((a, b) => a - b)[4];
    times = [];
    if (middle <= SLOW_MS || step === STEPS.length - 1) return;
    step++;
    resize();
    shine();
  };
  function request() {
    pending ||= requestAnimationFrame(draw);
  }
  function draw(now) {
    pending = 0;
    if (news) take();
    if (!ready) return;
    measure(now);
    if (wanted) {
      picture(wanted);
      wanted = null;
      // This frame draws the view again: a slow GPU is spared another
      cancelAnimationFrame(pending);
      pending = 0;
    }
    if (glide) gliding(now);
    if (actions.length && told.play.playing) {
      pose(timeOf(told.play));
      request();
    }
    controls.update();
    turned();
    // Where the path tracer's picture is over the view, three.js draws nothing under it (nor are its frames timed)
    const tracing = trace();
    if (traced && !tracing) traced.hide();
    const over = tracing && traced.shown();
    if (!over) render();
    line.draw(camera);
    last = pending && !over ? now : 0;
    if (shown) return;
    shown = true;
    canvas.style.opacity = '1';
    say({ type: 'shown', better, ...factsOf(model, box, clips) });
  }
  controls.addEventListener('change', request);

  // A press that turns nothing tells which part is under it
  let pressed = null;
  canvas.addEventListener('pointerdown', (e) => (pressed = e.isPrimary ? { id: e.pointerId, x: e.clientX, y: e.clientY } : null));
  canvas.addEventListener('pointerup', (e) => {
    if (e.pointerId !== pressed?.id || !told.point?.picks || Math.hypot(e.clientX - pressed.x, e.clientY - pressed.y) > 6) return;
    const ray = new THREE.Raycaster();
    ray.layers.enable(JOINED);
    ray.setFromCamera(new THREE.Vector2((e.clientX / innerWidth) * 2 - 1, 1 - (e.clientY / innerHeight) * 2), camera);
    // A skinned mesh is looked for where it stood when it was last measured
    model.traverse((x) => x.isSkinnedMesh && x.computeBoundingSphere());
    const hit = ray.intersectObject(model, true).find((h) => h.object.isMesh && isDrawn(h.object));
    say({ type: 'pointed', node: hit ? nodes.under(hit) : null });
  });
  canvas.addEventListener('webglcontextrestored', () => {
    renderer.shadowMap.needsUpdate = true;
    request();
  });
  addEventListener('resize', resize);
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
    const keys = { ArrowLeft: () => turn(-0.26, 0), ArrowRight: () => turn(0.26, 0), ArrowUp: () => turn(0, -0.2), ArrowDown: () => turn(0, 0.2), '+': () => zoom(0.85), '=': () => zoom(0.85), '-': () => zoom(1 / 0.85), 0: () => face('reset'), Home: () => face('reset') };
    const act = keys[e.key];
    if (!act) return;
    e.preventDefault();
    glide = null;
    act();
  });
  measurePoints();
  controls.target.copy(center);
  camera.position.copy(center).add(new THREE.Vector3(...HOME));
  resize();
  face('reset', 0);
  // Taken with the next frame: a light being turned may be told faster than a slow GPU draws
  addEventListener('app-told', () => {
    news = true;
    request();
  });
  take();
}

const TONE = { neutral: THREE.NeutralToneMapping, agx: THREE.AgXToneMapping, aces: THREE.ACESFilmicToneMapping };

/** The environment's picture (raw linear floats, or half floats, the bottom row first) as a texture; half: made half floats, which every GPU filters */
function skyTexture(data, width, height, half = data instanceof Uint16Array) {
  const sky = new THREE.DataTexture(half && !(data instanceof Uint16Array) ? Uint16Array.from(data, THREE.DataUtils.toHalfFloat) : data, width, height, THREE.RGBAFormat, half ? THREE.HalfFloatType : THREE.FloatType);
  sky.mapping = THREE.EquirectangularReflectionMapping;
  sky.colorSpace = THREE.LinearSRGBColorSpace;
  sky.magFilter = sky.minFilter = THREE.LinearFilter;
  sky.needsUpdate = true;
  return sky;
}

/**
 * The scene's environment, background and finish as the scene editor's preview has them (look:
 * src/lib/scene/preview-look.ts, made by the app from the scene's settings; sky: the environment's texture, or null)
 */
function finish(renderer, scene, look, sky) {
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
}

/**
 * What a matt floor is made of to send up the light `behind` (linear r, g, b; none: the mean of what the scene has
 * behind it below the horizon) where the scene's environment and its lamp (the look's sun, or none) shine on it
 * unshadowed, so that it is not told from what is behind the scene: its colour, what it gives off where the lights
 * are too weak for that colour, and the share of its light that the lamp's shadow takes. The environment's light on
 * it is measured, by drawing a white one.
 */
function floorLike(renderer, scene, light, behind) {
  const target = new THREE.WebGLRenderTarget(4, 4, { type: THREE.FloatType });
  const drawn = (stage, camera) => {
    const pixels = new Float32Array(64);
    renderer.setRenderTarget(target);
    renderer.render(stage, camera);
    renderer.readRenderTargetPixels(target, 0, 0, 4, 4, pixels);
    renderer.setRenderTarget(null);
    return [0, 1, 2].map((c) => pixels.reduce((sum, v, i) => (i % 4 === c ? sum + v / 16 : sum), 0));
  };
  const stage = new THREE.Scene();
  stage.environment = scene.environment;
  stage.environmentIntensity = scene.environmentIntensity;
  stage.environmentRotation.copy(scene.environmentRotation);
  const white = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.MeshPhysicalMaterial({ roughness: 1, specularIntensity: 0 }));
  white.rotation.x = -Math.PI / 2;
  stage.add(white);
  const above = new THREE.OrthographicCamera(-0.5, 0.5, 0.5, -0.5, 0.1, 2);
  above.position.y = 1;
  above.up.set(0, 0, -1);
  above.lookAt(0, 0, 0);
  const sky = drawn(stage, above);
  if (!behind) {
    stage.remove(white);
    stage.background = scene.background;
    stage.backgroundIntensity = scene.backgroundIntensity;
    stage.backgroundRotation.copy(scene.backgroundRotation);
    const down = new THREE.PerspectiveCamera(100, 1, 0.1, 2);
    down.up.set(0, 0, -1);
    down.lookAt(0, -1, 0);
    behind = drawn(stage, down);
  }
  white.geometry.dispose();
  white.material.dispose();
  target.dispose();
  const sun = light ? light.color.map((c) => (c * light.intensity * Math.max(0, light.direction[1])) / Math.PI) : [0, 0, 0];
  const color = behind.map((b, c) => Math.min(1, b / Math.max(sun[c] + sky[c], 1e-6)));
  const seen = ([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return {
    color,
    glow: behind.map((b, c) => Math.max(0, b - color[c] * (sun[c] + sky[c]))),
    shade: Math.min(1, seen(color.map((v, c) => v * sun[c])) / Math.max(seen(behind), 1e-6))
  };
}

/**
 * The most pixels of the path tracer's picture, and of the light in it while it stands (a frame costs what its
 * light's pixels do: 0.1 s for a million on an M2 Max, 0.9 s for four, most of it the denoiser's, which works in
 * tiles from there); the samples a pixel gets, after which it draws no more; and while the view moves, how many
 * of the page's pixels each way (a Retina screen has two to each) one of the light's may be at most, and the time
 * a frame may take, in ms: its light is of fewer pixels where a frame takes longer, down to that, and from there
 * the frames are fewer
 */
const TRACED_PIXELS = 4_200_000;
const TRACED_LIGHT = 1_300_000;
const TRACED_SAMPLES = 64;
const TRACED_COARSEST = 3;
const TRACED_FRAME_MS = 33;

/**
 * The path tracer's picture over the view (orbit(), the style 'traced'), from its module and the denoiser's as the
 * app tells them ({ source, denoiser }: the site's files are fixed when the page is made, before the style is
 * chosen). On a canvas of its own over the view's, which takes no press: draw() is told the scene, the camera and
 * the look at each frame of the view, and gives whether it will draw them; they are drawn as a live picture (src/lib/
 * pathtracer/live.ts), a pixel for each of the screen's up to TRACED_PIXELS: of what was told last, as soon as the
 * frame before is done (a view it cannot keep up with is shown in fewer frames, each of the view as it is then), and
 * of a view that stands sample by sample up to TRACED_SAMPLES, after which nothing runs. shown(): whether a picture
 * of it is on the screen (from its first frame; not while one of another size is on its way); hide() takes it away
 * and ends the drawing; still() gives the scene through a camera as a picture of any size (linear light, as trace()
 * gives), between the frames. Once it fails (the GPU lost, which `say` tells the app; a scene too large) it draws no
 * more, and `gone` is called for three.js to draw.
 */
async function tracedOver({ source, denoiser }, say, gone) {
  const moduleOf = (file) => import(URL.createObjectURL(file instanceof Blob ? file : new Blob([file], { type: 'text/javascript' })));
  const [tracer, noise] = await Promise.all([moduleOf(source), moduleOf(denoiser)]);
  const canvas = document.createElement('canvas');
  canvas.setAttribute('aria-hidden', 'true');
  canvas.style.cssText = 'position:absolute;pointer-events:none;opacity:0';
  const renderer = await tracer.Renderer.create(canvas);
  const denoise = noise.denoiserLive(renderer.device);
  const denoiseStill = noise.denoiserOn(renderer.device);
  document.body.append(canvas);
  const look = { exposure: 1, neutral: true };
  let picture;
  // What is to be drawn: what was told last, until a view that stands has its samples
  let wanted = null;
  const stills = [];
  let drawing = false;
  let failed = false;
  const hide = () => {
    wanted = null;
    canvas.style.transition = 'none';
    canvas.style.opacity = '0';
  };
  const frame = async (mine) => {
    const { scene, camera, place, look: asked } = mine;
    const scale = Math.min(devicePixelRatio || 1, Math.sqrt(TRACED_PIXELS / (place.width * place.height)));
    const [width, height] = [Math.max(16, Math.round(place.width * scale)), Math.max(16, Math.round(place.height * scale))];
    if (!picture || canvas.width !== width || canvas.height !== height) {
      // (a canvas of another size is empty: three.js draws until the first frame of that size)
      canvas.style.transition = 'none';
      canvas.style.opacity = '0';
      gone();
      picture?.close();
      picture = undefined;
      [canvas.width, canvas.height] = [width, height];
      // A picture of more pixels than its light is drawn at has its own edges and patterns, and the light of every
      // `step` pixels each way (not a whole number: a window a little larger than its light keeps all of it) while it
      // stands. While it moves the light is of fewer pixels, as few as keep a frame in its time: the fewest at first.
      const step = Math.sqrt((width * height) / TRACED_LIGHT);
      const coarsest = TRACED_COARSEST * Math.max(1, scale);
      const steps = [];
      for (let s = Math.max(2, step); s < coarsest; s *= 2) steps.push(s);
      picture = await tracer.live(renderer, { width, height, samples: 1, bounces: 8 }, denoise, look, 'live', { steps: [...(step > 1 ? [step] : []), ...steps.filter((s) => s > step), coarsest], ...(step > 1 ? { standing: step } : {}), first: coarsest, target: TRACED_FRAME_MS });
    }
    // (the look goes by name: the picture reads it at each frame)
    delete look.tone;
    Object.assign(look, asked);
    Object.assign(canvas.style, { left: `${place.left}px`, top: `${place.top}px`, width: `${place.width}px`, height: `${place.height}px` });
    const samples = await picture.frame(scene, tracer.extractCamera(camera));
    // (taken away meanwhile: what was drawn is not shown)
    if (!wanted) return;
    canvas.dataset.samples = samples;
    if (canvas.style.opacity === '0') {
      canvas.style.transition = matchMedia('(prefers-reduced-motion: reduce)').matches ? 'none' : 'opacity 200ms';
      canvas.style.opacity = '1';
    }
    if (wanted === mine && samples >= TRACED_SAMPLES) wanted = null;
    // (a frame of a view that stands is a part of a sample's work: one at each turn of the screen leaves the page its
    // time; one that moved goes on to the next at once)
    if (samples) await new Promise(requestAnimationFrame);
  };
  const draw = async () => {
    if (drawing) return;
    drawing = true;
    try {
      while (!failed && (wanted || stills.length)) {
        const still = stills.shift();
        if (!still) await frame(wanted);
        else
          await tracer.renderShot(renderer, still.scene, tracer.extractCamera(still.camera), { width: still.width, height: still.height, samples: TRACED_SAMPLES, bounces: 8 }, { denoise: denoiseStill }).then(
            (shot) => still.done(shot.pixels),
            (e) => {
              still.failed(e);
              throw e;
            }
          );
      }
    } catch (e) {
      failed = true;
      hide();
      console.error(message(e));
      if (e?.name === 'GpuLost') say({ type: 'lost', lost: message(e) });
      renderer.destroy();
      gone();
    } finally {
      drawing = false;
      for (const still of stills.splice(0)) still.failed(new Error('the path tracer draws no more'));
    }
  };
  return {
    sceneOf: (root, sunAngle) => tracedSceneOf(tracer, root, sunAngle),
    draw(asked) {
      if (failed) return false;
      wanted = asked;
      void draw();
      return true;
    },
    hide,
    shown: () => canvas.style.opacity === '1',
    still: (scene, camera, width, height) =>
      new Promise((done, failed) => {
        stills.push({ scene, camera, width, height, done, failed });
        void draw();
      })
  };
}

/**
 * What the path tracer (its module) draws a scene's shots with: its renderer on a device of its own (close() lets go
 * of it), the scene as it takes it (sunAngle: the angle its sun's disc spans, in radians; sceneNow(sunAngle): as it
 * is posed now), and what takes the noise out of its pictures (the site's denoiser.js, sandbox/denoiser.ts, loaded at
 * the first picture), for a shot and for a film's frames; the WebGL2 one (its module has a GlRenderer) for a shot
 * only, its noise taken out by itself; or { why } it draws none
 */
async function tracerOf(tracer, scene, sunAngle) {
  const sceneNow = (sunAngle) => tracedSceneOf(tracer, scene, sunAngle);
  let close;
  try {
    if (tracer.GlRenderer) {
      const renderer = tracer.GlRenderer.create(document.createElement('canvas'));
      close = () => renderer.close();
      return { renderer, close, shot: tracer.renderShot, scene: sceneNow(sunAngle), sceneNow, cameraOf: tracer.extractCamera };
    }
    const renderer = await tracer.Renderer.create();
    close = () => renderer.destroy();
    const { device } = renderer;
    let denoiser;
    const denoise = (noisy) => (denoiser ??= import('./denoiser.js').then((m) => m.denoiserOn(device))).then((run) => run(noisy));
    return { renderer, close, shot: tracer.renderShot, film: tracer.film, denoise, scene: sceneNow(sunAngle), sceneNow, cameraOf: tracer.extractCamera };
  } catch (e) {
    close?.();
    return { why: message(e) };
  }
}

/**
 * The scene through a camera by the path tracer (t: tracerOf's), width × height px, with o.samples samples for each
 * pixel at most and o.bounces bounces: { pixels (linear light, r, g, b, 1, rows from the top), samples, of }, or
 * { why } it drew nothing (the scene is larger than the device's memory, its time allowed no sample or, on WebGL2,
 * too few to look at, the GPU was lost: the tracer draws no more then); leftOut: what of the scene the WebGL2 one
 * left out. Its samples end when its share of the time is over: of what is left until
 * time.until by time.clock once its first sample is there (the first shot's makes the scene ready and builds the
 * shaders), one part in time.shots, the shots still to draw
 */
async function trace(t, camera, o, width, height, time) {
  if (t.why) return t;
  if (!camera.isPerspectiveCamera) return { why: 'the path tracer has no orthographic camera' };
  try {
    return await t.shot(t.renderer, t.scene, t.cameraOf(camera), { width, height, samples: o.samples || 64, bounces: Math.max(1, Math.round(o.bounces || 12)) }, { time, denoise: t.denoise, exposure: o.look?.exposure ?? 1 });
  } catch (e) {
    t.close();
    t.why = said(e);
    return t;
  }
}

/**
 * three.js's renderer for pictures of that size, which gives none that is blank: a WebGL context goes with the GPU, and
 * what is read of it then is empty
 */
function canvasOf(width, height) {
  const make = () => {
    let renderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    } catch (e) {
      throw new Error('the browser gave nothing to draw with: ' + message(e) + (lost ? ' ' + lost : ''));
    }
    renderer.setPixelRatio(1);
    renderer.setSize(width, height);
    return renderer;
  };
  /** Whether a picture is there: every one is opaque */
  const drawn = (renderer) => {
    const gl = renderer.getContext();
    const pixel = new Uint8Array(4);
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
    return pixel[3] === 255;
  };
  let renderer = make();
  return {
    get renderer() {
      return renderer;
    },
    /** What `take` makes of the canvas once `draw` drew on it, in another context where this one was lost */
    of(draw, take) {
      for (let last = false; ; last = true) {
        draw(renderer);
        const taken = take(renderer.domElement);
        if (drawn(renderer)) return taken;
        taken.close?.();
        const { toneMapping, toneMappingExposure } = renderer;
        release(renderer);
        if (last) throw new Error('the browser lost the picture as it was drawn' + (lost ? ': ' + lost : ''));
        renderer = Object.assign(make(), { toneMapping, toneMappingExposure });
      }
    },
    close: () => release(renderer)
  };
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

/**
 * The scene as its shots are drawn, lit and finished as the editor's preview has it, with three.js's renderer and the
 * path tracer (t: tracerOf's; canvas: canvasOf's), and its cameras called in `shots` (undefined: its first), which take the picture's shape;
 * or { error }
 */
async function sceneOf(o, shots) {
  // What the path tracer needs of a model that three.js's loader leaves out goes with it into the loader
  const tracer = o.tracer === 'webgl2' || (o.tracer && navigator.gpu) ? await import('./pathtracer.js') : null;
  // What plays the scene as the editor does, with the scene as the app read it (src/lib/scene/play.ts): given for a
  // video, and for a lens that blurs
  const play = o.state ? { ...(await import('./play.js')), state: await (await fetch('/' + o.state)).json() } : null;
  const gltf = await loadModel(o.model, [], [...(tracer ? [tracer.diffuseTransmission, tracer.scatter] : []), ...(play ? [play.mainSceneAlone] : [])]);
  const all = gltf.cameras || [];
  const cameras = shots.map((name) => (name === undefined ? all[0] : all.find((c) => nameOf(c) === name)));
  const missing = cameras.indexOf(undefined);
  if (missing >= 0) {
    const called = names(all);
    return { error: (shots[missing] === undefined ? 'the scene has no camera' : 'the scene has no camera called ' + shots[missing]) + (called ? ': its cameras are ' + called : '') };
  }
  const width = Math.max(16, Math.min(2048, Math.round(o.width || 1280)));
  const height = Math.max(16, Math.min(2048, Math.round(o.height || 960)));
  lost = o.lost;
  const canvas = canvasOf(width, height);
  const scene = new THREE.Scene();
  // The environment's picture is one of the site's files
  let room = o.sky ? skyTexture(new (o.sky.half ? Uint16Array : Float32Array)(await (await fetch('/' + o.sky.file)).arrayBuffer()), o.sky.width, o.sky.height) : null;
  finish(canvas.renderer, scene, o.look, room);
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
  for (const camera of cameras)
    if (camera.isPerspectiveCamera) {
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
    }
  play?.lens(gltf, play.state);
  const t = tracer ? await tracerOf(tracer, scene, o.sunAngle) : { why: lost ?? o.slow ?? 'this browser has no WebGPU, which the path tracer needs' };
  const close = () => {
    if (!t.why) t.close();
    room?.dispose();
    canvas.close();
  };
  /** What puts the scene at a time of the animation (clip: the clip played, else all) */
  const playing = (clip) => {
    const at = play.player(gltf, scene, play.state, clip);
    return (time) => {
      const { moved, look, sky, sunAngle } = at(time);
      if (sky) {
        room?.dispose();
        room = skyTexture(sky.data, sky.width, sky.height);
      }
      finish(canvas.renderer, scene, look, room);
      // A scene is made ready anew for each that is another: while only the camera moves, it stays the one it was
      if (moved && !t.why) t.scene = t.sceneNow(sunAngle);
    };
  };
  return { gltf, cameras, width, height, canvas, scene, t, playing, close };
}

async function shot(o) {
  const s = await sceneOf(o, o.shots ?? [undefined]);
  if (s.error) return s;
  const { gltf, cameras, width, height, canvas, scene, t } = s;
  const clock = (await import('./clock.js')).awakeClock();
  const until = Number(await nbl.files.read('left')) + clock.now();
  const shots = [];
  for (const [i, camera] of cameras.entries()) {
    const traced = await trace(t, camera, o, width, height, { clock, until, shots: cameras.length - i });
    const { image, burnt } = canvas.of(
      (renderer) => (traced.pixels ? show(renderer, traced.pixels, width, height) : renderer.render(scene, camera)),
      (element) => ({ image: element.toDataURL('image/png'), burnt: burntOf(element) })
    );
    const past = framing(gltf.scene, camera);
    const stops = burnt && traced.pixels ? stopsFor(traced.pixels, o.look?.exposure ?? 1) : null;
    // (a white scene well exposed is nearly all white too: where the light is known, it says which it is)
    const missed = burnt && (stops === null || (burnt === 'out' ? stops <= -2 : stops >= 2));
    shots.push({ image, ...(past ? { past } : {}), ...(missed ? { burnt, ...(stops ? { stops } : {}) } : {}), ...(traced.pixels ? { samples: traced.samples, of: traced.of, ...(traced.leftOut ? { webgl2: traced.leftOut } : {}) } : { rasterized: traced.why }) });
  }
  clock.stop();
  s.close();
  return { shots, lost, ...(slow ? { slow } : {}) };
}

/** 'out' where nearly the whole of a picture drawn is white or next to it, 'black' where nearly all of it is black, else null */
function burntOf(element) {
  const small = Object.assign(document.createElement('canvas'), { width: 64, height: 64 });
  const c = small.getContext('2d', { willReadFrequently: true });
  c.drawImage(element, 0, 0, 64, 64);
  const { data } = c.getImageData(0, 0, 64, 64);
  let out = 0;
  let black = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (Math.min(data[i], data[i + 1], data[i + 2]) >= 235) out++;
    else if (Math.max(data[i], data[i + 1], data[i + 2]) <= 5) black++;
  }
  const nearlyAll = 0.9 * 64 * 64;
  return out >= nearlyAll ? 'out' : black >= nearlyAll ? 'black' : null;
}

/**
 * The stops of exposure, to a half, that would bring the middle of a traced picture's light (linear r, g, b, a for
 * each pixel, shown times `exposure`) to a picture's middle: below 0 for less light. null where it holds no light
 */
function stopsFor(pixels, exposure) {
  let sum = 0;
  let n = 0;
  const step = 4 * Math.max(1, Math.floor(pixels.length / 4 / 4096));
  for (let i = 0; i < pixels.length; i += step) {
    const light = 0.2126 * pixels[i] + 0.7152 * pixels[i + 1] + 0.0722 * pixels[i + 2];
    if (light > 0) {
      sum += Math.log2(light);
      n++;
    }
  }
  const stops = n ? Math.round(2 * (Math.log2(0.16 / exposure) - sum / n)) / 2 : NaN;
  return Number.isFinite(stops) ? stops : null;
}

const base64 = (bytes) => btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(''));

async function video(o) {
  const s = await sceneOf(o, [o.shot]);
  if (s.error) return s;
  const { width, height, canvas, scene, t } = s;
  const [camera] = s.cameras;
  const play = s.playing(o.clip);
  const frames = [];
  const data = [];
  let config;
  let failed;
  const encoder = new VideoEncoder({
    output: (chunk, meta) => {
      const bytes = new Uint8Array(chunk.byteLength);
      chunk.copyTo(bytes);
      data.push(bytes);
      frames.push([bytes.length, Math.round((chunk.timestamp * o.fps) / 1e6), chunk.type === 'key']);
      if (meta?.decoderConfig) config = meta.decoderConfig;
    },
    error: (e) => (failed = e)
  });
  encoder.configure({ codec: o.codec, width, height, framerate: o.fps, bitrate: o.bitrate, avc: { format: 'avc' } });
  const count = o.to - o.from + 1;
  // A picture to start decoding at every two seconds, for a player to go to
  const keys = Math.max(1, Math.round(o.fps * 2));
  let poster;
  let shown = 0;
  /** Each frame's exposure: the path tracer gives a frame when those after it are posed already */
  const exposures = [];
  /** What `draw` draws is the film's next picture */
  const take = async (draw) => {
    const picture = canvas.of(draw, (element) => {
      if (!shown) poster = element.toDataURL('image/webp', 0.8);
      return new VideoFrame(element, { timestamp: Math.round((shown * 1e6) / o.fps), duration: Math.round(1e6 / o.fps) });
    });
    encoder.encode(picture, { keyFrame: shown % keys === 0 });
    picture.close();
    shown++;
    while (encoder.encodeQueueSize > 4 && !failed) await new Promise((r) => encoder.addEventListener('dequeue', r, { once: true }));
    if (failed) throw failed;
  };
  const traced = async (pictures) => {
    for (const pixels of pictures)
      await take((renderer) => {
        renderer.toneMappingExposure = exposures[shown];
        show(renderer, pixels, width, height);
      });
  };
  if (!t.why && !camera.isPerspectiveCamera) t.why = 'the path tracer has no orthographic camera';
  // The path tracer's frames come as a film (a frame is finished with those after it), or none of them does
  let film;
  for (let i = 0; i < count; i++) {
    play((o.from + i) / o.fps);
    exposures.push(canvas.renderer.toneMappingExposure);
    if (!t.why) {
      try {
        film ??= await t.film(t.renderer, { width, height, samples: o.samples || 64, bounces: Math.max(1, Math.round(o.bounces || 12)) }, t.denoise);
        await traced(await film.add(t.scene, t.cameraOf(camera)));
      } catch (e) {
        t.close();
        // Drawn one way from the first frame to the last
        if (i) throw e;
        t.why = said(e);
      }
    }
    if (t.why) await take((renderer) => renderer.render(scene, camera));
    await nbl.files.write('frame', String(i + 1));
  }
  if (!t.why) {
    await traced(await film.end());
    film.close();
  }
  await encoder.flush();
  encoder.close();
  const { colorSpace } = config;
  await nbl.files.write('video.json', JSON.stringify({ frames, description: base64(new Uint8Array(config.description)), ...(colorSpace ? { color: colorSpace } : {}), poster, ...(t.why ? { rasterized: t.why } : {}), lost }));
  s.close();
  return new Blob(data);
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
  const make = { views, shot, video }[o.mode];
  if (make)
    window.view3dResult = make(o).then(
      (r) => (r instanceof Blob ? r : JSON.stringify(r)),
      (e) => JSON.stringify({ error: said(e), lost })
    );
  else void orbit(o);
}
