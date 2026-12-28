// The scene description: what the renderers are given. Typed arrays and small values only, so it crosses to a worker
// as it is, and nothing in it knows three.js.
import { cross, length, normalize, scale, sub, type Vec3 } from './vec.ts';

export interface Mesh {
  /** x, y, z of each vertex, in the mesh's own space */
  positions: Float32Array;
  /** The normal of each vertex; without them a triangle is shaded flat */
  normals?: Float32Array;
  /** Where each vertex is in the textures (u, v; v runs down the image, as in glTF); without them (0, 0) */
  uvs?: Float32Array;
  /** A second set of places in the textures, for the textures that are read with it (Texture.set); without them (0, 0) */
  uvs2?: Float32Array;
  /**
   * r, g, b and alpha of each vertex (glTF's COLOR_0): linear colour that multiplies the material's base colour, and
   * an alpha that multiplies its alpha; without them 1
   */
  colors?: Float32Array;
  /** Three vertex numbers for each triangle; without them the vertices are taken three by three */
  indices?: Uint32Array;
  /**
   * x, y, z of each vertex where the mesh is at rest: the same in every frame of a film, however the mesh moves or
   * bends, so that a point of its surface is told again in another frame (Renderer.surfaces). Without them `positions`.
   */
  rest?: Float32Array;
  /**
   * The material of each triangle (its number in the scene); without them the instance's. With them one mesh holds
   * surfaces of many materials, so a scene that does not move can be one mesh under one tree.
   */
  materials?: Uint32Array;
}

/** How a texture goes on outside 0..1 */
export type Wrap = 'repeat' | 'clamp' | 'mirror';

/** An image: 8 bits each of r, g, b, a for each pixel, rows from the top. Colour is sRGB-encoded, alpha is not. */
export interface Texture {
  width: number;
  height: number;
  data: Uint8Array;
  /** 'repeat' without them */
  wrapU?: Wrap;
  wrapV?: Wrap;
  /**
   * Where the texture is read for a point's (u, v): at (a·u + b·v + c, d·u + e·v + f), given as [a, b, c, d, e, f]
   * (glTF's texture transform); without it at (u, v)
   */
  transform?: readonly [number, number, number, number, number, number];
  /** 1: the texture is read with the mesh's second set of uvs (Mesh.uvs2); without it with the first */
  set?: 0 | 1;
}

/**
 * glTF's metallic-roughness material, in linear sRGB: a mix of a dielectric (metallic 0: a diffuse surface under a
 * shiny layer that reflects 4% at normal incidence) and a rough conductor whose reflectance at normal incidence is
 * baseColor (metallic 1). Without `side` a surface reflects on both sides; emission leaves the front side only (the
 * side the triangle winds counter-clockwise) without `emitsBothWays`.
 */
export interface Material {
  baseColor: Vec3;
  metallic: number;
  roughness: number;
  /** Radiance emitted */
  emission: Vec3;
  /**
   * The one side the surface has: for a ray that meets the other side it is not there (a shadow ray too). Without
   * it the surface has both.
   */
  side?: 'front' | 'back';
  /** Emission leaves the back as well, where the surface has that side */
  emitsBothWays?: boolean;
  /** Emission is multiplied by the colours of the mesh's vertices (an unlit surface with them) */
  emissionColored?: boolean;
  /** How strong the dielectric's shiny layer is (glTF's specular factor): 1 without it, 0 for a plain diffuse surface */
  specular?: number;
  /** The texture whose alpha multiplies specular */
  specularTexture?: number;
  /** The texture whose colour multiplies specularColor */
  specularColorTexture?: number;
  /**
   * The colour of what the dielectric's layer reflects head-on (glTF's specular colour factor): white without it.
   * Head-on the layer reflects specular × min(((ior − 1) / (ior + 1))² × specularColor, 1), at grazing angles
   * `specular` whatever the colour. Not applied to what glass reflects.
   */
  specularColor?: Vec3;
  /** The texture (its number in the scene) whose colour multiplies baseColor and whose alpha multiplies alpha */
  baseColorTexture?: number;
  /** 1 without it */
  alpha?: number;
  /** Where alpha is below this the surface is not there (glTF's MASK); without it the surface is whole */
  alphaCutoff?: number;
  /**
   * The surface is there for the share `alpha` of the rays that meet it and not there for the rest (glTF's BLEND):
   * over many samples what is behind it shows through by 1 − alpha. Shadow rays too.
   */
  blend?: boolean;
  /** The texture whose green multiplies roughness and whose blue multiplies metallic (numbers, not colours) */
  metallicRoughnessTexture?: number;
  /** In place of metallicRoughnessTexture: a texture whose green multiplies roughness, and one whose blue multiplies metallic */
  roughnessTexture?: number;
  metallicTexture?: number;
  /**
   * The texture that bends the shading normal: r, g, b are x, y, z from -1 to 1 in the frame of the surface, x along
   * the texture's u and y up the image (glTF's convention). The frame comes from each triangle's uvs.
   */
  normalTexture?: number;
  /** Multiplies the normal texture's x and y; 1 without it */
  normalScale?: number;
  /** The texture whose colour multiplies emission */
  emissiveTexture?: number;
  /**
   * The share of the dielectric that is glass (glTF's transmission): light goes through, tinted by baseColor, where
   * the diffuse part would scatter it back. 0 without it. Glass reflects what Fresnel's formulas give for its index
   * of refraction, whatever `specular` is. Shadow rays do not pass it: what lies behind glass is lit by paths that
   * find the light.
   */
  transmission?: number;
  /** The texture whose red multiplies transmission */
  transmissionTexture?: number;
  /**
   * A clear coat over all the rest (glTF's clearcoat): a shiny layer of its own roughness that reflects 4% head-on,
   * times this strength; what it does not reflect of the light reaches the surface under it. 0 without it. It
   * takes the normal of clearcoatNormalTexture, else the surface's normal without normalTexture.
   */
  clearcoat?: number;
  /** 0 without it */
  clearcoatRoughness?: number;
  /** The texture whose red multiplies clearcoat, and the one whose green multiplies clearcoatRoughness */
  clearcoatTexture?: number;
  clearcoatRoughnessTexture?: number;
  /** The clear coat's normal texture, as normalTexture is the surface's, and its scale (1 without it) */
  clearcoatNormalTexture?: number;
  clearcoatNormalScale?: number;
  /**
   * Anisotropy (glTF's), 0 to 1: the facets are rougher along one direction on the surface, which draws highlights
   * out across it. Along that direction their α is roughness² carried towards 1 by anisotropy²; across it,
   * roughness². For the metal, the dielectric's layer and solid glass; not the clear coat. 0 without it.
   */
  anisotropy?: number;
  /** The direction, as an angle in radians from the texture's u towards up the image; 0 without it */
  anisotropyRotation?: number;
  /**
   * The texture whose blue multiplies anisotropy and whose red and green (from −1 to 1) are a direction that the
   * angle then turns further
   */
  anisotropyTexture?: number;
  /**
   * Iridescence (glTF's): how much of a thin film there is over the surface, 0 to 1, which colours what the metal,
   * the dielectric's layer and glass reflect by the angle they are seen from (iridescence.ts); glass lets through
   * what it does not reflect, and from inside has no film. 0 without it.
   */
  iridescence?: number;
  /** The film's index of refraction; 1.3 without it */
  iridescenceIor?: number;
  /** The film's thickness in nm; 400 without it */
  iridescenceThickness?: number;
  /** The texture whose red multiplies iridescence */
  iridescenceTexture?: number;
  /** The texture whose green takes the thickness from iridescenceThicknessMinimum (0) to iridescenceThickness (1) */
  iridescenceThicknessTexture?: number;
  /** 100 without it */
  iridescenceThicknessMinimum?: number;
  /**
   * Sheen (glTF's): the glow of a cloth's fibres where light skims it, in this colour, over the surface and under
   * the clear coat; what it does not reflect of the light reaches the surface under it. Black without it.
   */
  sheenColor?: Vec3;
  /** 0 without it */
  sheenRoughness?: number;
  /** The texture whose colour multiplies sheenColor, and the one whose alpha multiplies sheenRoughness */
  sheenColorTexture?: number;
  sheenRoughnessTexture?: number;
  /** The index of refraction, of the glass and of the dielectric's layer; 1.5 without it */
  ior?: number;
  /**
   * Glass that is a thin wall (glTF without a volume): light crosses it without bending, as it crosses a slab with
   * two boundaries and bounces between them (as Cycles draws a thin wall; glTF's has one boundary), tinted by the base colour
   * on each way through. Without it the surface bounds a solid whose triangles' fronts face outwards: light bends
   * going in and coming out.
   */
  thinWalled?: boolean;
  /** Solid glass: the colour white light has left after `attenuationDistance` inside it (glTF's volume); without them it takes nothing */
  attenuationColor?: Vec3;
  attenuationDistance?: number;
  /**
   * The share of the diffuse part's light that leaves on the far side of the surface, spread as the diffuse part
   * spreads it (glTF's diffuse transmission: leaves, paper, wax); 0 without it. Lamps on the far side light the
   * surface; shadow rays do not pass it, so what lies behind it is lit by paths that cross it.
   */
  diffuseTransmission?: number;
  /** Tints what leaves on the far side; white without it */
  diffuseTransmissionColor?: Vec3;
  /** The texture whose alpha multiplies diffuseTransmission, and the one whose colour multiplies diffuseTransmissionColor */
  diffuseTransmissionTexture?: number;
  diffuseTransmissionColorTexture?: number;
  /**
   * How much the glass's index of refraction changes with the colour of light (glTF's dispersion: 20 over the Abbe
   * number); 0 without it. Solid glass only: each wavelength (spectrum.ts) bends by an index of its own, `ior` at
   * 588 nm; the indices at 486 and 656 nm are (ior − 1) × dispersion / 20 apart, the shorter wavelength's the larger.
   */
  dispersion?: number;
  /**
   * Glass that scatters light (glTF's KHR_materials_scatter, as its draft has it): the colour shown after many
   * scatterings (its multiscatter colour). A solid with an attenuation scatters inside: what attenuationColor and
   * attenuationDistance give is what light meets for each unit of length, and of what it meets one scattering
   * passes on the share that the extension's inversion gives for this colour times scatterStrength (every way, as
   * scatterAnisotropy says); the rest is taken. A thin wall sends the share scatterStrength of what its glass lets
   * through on as a diffuse surface would, (1 + scatterAnisotropy) / 2 of it to the far side, in this colour.
   * Without it, or black, glass does not scatter. An object inside the solid is not: the way to it is clear.
   */
  scatterColor?: Vec3;
  /** How much of the scattering there is, 0 to 1; 1 without it */
  scatterStrength?: number;
  /** The texture whose colour multiplies scatterColor, and the one whose alpha multiplies scatterStrength (inside a solid: where the path's way meets the surface) */
  scatterColorTexture?: number;
  scatterStrengthTexture?: number;
  /** Which way the light scatters, -1 (back) to 1 (on), as Henyey and Greenstein's g; 0 without it: every way alike */
  scatterAnisotropy?: number;
}

export interface Instance {
  mesh: number;
  material: number;
  /** Object space to world, the upper three rows of the 4×4 matrix, row by row (12 numbers); identity without it */
  transform?: Float32Array;
}

/**
 * The sky as a picture (equirectangular, as three.js has it): r, g, b for each texel, linear, row by row from
 * straight up (+y) down; along a row the angle around +y grows, the middle column looking along +x. Values above
 * 65,408 are cut off.
 */
export interface EnvironmentMap {
  width: number;
  height: number;
  data: Float32Array;
}

/**
 * A turn: the matrix of a rotation, row by row (9 numbers). A picture of the sky turned by R shows towards R·d what
 * it showed towards d unturned.
 */
export type Rotation = readonly [number, number, number, number, number, number, number, number, number];

/**
 * glTF's punctual lights, with three.js's numbers. A point or spot light has no size: no ray sees it, it lights
 * surfaces and a mirror shows nothing of it. A directional light may have one: the sun's disc, which a ray that goes
 * its way sees.
 */
export type PunctualLight =
  | {
      kind: 'point';
      position: Vec3;
      /** Radiant intensity, for r, g and b (three.js: color × intensity, in candela) */
      intensity: Vec3;
      /** Where its light ends, fading towards it (three.js's distance); without one it never ends */
      range?: number;
      /** Its size: light leaves a ball of this radius, which softens its shadows (none or 0: a point). Rays do not see the ball. */
      radius?: number;
    }
  | {
      kind: 'spot';
      position: Vec3;
      /** The way it shines */
      direction: Vec3;
      intensity: Vec3;
      /** Cosine of the cone's half angle, and of the angle inside which the light is whole */
      cosOuter: number;
      cosInner: number;
      range?: number;
      /** As a point light's */
      radius?: number;
    }
  | {
      kind: 'directional';
      /** The way its light travels */
      direction: Vec3;
      /** What arrives on a surface that faces it (three.js: color × intensity, in lux) */
      irradiance: Vec3;
      /** The angle its disc spans, in radians (none or 0: no size), every direction in it as bright */
      angle?: number;
    };

/**
 * A rectangle of light: around `centre`, half as wide as `halfU` and half as high as `halfV`, it shines to the side
 * that halfU × halfV points to. It is light only, as in three.js, Cycles and three-gpu-pathtracer: no surface. The
 * camera does not see it, rays cross it (shadow rays too), and a path that crosses it from the side it shines to
 * takes its light.
 */
export interface AreaLight {
  centre: Vec3;
  halfU: Vec3;
  halfV: Vec3;
  radiance: Vec3;
}

export interface Scene {
  meshes: Mesh[];
  materials: Material[];
  instances: Instance[];
  textures?: Texture[];
  /** Radiance arriving from every direction that leaves the scene; with a map, what multiplies the map */
  environment: Vec3;
  environmentMap?: EnvironmentMap;
  /** How the environment map is turned; without it as it is */
  environmentRotation?: Rotation;
  /**
   * What the camera's rays see where they leave the scene, in place of the environment, which still lights it: a
   * radiance, or with backgroundMap what multiplies the map (white without it). Rays that have only gone through
   * glass since the camera see it too (where the glass is rough, partly: they are weighed against the environment
   * found from the glass). Without both, the camera sees the environment.
   */
  background?: Vec3;
  backgroundMap?: EnvironmentMap;
  /** How the background map is turned; without it as it is */
  backgroundRotation?: Rotation;
  lights?: PunctualLight[];
  areaLights?: AreaLight[];
  /**
   * Fog that fills the scene evenly: over each unit of length `density` of the light meets it, and it scatters the
   * share `color` of that light on, every way alike. It fills the box of the scene's surfaces grown on each side by a
   * hundredth of its diagonal (rays that leave the box see the sky, and a camera outside it sees clear air up to it),
   * but not solid glass.
   */
  fog?: { density: number; color: Vec3 };
}

type Numbers = Float32Array | Uint32Array | Uint8Array;
const isNumbers = (x: object): x is Numbers => x instanceof Float32Array || x instanceof Uint32Array || x instanceof Uint8Array;

/** The bits of an array four bytes at a time (a loop over arrays of one kind alone runs tens of times faster) */
const wordsOf = (x: Numbers): Uint32Array => (x.byteOffset % 4 === 0 && x.byteLength % 4 === 0 ? new Uint32Array(x.buffer, x.byteOffset, x.byteLength / 4) : Uint32Array.from(x));

function sameNumbers(a: Uint32Array, b: Uint32Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (isNumbers(a)) return isNumbers(b) && a.length === b.length && sameNumbers(wordsOf(a), wordsOf(b));
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((value, i) => same(value, b[i]));
  const entries = Object.entries(a);
  return entries.length === Object.keys(b).length && entries.every(([key, value]) => key in b && same(value, Reflect.get(b, key)));
}

/**
 * Whether two scenes hold the same. A mesh, a texture or a picture of the sky that is the very object in both (as
 * extract.ts gives those that have not changed) is not looked into; of others the numbers are compared, up to the
 * first that differs.
 */
export const sameScene = (a: Scene, b: Scene): boolean => same(a, b);

export interface Camera {
  position: Vec3;
  target: Vec3;
  up: Vec3;
  /** Vertical field of view, in degrees */
  fovY: number;
  /**
   * A thin lens: its radius, in the scene's units. Rays start across a disc of this radius around `position`, square
   * to the view, so that only the plane at focusDistance is sharp. Without it (or 0) every distance is sharp.
   */
  lensRadius?: number;
  /** The distance from `position` along the view of the plane the lens keeps sharp; without it the distance to `target` */
  focusDistance?: number;
}

export interface RenderOptions {
  width: number;
  height: number;
  /** Samples for each pixel */
  samples: number;
  /** The most surfaces a path scatters at (at most 127: gpu/wgsl/path.ts MAX_BOUNCES) */
  maxBounces: number;
  /**
   * The bounce from which a path may be ended at random (Russian roulette). It goes on with a chance of the square
   * root of the largest channel of its weight (at most 0.95): measured against the channel itself, the square root
   * gave less than half the error for 15% more time on Sponza.
   */
  rrStart: number;
  seed: number;
  frame: number;
  /**
   * 'mitsuba' draws surfaces as Mitsuba's roughconductor and diffuse do, to compare with it: the masking-shadowing
   * term is the product of two G1 (not glTF's height-correlated Smith), the light that meets a second microfacet is
   * lost, the shiny layer is glTF's mix as written, and a path ends where the shading normal sends it under the
   * surface. Without it a surface gives back all the light a real one would.
   */
  surface?: 'mitsuba';
  /** How a pixel's samples are spread: the Sobol sequence without it; 'independent' to compare */
  sampler?: 'sobol' | 'independent';
  /**
   * The GPU renderer builds its shader with only the features the scene uses. 'all' builds it with every feature,
   * to measure how far the two images are apart (the last bits, by the compiler's rounding).
   */
  features?: 'all';
  /**
   * Where a scene has mirrors or clear glass and a lamp that is small or has no size (not the sky), the GPU renderer
   * follows the light that meets them from the lamp's side too (caustics), and the two sides share it so that none
   * is counted twice or lost; a sample then takes about three times as long. Without the option the render
   * starts so and, where every such lamp is large enough for the paths from the eye to meet it often (prepare.ts
   * CAUSTIC_TRIED_ANGLE), chooses after 8 samples whether to go on so or with the paths from the eye alone: by
   * what those samples gave and what the same samples give by the paths from the eye alone, which the image does
   * not keep (the same choice run to run; RenderResult.caustics). true: so all the way. A number: so all the way,
   * with that many paths leaving the lamps for each pixel and sample (without it CAUSTIC_PATHS). false: never, all
   * is left to the paths from the eye, to compare.
   */
  caustics?: boolean | number;
  /**
   * false: the eye's paths go through glass that bends colours apart with all their colours, by its middle index;
   * the light's own paths still part them, so thrown light keeps its colours (a live picture's frames that move:
   * live.ts: a path's one colour is grain in colours where samples are few)
   */
  dispersion?: false;
  /**
   * 'both' (GPU renderer): a sample whose path meets a pane (thin, clear, flat glass: a window) before any other
   * surface is two paths, one that crosses it and one that it reflects, each with all it carries. Without it one
   * path, which the pane reflects with the chance of what it reflects, about one in twenty: where samples are few
   * (a live picture's frames that move: live.ts) a window then shows nothing of the room at night. The mean is the
   * same; the pixels behind a pane take up to twice the paths.
   */
  panes?: 'both';
  /**
   * The cache of light (GPU renderer): the light that leaves rough surfaces is kept in cells of space, and a path
   * that has scattered widely and meets such a surface ends there with the cell's light. Where light comes by many
   * bounces between rough surfaces (a room) the same image takes about half the time; light is blurred within a
   * cell (scripts/pathtracer/scoreboard.md). Without it, or 'auto': the render starts with it and, when every pixel
   * has 16 samples, goes on with it only if the samples so far say it pays in this scene (the same choice run to
   * run: it is made from counts of the samples themselves). true: all the way. false: never, for the exact image.
   * 'live': the cells are the renderer's and go on from render to render, whatever the camera (a live picture's
   * frames: live.ts); what they hold of older frames counts for less, and the image then depends on the renders
   * before it.
   */
  cache?: boolean | 'auto' | 'live';
}

/**
 * Rays through the image plane: direction = normalize(forward + x·right + y·up) for x, y in [-1, 1], y up. With a
 * lens (lens > 0) a ray starts at a point of the disc and goes through position + (forward + x·right + y·up) · focus.
 */
export interface CameraBasis {
  position: Vec3;
  forward: Vec3;
  right: Vec3;
  up: Vec3;
  /** The lens' radius (0: none) and the distance of the plane it keeps sharp */
  lens: number;
  focus: number;
}

export function cameraBasis(camera: Camera, width: number, height: number): CameraBasis {
  const forward = normalize(sub(camera.target, camera.position));
  const right = normalize(cross(forward, camera.up));
  const up = cross(right, forward);
  const tan = Math.tan((camera.fovY * Math.PI) / 360);
  const lens = camera.lensRadius ?? 0;
  const focus = camera.focusDistance ?? length(sub(camera.target, camera.position));
  return { position: camera.position, forward, right: scale(right, (tan * width) / height), up: scale(up, tan), lens: lens > 0 ? lens : 0, focus };
}
