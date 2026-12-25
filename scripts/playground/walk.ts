// Walking about the room: where a step ends that starts at one place and wants to go to another.
import { clamp, type Triple } from './numbers.ts';

/** The eye's distance from a wall and from what stands in the way: the camera's near plane never cuts them */
const APART = 0.17;
/** How low the eye goes */
const LEAST = 0.16;
/** Over what is lower than the eye by this, one passes */
const OVER = 0.12;

/** A part of the ground one can be on, in x and z, wall to wall, and how high it is there */
export interface Area {
  left: number;
  right: number;
  back: number;
  front: number;
  high: number;
  /** Nothing to keep away from at z's ends */
  through?: true;
}
/** What stands in the way: its middle and half its sides on the floor, and its height, above which the eye passes */
export interface Obstacle {
  x: number;
  z: number;
  halfX: number;
  halfZ: number;
  high: number;
  /** Below which the eye passes */
  low?: number;
}
export interface Ground {
  areas: readonly Area[];
  obstacles: readonly Obstacle[];
  /** How high the eye goes */
  most: number;
}

/** The nearest place, by a distance from the walls, in one of the areas */
export function inside(areas: readonly Area[], [x, y, z]: Triple, apart: number): Triple {
  const places = areas.map(({ left, right, back, front, high, through }): Triple => {
    const ends = through ? -apart : apart;
    return [clamp(x, left + apart, right - apart), clamp(y, apart, high - apart), clamp(z, back + ends, front - ends)];
  });
  const away = ([px, py, pz]: Triple): number => (px - x) ** 2 + (py - y) ** 2 + (pz - z) ** 2;
  return places.reduce((best, place) => (away(place) < away(best) ? place : best));
}

export function step({ areas, obstacles, most }: Ground, from: Triple, by: Triple): Triple {
  const y = clamp(from[1] + by[1], LEAST, most);
  const free = (x: number, z: number, eye: number): boolean => !obstacles.some((thing) => eye < thing.high + OVER && eye > (thing.low ?? 0) - OVER && Math.abs(x - thing.x) < thing.halfX + APART && Math.abs(z - thing.z) < thing.halfZ + APART);
  // Down onto a thing one does not go; and one that is within a thing (a state from a file) walks out of it
  const eye = free(from[0], from[2], y) || !free(from[0], from[2], from[1]) ? y : from[1];
  const stuck = !free(from[0], from[2], eye);
  // Along a side where the straight way is closed
  for (const [dx, dz] of [[by[0], by[2]], [by[0], 0], [0, by[2]]] satisfies [number, number][]) {
    const [x, , z] = inside(areas, [from[0] + dx, eye, from[2] + dz], APART);
    if (stuck || free(x, z, eye)) return [x, eye, z];
  }
  return [from[0], eye, from[2]];
}
