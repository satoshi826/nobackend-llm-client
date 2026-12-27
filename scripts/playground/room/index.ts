// The room as one three.js scene, and how it follows a state. For three.js a lamp is a point that shines inside a thing
// that glows, and a long light only a strip that glows. For the path tracer only what glows shines, and cloth before a
// lamp lets its light through (../ways/way.ts, Light).
import { Color, DataTexture, DirectionalLight, EquirectangularReflectionMapping, FloatType, LinearFilter, LinearSRGBColorSpace, Mesh, MeshStandardMaterial, PointLight, RepeatWrapping, RGBAFormat, Scene, SphereGeometry } from 'three';
import type { Triple } from '../numbers.ts';
import { type Sky, skyOnWindow, skyPicture, sunLight, sunWay, townLights } from '../sky.ts';
import { exposureFor, type Lamp, LAMPS, type State } from '../state.ts';
import type { Light, World } from '../ways/way.ts';
import { createKit } from './kit.ts';
import { materials } from './materials.ts';
import { turned } from './shapes.ts';
import { furnish, LAMP, LANTERN, STRIP_NAMES, STRIPS } from './things.ts';

export const BALL_RADIUS = 0.075;
const LANTERN_RADIUS = 0.215;
const BULB_RADIUS = 0.028;
/** The lamps at their full: their light in lumens by three.js's count (a candela is one for each of 4 pi), and their colours (linear) */
const POWER: Record<Lamp, { flux: number; color: Triple }> = {
  ceiling: { flux: 42, color: [1, 0.72, 0.42] },
  lamp: { flux: 26, color: [1, 0.62, 0.3] },
  cove: { flux: 36, color: [1, 0.68, 0.36] },
  sofa: { flux: 16, color: [1, 0.55, 0.22] },
  shelf: { flux: 9, color: [1, 0.76, 0.5] },
  passage: { flux: 22, color: [0.3, 0.6, 1] }
};
const fluxOf = ({ lights }: State, name: Lamp): number => (lights[name].on ? POWER[name].flux * lights[name].level : 0);
/** What a leaf leaves of the light that goes through it */
const LEAF_THROUGH: Triple = [0.36, 0.5, 0.1];
/** The share of the light on the lamp's shade that leaves it on the other side */
const SHADE_THROUGH = 0.42;
/** The time the sun has to stand before the whole sky is painted, in ms */
const STILL_MS = 200;

export function createRoom(light: Light): World<State> {
  const m = materials();
  const scene = new Scene();
  const kit = createKit();
  furnish(kit, m);
  for (const mesh of kit.meshes()) scene.add(mesh);

  // The sky as a picture, and a smaller one for while the sun moves: painting it and what a renderer makes of it
  // (the path tracer's table, three.js's lighting) take a quarter of the time
  const skyOf = (width: number): { sky: Sky; picture: DataTexture } => {
    const sky: Sky = { width, height: width / 2, data: new Float32Array(width * (width / 2) * 4) };
    const picture = new DataTexture(sky.data, sky.width, sky.height, RGBAFormat, FloatType, EquirectangularReflectionMapping);
    picture.colorSpace = LinearSRGBColorSpace;
    picture.wrapS = RepeatWrapping;
    picture.magFilter = picture.minFilter = LinearFilter;
    return { sky, picture };
  };
  const [whole, moving] = [skyOf(1024), skyOf(512)];
  /** The sun's place the whole sky is still to be painted for, and when it last moved (ms) */
  let coarse: { azimuth: number; height: number; at: number } | null = null;
  const paint = ({ sky, picture }: typeof whole, azimuth: number, height: number): void => {
    skyPicture(azimuth, height, sky);
    onWindow = skyOnWindow(sky);
    townLights(height, sky);
    picture.needsUpdate = true;
    // (three.js's own mark for a picture whose lighting is to be made anew)
    picture.needsPMREMUpdate = true;
    scene.environment = scene.background = picture;
  };

  const middle: Triple = [-0.3, 1.4, -1.3];
  const sun = new DirectionalLight(0xffffff, 1);
  sun.target.position.set(...middle);
  sun.castShadow = true;
  Object.assign(sun.shadow.camera, { left: -6.6, right: 6.6, top: 5.2, bottom: -5.2, near: 0.5, far: 22 });
  sun.shadow.mapSize.set(4096, 4096);
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.012;
  scene.add(sun, sun.target);

  /** A lamp's point, with what glows round it: that is a child of the light, and goes where the light goes */
  const bulb = (at: Triple, glowing: Mesh, radius: number): PointLight => {
    const point = new PointLight(0xffffff, 0);
    point.position.set(...at);
    point.castShadow = true;
    point.shadow.mapSize.set(1024, 1024);
    point.shadow.camera.near = radius * 1.05;
    point.shadow.camera.far = 12;
    point.shadow.bias = -0.0006;
    point.shadow.normalBias = 0.01;
    point.add(glowing);
    scene.add(point);
    return point;
  };
  const round = Array.from({ length: 33 }, (_, i): [number, number] => {
    // The lantern: a globe a little flat, open at its two ends
    const angle = (-0.44 + (i / 32) * 0.88) * Math.PI;
    return [Math.cos(angle) * LANTERN_RADIUS, Math.sin(angle) * LANTERN_RADIUS * 0.93];
  });
  const paper = turned(round, 64);
  // (its picture goes round once and up once)
  const uv = paper.getAttribute('uv');
  const position = paper.getAttribute('position');
  for (let i = 0; i < uv.count; i++) uv.setXY(i, Math.atan2(position.getX(i), position.getZ(i)) / Math.PI / 2, position.getY(i) / LANTERN_RADIUS / 2 + 0.5);
  const lantern = bulb(LANTERN, new Mesh(paper, m.lantern), LANTERN_RADIUS);
  const floorLamp = bulb(LAMP, new Mesh(new SphereGeometry(BULB_RADIUS, 16, 10), m.bulb), BULB_RADIUS);
  const ball = new Mesh(new SphereGeometry(BALL_RADIUS, 24, 14), m.ball);
  ball.name = 'ball';
  const held = bulb([0, 1, 0], ball, BALL_RADIUS);
  scene.updateMatrixWorld(true);

  /** What a ball of a radius that shines like `power` candela gives off for each unit of its surface */
  const glowOf = (power: number, radius: number): number => power / (Math.PI * radius * radius);
  const glow = (material: MeshStandardMaterial, color: Triple | Color, strength: number): void => {
    if (color instanceof Color) material.emissive.copy(color);
    else material.emissive.setRGB(...color);
    material.emissiveIntensity = strength;
  };
  const versions = { sun: 0, lamps: 0, places: 0 };
  let told = { sun: '', lamps: '', ball: '' };
  let onWindow: Triple = [0, 0, 0];
  const hue = new Color();
  return {
    scene,
    sun,
    movers: [ball],
    versions,
    follow(state) {
      const now = { sun: JSON.stringify(state.sun), lamps: JSON.stringify([state.lights, state.ball.color, state.ball.power]), ball: state.ball.position.join(' ') };
      const was = told;
      told = now;
      if (now.sun === was.sun && coarse && performance.now() - coarse.at > STILL_MS) {
        versions.sun++;
        paint(whole, coarse.azimuth, coarse.height);
        coarse = null;
      }
      if (now.sun !== was.sun) {
        versions.sun++;
        const { azimuth, height } = state.sun;
        // The first sky is the whole one; one that follows another within a moment is the sun moving
        if (was.sun === '') paint(whole, azimuth, height);
        else {
          paint(moving, azimuth, height);
          coarse = { azimuth, height, at: performance.now() };
        }
        const strength = sunLight(height);
        const most = Math.max(...strength, 1e-6);
        sun.color.setRGB(strength[0] / most, strength[1] / most, strength[2] / most);
        sun.intensity = strength[0] + strength[1] + strength[2] < 1e-4 ? 0 : most;
        const way = sunWay(azimuth, Math.max(height, 0.2));
        sun.position.set(middle[0] + way[0] * 11, middle[1] + way[1] * 11, middle[2] + way[2] * 11);
        sun.updateMatrixWorld(true);
      }
      if (now.lamps !== was.lamps) {
        versions.lamps++;
        const points = light === 'lamps';
        const flux = (name: Lamp): number => fluxOf(state, name);
        lantern.color.setRGB(...POWER.ceiling.color);
        lantern.intensity = points ? flux('ceiling') / (4 * Math.PI) : 0;
        glow(m.lantern, POWER.ceiling.color, glowOf(flux('ceiling') / (4 * Math.PI), LANTERN_RADIUS));
        const { color } = POWER.lamp;
        const candela = flux('lamp') / (4 * Math.PI);
        floorLamp.color.setRGB(...color);
        floorLamp.intensity = points ? candela : 0;
        glow(m.bulb, color, glowOf(candela, BULB_RADIUS));
        // The shade: what falls on it at its middle, the share that comes through, spread every way
        glow(m.shade, [color[0], color[1] * 0.93, color[2] * 0.8], points ? ((candela / 0.17 ** 2) * SHADE_THROUGH * 0.85) / Math.PI : 0);
        for (const name of STRIP_NAMES) {
          const list = STRIPS[name];
          const area = list.reduce((sum, { along, across }) => sum + 4 * Math.hypot(...along) * Math.hypot(...across), 0);
          glow(m.strips[name], POWER[name].color, flux(name) / (Math.PI * area));
        }
        // Cloth and leaves let light through in the path tracer; three.js's material knows nothing of it
        const through = (material: MeshStandardMaterial, share: number, tint?: Triple): void => void Object.assign(material.userData, { diffuseTransmission: points ? 0 : share, ...(tint ? { diffuseTransmissionColor: tint } : {}) });
        through(m.shade, SHADE_THROUGH / 0.85);
        through(m.curtain, 0.4);
        through(m.leaf, 0.2, LEAF_THROUGH);
        through(m.outside, 0.25, LEAF_THROUGH);
        hue.set(state.ball.color);
        // As bright whatever the colour, as far as a colour can be
        const bright = 0.2126 * hue.r + 0.7152 * hue.g + 0.0722 * hue.b;
        const power = (state.ball.power * 0.5) / Math.max(bright, 0.12);
        held.color.copy(hue);
        held.intensity = points ? power : 0;
        glow(m.ball, hue, glowOf(power, BALL_RADIUS));
      }
      if (now.ball !== was.ball) {
        versions.places++;
        held.position.set(...state.ball.position);
        held.updateMatrixWorld(true);
      }
    },
    exposure(state) {
      // The mean light in a closed room: what comes in, over what its walls take at each turn (Ulbricht's sphere)
      const bright = ([r, g, b]: Triple): number => 0.2126 * r + 0.7152 * g + 0.0722 * b;
      const way = sunWay(state.sun.azimuth, state.sun.height);
      const [area, taken] = [12 * 0.8, 270 * 0.5];
      const lamps = LAMPS.reduce((sum, name) => sum + fluxOf(state, name) * bright(POWER[name].color) * (name === 'lamp' ? 0.7 : 1), 0) + state.ball.power * 0.5 * 4 * Math.PI;
      const comes = area * (bright(onWindow) + bright(sunLight(state.sun.height)) * Math.max(0, -way[0]) * 0.8) + lamps;
      const mean = (comes * 0.5) / (Math.PI * taken);
      return exposureFor(state.exposure, mean);
    }
  };
}
