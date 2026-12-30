// What a model made for this app's own views says that glTF has no word for: the app's own description of a file's
// light, of how its picture is finished, of its lamps and of what light does under its surfaces. All of it is here, in
// these types. It travels in the model's extras (the scene's, a light's, a material's), written by shown-light.ts,
// gltf.ts and gltf-material.ts, and read by src/lib/scene/gltf.ts (the scene's, which the app's own .glb files have
// too) and sandbox/view-3d.js (withOwn: a light's and a material's). A model for another program has none of it
// (ExportOptions.own; shown.ts exported)

import type { LIGHT_SHAPES } from './scene';

type Vec3 = [number, number, number];

/** Of the scene. Lengths in metres, angles in degrees, light linear */
export interface OwnScene {
  /** What lights it from all around: the app's sky at intensity times its own light, or one colour (its light, times intensity) */
  environment?: { type: 'sky'; intensity: number; rotation: number } | { type: 'color'; color: Vec3; intensity: number; rotation: number };
  /** What is seen behind it, where that is one colour */
  background?: { type: 'color'; color: Vec3 };
  /**
   * That no lamp of the scene is its sun; and under a sky the sun that is out of sight, whose sky it is: where it stands
   * (azimuth from +Z towards +X, with +Y up), what would arrive from it on a surface facing it, and how wide it looks
   */
  sun?: { azimuth?: number; elevation?: number; intensity?: number; color?: Vec3; angularDiameter?: number };
  /**
   * Its picture: its size in pixels, the samples of each pixel, the most bounces of a path, the tone mapping, and the
   * exposure in stops where the file sets one. Where it leaves it as a new file has it, `suited` is what its light
   * asks for instead (0 where that suits): a view takes it, a picture made of the file keeps the file's own
   */
  render?: { width: number; height: number; samples?: number; bounces?: number; exposure?: number; suited?: number; toneMapping?: 'neutral' | 'agx' | 'aces' };
  animation?: { fps: number };
}

/** Of a light */
export interface OwnLight {
  /** A point or spot lamp's radius, which softens its shadows */
  radius?: number;
  /**
   * An area light, on the spot that stands for it where there are none: its shape and sides (size alone for a square or
   * a disk). It shines along the spot's way; all its light is the spot's straight ahead times 1 - h / tan h for the
   * spot's half angle h, in candela
   */
  area?: { shape: (typeof LIGHT_SHAPES)[number]; size: number; sizeY: number; normalize: boolean };
}

/** Of a material */
export interface OwnMaterial {
  /**
   * Light under the surface: the share of what is not reflected at once that goes in, how far red, green and blue get
   * there before they meet something, and which way they go on from it (-1 back to 1 on, 0 every way). What comes out
   * is of the surface's colour
   */
  subsurface?: { weight: number; radius: Vec3; anisotropy?: number };
}
