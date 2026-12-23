import { expect, it } from 'vitest';
import { Light, Mesh, MeshPhysicalMaterial, PerspectiveCamera, Scene, Vector3, type Object3D } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { everything } from '../../../../scripts/e2e/everything';
import { extractCamera } from '../../../lib/pathtracer';
import { fieldsOf, listOf } from '../../../lib/parse';
import { readModel } from '../../../lib/scene/gltf';
import { EMPTY_SCENE, lensRadius, type SceneState, type Track, type TrackTarget } from '../../../lib/scene/model';
import { mainSceneAlone, player } from '../../../lib/scene/play';
import { EditorStore } from '../store';

/** The file that sets one of everything, without its pictures (there is no image to load them with here) and its own animation */
const FILE = (() => {
  const json = fieldsOf(JSON.parse(everything()));
  const plain = (m: unknown) => {
    const { normalTexture: _, occlusionTexture: __, ...rest } = fieldsOf(m);
    const { ACME_wear: ___, ...extensions } = fieldsOf(rest.extensions);
    const { baseColorTexture: ____, ...pbr } = fieldsOf(rest.pbrMetallicRoughness);
    return { ...rest, extensions, pbrMetallicRoughness: pbr };
  };
  return JSON.stringify({ ...json, images: undefined, textures: undefined, samplers: undefined, animations: undefined, materials: listOf(json.materials).map(plain) });
})();

/** What the path tracer and three.js read of an object */
const facts = (o: Object3D | undefined) => {
  const parts: unknown[] = [];
  o?.traverse((part) => {
    if (part instanceof Mesh && part.material instanceof MeshPhysicalMaterial) {
      const { color, roughness, metalness, transmission, opacity, emissive, emissiveIntensity, clearcoat, userData } = part.material;
      parts.push([color.toArray(), roughness, metalness, transmission, opacity, emissive.toArray(), emissiveIntensity, clearcoat, fieldsOf(userData).scatterStrength]);
    }
    if (part instanceof Light) parts.push([part.color.toArray(), part.intensity]);
  });
  return [o?.matrixWorld.elements, parts];
};
const near = (a: unknown, b: unknown, at: string): void => {
  if (typeof a === 'number' && typeof b === 'number') return expect(Math.abs(a - b), `${at}: ${a}, ${b}`).toBeLessThan(1e-4);
  if (!Array.isArray(a) || !Array.isArray(b)) return expect(a, at).toEqual(b);
  expect(a.length, at).toBe(b.length);
  a.forEach((x, i) => near(x, listOf(b)[i], `${at}.${i}`));
};

it('has every value at every moment as the editor shows it: materials, lights, the lens, what stands and what moves', async () => {
  const store = new EditorStore();
  await store.open([new File([FILE], 'everything.gltf')]);
  const animator = await store.loadAnimator();
  const { objects, materials } = store.state;
  const [ball] = Object.entries(objects).filter(([, o]) => o.mesh && o.materials.length > 0).map(([id]) => id);
  const [lamp] = Object.entries(objects).filter(([, o]) => o.light).map(([id]) => id);
  const material = objects[ball ?? '']?.materials[0] ?? '';
  expect([ball, lamp, materials[material]].every(Boolean)).toBe(true);
  const track = (target: TrackTarget, from: number[], to: number[], ease: 'linear' | 'step' | 'inOut' = 'linear'): Track => ({ target, keys: [{ time: 0.25, value: from, ease }, { time: 17 / 24, value: to, ease }, { time: 1.5, value: from, ease }] });
  const tracks = [
    track({ material, path: 'baseColor' }, [1, 0, 0], [0, 0.5, 1], 'inOut'),
    track({ material, path: 'roughness' }, [0.1], [0.9]),
    track({ material, path: 'transmission' }, [0], [1], 'step'),
    track({ material, path: 'emissiveStrength' }, [0], [4]),
    track({ object: ball ?? '', path: 'translation' }, [0, 0, 0], [0, 1, 0], 'step'),
    track({ object: lamp ?? '', path: 'light.color' }, [1, 1, 1], [1, 0.2, 0]),
    track({ object: lamp ?? '', path: 'light.intensity' }, [1], [50], 'inOut'),
    track({ camera: 'fovY' }, [20], [50]),
    track({ camera: 'fStop' }, [1.4], [8]),
    track({ camera: 'focusDistance' }, [1], [4], 'inOut'),
    track({ camera: 'position' }, [0, 1, 4], [2, 1, 3]),
    track({ sun: 'intensity' }, [3], [0.5]),
    track({ sun: 'elevation' }, [60], [10]),
    track({ sun: 'angularDiameter' }, [0.5], [5])
  ];
  store.update((s) => ({ ...s, camera: { ...s.camera, focusOn: null }, animation: { fps: 24, active: 0, clips: [{ name: 'Clip', length: 2, tracks, others: [] }] } }));
  const glb = await store.saveClip();
  if (!glb) throw new Error('not saved');
  const bytes = new Uint8Array(await glb.arrayBuffer());
  const read = await readModel([{ name: 'clip.glb', bytes }], 'a');
  const state: SceneState = { ...EMPTY_SCENE, ...read.settings, objects: read.objects, roots: read.roots, materials: read.materials, animation: read.animation ?? EMPTY_SCENE.animation };
  const gltf = await new GLTFLoader().register(mainSceneAlone).parseAsync(bytes.slice().buffer, '');
  const scene = new Scene().add(gltf.scene);
  const at = player(gltf, scene, { ...state, fixed: read.fixed, picture: false }, undefined);
  const nodeOf = (id: string) => {
    let found: Object3D | undefined;
    gltf.scene.traverse((o) => (found ??= `n${gltf.parser.associations.get(o)?.nodes}` === id.slice(id.lastIndexOf('/') + 1) ? o : undefined));
    return found;
  };
  // As extractCamera reads it, with the lens the player puts on it
  const isCamera = (o: Object3D | undefined): o is PerspectiveCamera & { bokehSize: number; focusDistance: number } => o instanceof PerspectiveCamera;
  const camera = nodeOf(read.fixed.camera ?? '');
  for (const frame of [0, 5, 6, 12, 17, 18, 30, 36, 48]) {
    const time = frame / 24;
    store.seek(time);
    const moment = at(time);
    for (const id of [ball, lamp]) near(facts(nodeOf(id ?? '')), facts(store.models.object(id ?? '')), `${id} at ${frame}`);
    const shot = store.shot();
    if (!isCamera(camera)) throw new Error('no camera with a lens');
    const { position, target, fovY, lensRadius: opening, focusDistance } = extractCamera(camera);
    near([position, fovY, opening, focusDistance], [[...shot.position], shot.fovY, lensRadius(shot), shot.focusDistance], `camera at ${frame}`);
    const way = (to: readonly number[]) => new Vector3(...to).sub(new Vector3(...shot.position)).normalize().toArray();
    near(way(target), way(shot.target), `its view at ${frame}`);
    expect(moment.sunAngle).toBeCloseTo((animator.pose(store.base.value, time).sun.angularDiameter * Math.PI) / 180, 5);
    // Another scene to the path tracer only between the first key and the last
    expect(moment.moved, `moved at ${frame}`).toBe([0, 12, 17, 18, 30, 36].includes(frame));
  }
  expect(at(2).moved).toBe(false);
  expect(at(0.5)).toMatchObject({ moved: true, sky: { width: 1024 } });
});
