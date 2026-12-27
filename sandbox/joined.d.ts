// What joined.js gives a module that imports it
import type { Group, Object3D } from 'three';

export const JOINED: number;
export function joinerOf(root: Object3D): { group: Group; update(): void };
