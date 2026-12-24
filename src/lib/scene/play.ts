// A file's scene as the scene editor plays it, on the objects GLTFLoader made of it: what each moment is comes from
// animation.ts, and three-values.ts puts it on, as in the editor. The app carries it as a file of its own
// (scripts/carried.ts), which the 3D view (sandbox/view-3d.js) loads for a video, and for a picture through a lens that
// blurs, with the scene as gltf.ts read it.
import { AnimationMixer, Bone, Light, Material, Mesh, PerspectiveCamera, Vector3, type MeshPhysicalMaterial, type Object3D } from 'three';
import type { GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { pose, valueOf } from './animation';
import { isObjectTarget } from './clips';
import type { ReadModel } from './gltf';
import { lensRadius, sunDirection, type CameraState, type SceneState } from './model';
import { previewLook, type PreviewLook } from './preview-look';
import { FINAL_SKY_WIDTH, skyPicture, type SkyPicture } from './sky';
import { applyMaterial, applyObject, focusedOn, mainSceneAlone, placeCamera, toPhysical, turnTo, unlit } from './three-values';

/** The scene as gltf.ts read it from the file, and the nodes that are its camera and its sun */
export interface Played extends SceneState, Pick<ReadModel, 'fixed'> {
  /** Whether the HDR picture its environment names is there: it brings its own sun, and the scene's is dark */
  picture: boolean;
}

export { mainSceneAlone };

const isMaterial = (x: unknown): x is Material => x instanceof Material;

/** What an id of an object or a material names in the file: 'n' or 'm' and its index there (gltf.ts) */
const inFile = (id: string): string => id.slice(id.lastIndexOf('/') + 1);

/** The file's objects by the scene's ids, and what each is made of itself */
function objectsOf({ scene, parser: { associations } }: GLTF) {
  const placeOf = (o: Object3D) => associations.get(o)?.nodes;
  const byId = new Map<string, Object3D>();
  scene.traverse((o) => {
    const at = `n${placeOf(o)}`;
    if (!byId.has(at)) byId.set(at, o);
  });
  const partsOf = (o: Object3D): Object3D[] => [o, ...o.children.filter((c) => placeOf(c) === undefined).flatMap(partsOf)];
  return { get: (id: string | null | undefined) => byId.get(inFile(id ?? '')), partsOf };
}

type Objects = ReturnType<typeof objectsOf>;

/** The camera's field of view, and its opening and focus as three-gpu-pathtracer's PhysicalCamera has them, which the path tracer reads (its extractCamera) */
function setLens(objects: Objects, { fixed }: Played, now: CameraState): void {
  const node = objects.get(fixed.camera);
  const camera = node && objects.partsOf(node).find((o) => o instanceof PerspectiveCamera);
  if (!camera) return;
  const { fovY, fStop, focusDistance } = focusedOn(now, objects.get(now.focusOn));
  camera.fov = fovY;
  camera.updateProjectionMatrix();
  Object.assign(camera, { bokehSize: (2000 * lensRadius({ fovY, fStop })) / new Vector3().setFromMatrixColumn(camera.matrixWorld, 0).length(), focusDistance });
}

/** Puts the lens of the scene's camera on it (its world matrices up to date) */
export const lens = (gltf: GLTF, state: Played): void => setLens(objectsOf(gltf), state, state.camera);

/** The materials some meshes wear, by their ids, as the scene's values are put on them; wear(): each mesh in its own, or in its unlit stand-in */
function dressed({ scene, parser: { associations } }: GLTF, ids: ReadonlySet<string>) {
  const named = new Map([...ids].map((id) => [inFile(id), id]));
  const made = new Map<Material, MeshPhysicalMaterial>();
  const byId = new Map<string, MeshPhysicalMaterial[]>();
  const wearing: { wear: (m: Material) => void; own: MeshPhysicalMaterial }[] = [];
  scene.traverse((mesh) => {
    if (!(mesh instanceof Mesh)) return;
    const worn: unknown = mesh.material;
    if (!isMaterial(worn)) return;
    const id = named.get(`m${associations.get(worn)?.materials}`);
    if (id === undefined) return;
    const own = made.get(worn) ?? toPhysical(worn);
    if (!made.has(worn)) byId.set(id, [...(byId.get(id) ?? []), own]);
    made.set(worn, own);
    wearing.push({ wear: (m) => (mesh.material = m), own });
  });
  return { byId, wear: () => wearing.forEach(({ wear, own }) => wear(unlit.get(own) ?? own)) };
}

/** What a moment is, beside what is on the objects */
export interface Moment {
  /** Whether what lights the scene or is seen of it is other than at the moment before (at first: than at rest), not only the camera */
  moved: boolean;
  look: PreviewLook;
  /** The sky, where it is another than before */
  sky?: SkyPicture;
  /** The angle the sun's disc spans, in radians */
  sunAngle: number;
}

/**
 * What puts the scene at a time of its clip (undefined: of all its clips together): the objects under `scene`, which
 * holds the file's, their materials and lights, and the scene's camera
 */
export function player(gltf: GLTF, scene: Object3D, state: Played, clip: string | undefined): (time: number) => Moment {
  const chosen = <T extends { name: string }>(clips: readonly T[]) => (clip === undefined ? clips : clips.filter((c) => c.name === clip).slice(0, 1));
  const tracks = chosen(state.animation.clips).flatMap((c) => c.tracks);
  const rest: SceneState = { ...state, animation: { ...state.animation, active: 0, clips: [{ name: '', length: 0, tracks, others: [] }] } };
  // The motion of a node that is none of the editor's values (a camera carried by an object), as any glTF player has it
  const mixer = new AnimationMixer(gltf.scene);
  const actions = chosen(gltf.animations).map((c) => mixer.clipAction(c).play());

  const objects = objectsOf(gltf);
  const targets = tracks.map((t) => t.target);
  const moving = new Set(targets.flatMap((t) => (isObjectTarget(t) ? [t.object] : [])));
  const materials = dressed(gltf, new Set(targets.flatMap((t) => ('material' in t ? [t.material] : []))));
  const flies = targets.some((t) => 'camera' in t && (t.camera === 'position' || t.camera === 'target'));
  const sun = objects.get(state.fixed.sun);
  const sunlit = targets.some((t) => 'sun' in t) || state.picture;

  /** All that a moment's light and surfaces come from: the same, the same scene to the path tracer */
  const seen = (s: SceneState): string => {
    const places: number[] = [];
    scene.traverse((o) => {
      if (o instanceof Mesh || o instanceof Light || o instanceof Bone) places.push(...o.matrixWorld.elements, ...((o instanceof Mesh && o.morphTargetInfluences) || []));
    });
    return JSON.stringify([places, targets.flatMap((t) => ('camera' in t ? [] : [valueOf(s, t)]))]);
  };
  const skyOf = ({ environment, sun }: SceneState) => JSON.stringify(environment.type === 'sky' ? sun : null);
  let last = seen(rest);
  let lastSky = skyOf(rest);

  return (time) => {
    // Before its first key a clip is as at it, and past its last as at that
    for (const action of actions) action.time = Math.min(time, action.getClip().duration);
    mixer.update(0);
    const now = pose(rest, time);
    for (const id of moving) {
      const [o, values] = [objects.get(id), now.objects[id]];
      if (o && values) applyObject(o, objects.partsOf(o), values);
    }
    for (const [id, list] of materials.byId) for (const m of list) if (now.materials[id]) applyMaterial(m, now.materials[id]);
    materials.wear();
    const look = previewLook(now);
    if (sun && sunlit) {
      turnTo(sun, new Vector3(...sunDirection(now.sun)));
      for (const part of objects.partsOf(sun))
        if (part instanceof Light) {
          part.color.setRGB(...now.sun.color);
          part.intensity = state.picture ? 0 : now.sun.intensity;
        }
    }
    const camera = objects.get(state.fixed.camera);
    if (camera && flies) placeCamera(camera, now.camera);
    scene.updateMatrixWorld(true);
    setLens(objects, state, now.camera);
    const [was, wasSky] = [last, lastSky];
    [last, lastSky] = [seen(now), skyOf(now)];
    return { moved: last !== was, look, ...(lastSky === wasSky ? {} : { sky: skyPicture(now.environment, now.sun, FINAL_SKY_WIDTH) }), sunAngle: (now.sun.angularDiameter * Math.PI) / 180 };
  };
}
