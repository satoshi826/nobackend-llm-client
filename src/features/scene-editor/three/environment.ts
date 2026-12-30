// The environment as three.js textures, made from the SceneState: one for a preview (small, half floats) and one for
// the final picture (larger, 32-bit floats). The sun is in neither: each drawer has it as a light of its own. An HDR
// picture the user loads is the environment as it is, turned and scaled, with no sun.
import { DataTexture, EquirectangularReflectionMapping, FloatType, HalfFloatType, LinearFilter, LinearSRGBColorSpace, RGBAFormat, type Texture } from 'three';
import { DataUtils } from 'three';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';
import type { SceneState } from '../../../lib/scene/model';
import { FINAL_SKY_WIDTH, skyPicture, type HdrPicture, type SkyPicture } from '../../../lib/scene/sky';

/** An HDR picture loaded for the environment, by its file name */
export interface EnvironmentImage {
  name: string;
  texture: DataTexture;
}

/** The picture itself, for who draws the scene elsewhere (its rows are from the top here) */
export function pictureOf({ texture: { image } }: EnvironmentImage): HdrPicture {
  const { width, height, data: rows } = image;
  const data = new Uint16Array(width * height * 4);
  for (let y = 0; y < height; y++) data.set(rows?.subarray(y * width * 4, (y + 1) * width * 4) ?? [], (height - 1 - y) * width * 4);
  return { width, height, data };
}

/** What a way of drawing needs of the environment */
export interface Look {
  texture: Texture;
  /** Multiplies the texture */
  intensity: number;
  /** Radians around +Y */
  rotation: number;
}

/** The light's width, in texels, for the preview */
const PREVIEW_WIDTH = 512;

function texture(picture: SkyPicture, half: boolean): DataTexture {
  const data = half ? Uint16Array.from(picture.data, (v) => DataUtils.toHalfFloat(v)) : picture.data;
  const t = new DataTexture(data, picture.width, picture.height, RGBAFormat, half ? HalfFloatType : FloatType);
  t.mapping = EquirectangularReflectionMapping;
  t.colorSpace = LinearSRGBColorSpace;
  t.magFilter = t.minFilter = LinearFilter;
  t.generateMipmaps = false;
  t.needsUpdate = true;
  return t;
}

/** The environment of the state: the HDR picture when its type is 'image' and the picture is loaded, else the procedural one */
function look(state: SceneState, image: EnvironmentImage | null, final: boolean): Look | null {
  const { environment } = state;
  if (environment.type === 'image') {
    if (!image || image.name !== environment.image) return null;
    return { texture: image.texture, intensity: environment.intensity, rotation: (environment.rotation * Math.PI) / 180 };
  }
  // The procedural environment is not turned: the sky is placed by its sun's own angles, the studio is the same all round
  const picture = skyPicture(environment, state.sun, final ? FINAL_SKY_WIDTH : PREVIEW_WIDTH);
  return { texture: texture(picture, !final), intensity: 1, rotation: 0 };
}

/** The preview's environment, made again only when what it depends on changed */
export class PreviewEnvironment {
  private key = '';
  private made: Look | null = null;

  get(state: SceneState, image: EnvironmentImage | null): Look | null {
    const { type, intensity, rotation, image: name, color: all } = state.environment;
    const { azimuth, elevation, intensity: light, color } = state.sun;
    // (the sky is its sun's: another for another sun, on or off)
    const key = JSON.stringify([type, type === 'image' ? [rotation, intensity, name, image?.name] : type === 'sky' ? [intensity, azimuth, elevation, light, color] : [intensity, all]]);
    if (key === this.key) return this.made;
    this.dispose(image);
    this.key = key;
    this.made = look(state, image, false);
    return this.made;
  }

  /** Frees the texture where it is ours, not the user's picture */
  dispose(image: EnvironmentImage | null): void {
    if (this.made && this.made.texture !== image?.texture) this.made.texture.dispose();
  }
}

/** The final picture's environment (made for each render; the caller disposes of its texture when it is not the user's picture) */
export const finalEnvironment = (state: SceneState, image: EnvironmentImage | null): Look | null => look(state, image, true);

/** An HDR (Radiance .hdr) file as an environment picture */
export function readHdr(name: string, bytes: Uint8Array): EnvironmentImage {
  const parsed = new HDRLoader().setDataType(HalfFloatType).parse(bytes.slice().buffer);
  const { width, height, data } = parsed;
  if (!width || !height || !(data instanceof Uint16Array)) throw new Error(`${name} could not be read as an HDR picture`);
  const t = new DataTexture(data, width, height, RGBAFormat, HalfFloatType);
  t.mapping = EquirectangularReflectionMapping;
  t.colorSpace = LinearSRGBColorSpace;
  t.flipY = true;
  t.magFilter = t.minFilter = LinearFilter;
  t.generateMipmaps = false;
  t.needsUpdate = true;
  return { name, texture: t };
}
