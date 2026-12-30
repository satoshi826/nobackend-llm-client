// What view-3d.js gives a module that imports it
import type { Camera, Object3D, OrthographicCamera, Scene, Vector3 } from 'three';
import type { GLTF, GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

export function withoutFetch(loader: GLTFLoader): GLTFLoader;
/** A loaded model with what the app's own models say in their extras put where three.js and the path tracer read it */
export function withOwn(gltf: GLTF): Promise<GLTF>;
/** The materials light goes under, as the path tracer reads them (on) or as three.js draws them */
export function under(root: Object3D, on: boolean): void;
/** Where a view looks from: the camera's direction from what it sees, and its up; or a camera of the file */
export type From = { from: [number, number, number]; up: [number, number, number] };
export function viewOf(view: string, cameras: Camera[]): From | { camera: Camera };
export function facing(scene: Scene, object: Object3D, from: From): { camera: OrthographicCamera; size: Vector3 };
export function start(o: unknown): void;
