// What the page's scenes are to the ways of drawing, and the ways to the page
import type { DirectionalLight, Mesh, PerspectiveCamera, Scene } from 'three';
import type { Effects } from '../state.ts';

/**
 * How a scene's lamps are made, by how a way of drawing knows light:
 *   'lamps'  for three.js: a point that shines (PointLight) inside a thing that glows
 *   'glow'   for the path tracer: the thing that glows, which gives the light by itself: with the point it would count twice
 */
export type Light = 'lamps' | 'glow';

/** A scene that follows a state S. Each renderer has one of its own: two of them drawing the same lights take each other's shadow maps */
export interface World<S> {
  scene: Scene;
  sun?: DirectionalLight;
  /** What can be moved, each a mesh with one material */
  movers: readonly Mesh[];
  /** Each counts up when that part of the scene changes: the sky and the sun, what the lamps give, where things are */
  readonly versions: { sun: number; lamps: number; places: number };
  /** Brings the scene to a state */
  follow(state: S): void;
  /** What the picture's light is to be multiplied by */
  exposure(state: S): number;
}
export type MakeWorld<S> = (light: Light) => World<S>;

export interface Frame {
  camera: PerspectiveCamera;
  exposure: number;
  effects: Effects;
  /** How far what is to be sharp lies, where the lens is on */
  focus: number;
  /** Called with the canvas while the frame is on it: a canvas drawn by WebGPU is empty again soon after */
  drawn?: (canvas: HTMLCanvasElement) => void;
}

/** An effect can be switched, is always there, or is not to be had */
export type Has = Record<keyof Effects, 'switch' | 'always' | 'none'>;

export interface Drawing<S> {
  readonly canvas: HTMLCanvasElement;
  readonly world: World<S>;
  readonly has: Has;
  /** The picture's size in pixels, for a view of so many CSS pixels */
  resize(width: number, height: number, fine: boolean): void;
  /** Draws a frame; done when the GPU is. False: nothing was left to draw; 'working': the picture on the canvas is as it was, more of the next one is done */
  draw(frame: Frame): Promise<boolean | 'working'>;
  /** What more there is to say of the picture, in the corner */
  note(): string;
}

/** The lens's width in metres, and the glow round what is brighter than white */
export const APERTURE = 0.07;
export const bloomFor = (exposure: number): { strength: number; radius: number; threshold: number } => ({ strength: 0.35, radius: 0.5, threshold: 1.1 / exposure });

/** The most pixels where the picture is not to be fine */
export const LIGHT_PIXELS = 1_000_000;

/** The pixels for a view: as many as the screen has, but no more than `most` */
export function pixelsFor(width: number, height: number, most: number): { width: number; height: number; ratio: number } {
  const ratio = Math.min(devicePixelRatio, Math.sqrt(most / (width * height)));
  return { width: Math.max(1, Math.round(width * ratio)), height: Math.max(1, Math.round(height * ratio)), ratio };
}
