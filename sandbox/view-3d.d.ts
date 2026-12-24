// What view-3d.js gives a module that imports it
import type { Camera, Object3D, OrthographicCamera, Scene, Vector3 } from 'three';
import type { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

export function withoutFetch(loader: GLTFLoader, files?: Record<string, string | Blob>): GLTFLoader;
/** Where a view looks from: the camera's direction from what it sees, and its up; or a camera of the file */
export type From = { from: [number, number, number]; up: [number, number, number] };
export function viewOf(view: string, cameras: Camera[]): From | { camera: Camera };
export function facing(scene: Scene, object: Object3D, from: From): { camera: OrthographicCamera; size: Vector3 };
export function start(o: unknown): void;
