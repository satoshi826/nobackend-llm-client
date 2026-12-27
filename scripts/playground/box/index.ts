// A Cornell box to walk about in: coloured walls, and in it things of several materials and lights, all of which can
// be moved. As the dusk room (../room/index.ts) it is made for each renderer by how that knows light.
import { BoxGeometry, Color, DoubleSide, Mesh, MeshPhysicalMaterial, MeshStandardMaterial, PlaneGeometry, PointLight, Scene, SphereGeometry, TorusGeometry } from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { radians, type Triple } from '../numbers.ts';
import { exposureFor } from '../state.ts';
import type { Light, World } from '../ways/way.ts';
import { BOX, type BoxState, LIGHT_NAMES, type LightName, LIGHTS, type Name, THING_NAMES, type ThingName, THINGS } from './state.ts';

const matt = (color: number, roughness: number, metalness = 0): MeshStandardMaterial => new MeshStandardMaterial({ color, roughness, metalness });
const glossy = (color: number): MeshStandardMaterial => new MeshPhysicalMaterial({ color, roughness: 0.35, clearcoat: 1, clearcoatRoughness: 0.03 });
const glass = (color: number, thickness: number): MeshStandardMaterial => new MeshPhysicalMaterial({ color: 0xffffff, roughness: 0, transmission: 1, ior: 1.5, thickness, attenuationColor: color, attenuationDistance: color === 0xffffff ? Infinity : 0.3 });
const ball = ([radius]: Triple): SphereGeometry => new SphereGeometry(radius, 64, 40);
const block = ([x, y, z]: Triple, round = 0.02): BoxGeometry => new RoundedBoxGeometry(x * 2, y * 2, z * 2, 3, round);

const MADE: Record<ThingName, { shape: (half: Triple) => Mesh['geometry']; material: () => MeshStandardMaterial }> = {
  tall: { shape: (half) => block(half, 0.012), material: () => matt(0xe8e4dc, 0.9) },
  screen: { shape: (half) => block(half, 0.012), material: () => matt(0xe0b04a, 0.85) },
  chrome: { shape: ball, material: () => matt(0xf2f2f0, 0.02, 1) },
  gold: { shape: block, material: () => matt(0xe0a848, 0.36, 1) },
  cream: { shape: ball, material: () => matt(0xece2d0, 0.95) },
  glass: { shape: ball, material: () => glass(0xffffff, 0.8) },
  blue: { shape: ball, material: () => glossy(0x1c3fa8) },
  amber: { shape: block, material: () => glass(0xe8862a, 0.48) },
  ring: { shape: ([radius, , tube]) => new TorusGeometry(radius - tube, tube, 28, 80), material: () => matt(0xd07a52, 0.2, 1) },
  steel: { shape: ball, material: () => matt(0xb9bcc0, 0.5, 1) },
  green: { shape: block, material: () => glossy(0x2f7d52) }
};

export function createBox(light: Light): World<BoxState> {
  const scene = new Scene();
  scene.background = new Color(0x000000);
  const [wide, deep] = [BOX.right - BOX.left, BOX.front - BOX.back];
  const wall = (width: number, height: number, color: number, at: Triple, turn: Triple): void => {
    const mesh = new Mesh(new PlaneGeometry(width, height), matt(color, 0.92));
    mesh.material.side = DoubleSide;
    mesh.position.set(...at);
    mesh.rotation.set(...turn);
    mesh.receiveShadow = true;
    scene.add(mesh);
  };
  const quarter = Math.PI / 2;
  wall(wide, deep, 0xd9d4ca, [0, 0, 0], [-quarter, 0, 0]);
  wall(wide, deep, 0xe8e4dc, [0, BOX.high, 0], [quarter, 0, 0]);
  wall(wide, BOX.high, 0xe8e4dc, [0, BOX.high / 2, BOX.back], [0, 0, 0]);
  wall(wide, BOX.high, 0xe8e4dc, [0, BOX.high / 2, BOX.front], [0, 2 * quarter, 0]);
  wall(deep, BOX.high, 0xb5261c, [BOX.left, BOX.high / 2, 0], [0, quarter, 0]);
  wall(deep, BOX.high, 0x2f8a3c, [BOX.right, BOX.high / 2, 0], [0, -quarter, 0]);

  const things = THING_NAMES.map((name) => {
    const { half, yaw } = THINGS[name];
    const { shape, material } = MADE[name];
    const mesh = new Mesh(shape(half), material());
    mesh.name = name;
    mesh.rotation.y = radians(yaw);
    // (a shadow map knows no light through glass)
    mesh.castShadow = !(mesh.material instanceof MeshPhysicalMaterial && mesh.material.transmission > 0);
    mesh.receiveShadow = true;
    scene.add(mesh);
    return mesh;
  });

  interface Lit {
    name: LightName;
    mesh: Mesh<Mesh['geometry'], MeshStandardMaterial>;
    /** What is moved: the point light that has the mesh for a child, or the mesh itself */
    root: PointLight | Mesh;
    /** What shines beside its glow */
    point: PointLight | null;
    /** Its surface that shines */
    area: number;
  }
  const lights = LIGHT_NAMES.map((name): Lit => {
    const { half } = LIGHTS[name];
    const [x, y, z] = half;
    const material = new MeshStandardMaterial({ color: 0x000000, roughness: 1 });
    const mesh = new Mesh(name === 'panel' || name === 'cube' ? new BoxGeometry(x * 2, y * 2, z * 2) : new SphereGeometry(x, 32, 20), material);
    mesh.name = name;
    if (name === 'panel') {
      // Flat: it only glows
      scene.add(mesh);
      return { name, mesh, root: mesh, point: null, area: 8 * (x * z + x * y + y * z) };
    }
    const point = new PointLight(0xffffff, 0);
    point.castShadow = true;
    point.shadow.mapSize.set(1024, 1024);
    Object.assign(point.shadow.camera, { near: x * (name === 'cube' ? 1.75 : 1.05), far: 12 });
    point.shadow.bias = -0.0008;
    point.shadow.normalBias = 0.012;
    point.add(mesh);
    scene.add(point);
    return { name, mesh, root: point, point: light === 'glow' ? null : point, area: name === 'cube' ? 24 * x * x : 4 * Math.PI * x * x };
  });
  const roots = new Map<Name, Mesh | PointLight>([...THING_NAMES.map((name, i): [Name, Mesh] => {
    const mesh = things[i];
    if (!mesh) throw new Error(`No ${name}`);
    return [name, mesh];
  }), ...lights.map(({ name, root }): [Name, Mesh | PointLight] => [name, root])]);

  const versions = { sun: 0, lamps: 0, places: 0 };
  let told = { lamps: '', places: '' };
  const color = new Color();
  /** What makes a colour as bright as white, as far as it can be, and its light in lumens */
  const fluxOf = (state: BoxState, name: LightName): number => (state.lights[name].on ? LIGHTS[name].flux * state.lights[name].level : 0);
  const brightness = (of: Color): number => Math.max(0.2126 * of.r + 0.7152 * of.g + 0.0722 * of.b, 0.15);
  return {
    scene,
    movers: [...things, ...lights.map(({ mesh }) => mesh)],
    versions,
    follow(state) {
      const now = { lamps: JSON.stringify(state.lights), places: JSON.stringify(state.places) };
      if (now.lamps !== told.lamps) {
        versions.lamps++;
        for (const { name, mesh, point, area } of lights) {
          color.set(state.lights[name].color);
          const flux = (fluxOf(state, name) * 0.6) / brightness(color);
          mesh.material.emissive.copy(color);
          mesh.material.emissiveIntensity = flux / (Math.PI * area);
          if (!point) continue;
          point.color.copy(color);
          point.intensity = flux / (4 * Math.PI);
        }
      }
      if (now.places !== told.places) {
        versions.places++;
        for (const [name, root] of roots) root.position.set(...state.places[name]);
        scene.updateMatrixWorld(true);
      }
      told = now;
    },
    exposure(state) {
      const walls = 2 * (wide * deep + wide * BOX.high + deep * BOX.high);
      const comes = LIGHT_NAMES.reduce((sum, name) => sum + fluxOf(state, name) * 0.6, 0);
      return exposureFor(state.exposure, (comes * 0.5) / (Math.PI * walls * 0.5));
    }
  };
}
