// The scene's values (model.ts) put on the three.js objects of a file as GLTFLoader makes them: one way for the scene
// editor's graph, which shows the scene at the timeline's time, and for the 3D view, which draws a video of it
// (play.ts), so that both show the same at the same moment.
import {
  Box3,
  Color,
  DoubleSide,
  FrontSide,
  Light,
  Line,
  LineBasicMaterial,
  Material,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  PointLight,
  Points,
  PointsMaterial,
  Quaternion,
  ShaderChunk,
  SpotLight,
  Texture,
  Vector3,
  type Object3D
} from 'three';
import type { GLTFParser } from 'three/addons/loaders/GLTFLoader.js';
import { fieldsOf, isRecord, listOf } from '../parse';
import { alongView, type CameraState, type LightValues, type MaterialValues, type SceneObject, type TextureFact } from './model';

/** For GLTFLoader: only the file's main scene is loaded, as with several the loader keeps which node is which for the last one alone */
export const mainSceneAlone = (parser: GLTFParser) => ({
  name: 'main-scene-alone',
  beforeRoot: () => {
    const json: unknown = parser.json;
    const { scenes, scene } = fieldsOf(json);
    const main = listOf(scenes)[typeof scene === 'number' ? scene : 0];
    if (isRecord(json) && main !== undefined) Object.assign(json, { scenes: [main], scene: 0 });
    return null;
  }
});

const isTexture = (x: unknown): x is Texture => x instanceof Texture;
/** What has a shape: a mesh, or one of points or lines */
export const isShape = (o: Object3D): o is Mesh | Points | Line => o instanceof Mesh || o instanceof Points || o instanceof Line;

/** MeshPhysicalMaterial's texture for each of a material's textures as the file names them */
export const MAPS: Partial<Record<string, keyof MeshPhysicalMaterial>> = {
  baseColorTexture: 'map',
  metallicRoughnessTexture: 'metalnessMap',
  normalTexture: 'normalMap',
  occlusionTexture: 'aoMap',
  emissiveTexture: 'emissiveMap',
  transmissionTexture: 'transmissionMap',
  thicknessTexture: 'thicknessMap',
  clearcoatTexture: 'clearcoatMap',
  clearcoatRoughnessTexture: 'clearcoatRoughnessMap',
  clearcoatNormalTexture: 'clearcoatNormalMap',
  sheenColorTexture: 'sheenColorMap',
  sheenRoughnessTexture: 'sheenRoughnessMap',
  specularTexture: 'specularIntensityMap',
  specularColorTexture: 'specularColorMap',
  anisotropyTexture: 'anisotropyMap',
  iridescenceTexture: 'iridescenceMap',
  iridescenceThicknessTexture: 'iridescenceThicknessMap'
};

/** A material as MeshPhysicalMaterial, which has every value the editor sets (GLTFLoader makes a standard one where the file uses no extension) */
export function toPhysical(m: Material): MeshPhysicalMaterial {
  if (m instanceof MeshPhysicalMaterial) return m;
  const p = new MeshPhysicalMaterial();
  if (m instanceof MeshStandardMaterial) {
    // The standard part as it is; the physical part keeps its defaults (a physical material's copy would read them from m)
    MeshStandardMaterial.prototype.copy.call(p, m);
    p.defines = { STANDARD: '', PHYSICAL: '' };
  } else if (m instanceof MeshBasicMaterial) {
    // An unlit one: what it has beside its values (applyMaterial makes it unlit)
    Material.prototype.copy.call(p, m);
    p.map = m.map;
    p.aoMap = m.aoMap;
  }
  return p;
}

/** The stand-in of each material that is unlit now: its colour as it is */
export const unlit = new WeakMap<MeshPhysicalMaterial, MeshBasicMaterial>();

/** An object turned so that its +Z points a way in the world, +Y staying up */
export function turnTo(o: Object3D, z: Vector3): void {
  if (z.lengthSq() === 0) return;
  const turn = new Quaternion().setFromRotationMatrix(new Matrix4().lookAt(z, new Vector3(), new Vector3(0, 1, 0)));
  const above = o.parent ? o.parent.getWorldQuaternion(new Quaternion()) : new Quaternion();
  o.quaternion.copy(above.invert().multiply(turn));
}

/** The box of what is shown of an object and under it, in world space; null when nothing with a size is */
export function boundsOf(of: Object3D): Box3 | null {
  const box = new Box3();
  of.traverseVisible((o) => {
    if (isShape(o)) box.union(new Box3().setFromObject(o, false));
  });
  return box.isEmpty() ? null : box;
}

/** The camera with its focus on an object it follows: through the middle of its box (as it is without one that shows) */
export function focusedOn(camera: CameraState, object: Object3D | undefined): CameraState {
  const box = object?.visible ? boundsOf(object) : null;
  if (!box) return camera;
  const c = box.getCenter(new Vector3());
  return { ...camera, focusDistance: Math.max(alongView(camera, [c.x, c.y, c.z]), 1e-3) };
}

/** The file's camera where the scene has it, looking at its target */
export function placeCamera(camera: Object3D, { position: at, target }: CameraState): void {
  const position = new Vector3(...at);
  turnTo(camera, position.clone().sub(new Vector3(...target)));
  camera.parent?.updateWorldMatrix(true, false);
  camera.position.copy(camera.parent ? camera.parent.worldToLocal(position) : position);
}

/** An object where the scene has it; its light as its values say, and its mesh as its morph targets shape it (parts: what it is made of itself) */
export function applyObject(o: Object3D, parts: readonly Object3D[], { translation, rotation, scale, light, weights }: SceneObject): void {
  o.position.set(...translation);
  o.quaternion.set(...rotation);
  o.scale.set(...scale);
  for (const part of parts) {
    if (light && part instanceof Light) applyLight(part, light);
    if (part instanceof Mesh && part.morphTargetInfluences) part.morphTargetInfluences = part.morphTargetInfluences.map((_, i) => weights[i] ?? 0);
  }
}

function applyLight(light: Light, v: LightValues): void {
  light.color.setRGB(...v.color);
  light.intensity = v.intensity;
  if (light instanceof PointLight || light instanceof SpotLight) light.distance = v.range;
  if (light instanceof SpotLight) {
    light.angle = (v.outerCone * Math.PI) / 180;
    light.penumbra = v.outerCone > 0 ? Math.max(0, 1 - v.innerCone / v.outerCone) : 0;
  }
}

/**
 * What the preview draws for light that travels inside a material, which three.js cannot (the path tracer does, from
 * the values alone): shading that wraps past where the light stops reaching (lit softly from behind), and through
 * glass that scatters, a blurred view in the colour the scattering gives it. Each material's amount, 0 for none, and
 * colour; the program is the same for every one.
 */
interface Translucency {
  translucency: { value: number };
  translucencyColor: { value: Color };
}
const translucencies = new WeakMap<MeshPhysicalMaterial, Translucency>();
const DOT_NL = 'float dotNL = saturate( dot( geometryNormal, directLight.direction ) );';
const TRANSMITTED = 'totalDiffuse = mix( totalDiffuse, transmitted.rgb, material.transmission );';
function translucent(m: MeshPhysicalMaterial): Translucency {
  const uniforms = { translucency: { value: 0 }, translucencyColor: { value: new Color(1, 1, 1) } };
  translucencies.set(m, uniforms);
  m.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.fragmentShader = `uniform float translucency;\nuniform vec3 translucencyColor;\n${shader.fragmentShader}`
      .replace('#include <lights_physical_pars_fragment>', ShaderChunk.lights_physical_pars_fragment.replace(DOT_NL, 'float dotNL = saturate( ( dot( geometryNormal, directLight.direction ) + translucency ) / ( 1.0 + translucency ) );'))
      .replace(
        '#include <transmission_fragment>',
        ShaderChunk.transmission_fragment.replace('n, v, material.roughness,', 'n, v, max( material.roughness, translucency ),').replace(TRANSMITTED, 'totalDiffuse = mix( totalDiffuse, transmitted.rgb * translucencyColor, material.transmission );')
      );
  };
  m.needsUpdate = true;
  return uniforms;
}

/** What a material's opacity does, and whether its back is seen, as GLTFLoader gives them */
function applyAlpha(m: Material, v: MaterialValues): void {
  const [transparent, alphaTest, side] = [v.alphaMode === 'blend', v.alphaMode === 'mask' ? v.alphaCutoff : 0, v.doubleSided ? DoubleSide : FrontSide];
  // Its program is another one then
  if (m.transparent !== transparent || m.side !== side || m.alphaTest > 0 !== alphaTest > 0) m.needsUpdate = true;
  m.opacity = v.alphaMode === 'opaque' ? 1 : v.opacity;
  m.transparent = transparent;
  m.depthWrite = !transparent;
  m.alphaTest = alphaTest;
  m.side = side;
}

/** What a point or a line shows of a material: its colour as it is */
export function applyPlain(m: PointsMaterial | LineBasicMaterial, v: MaterialValues): void {
  m.color.setRGB(...v.baseColor);
  applyAlpha(m, v);
  const base = v.textures.find((x) => x.slot === 'baseColorTexture');
  const map: unknown = m.map;
  if (isTexture(map) && base) m.map = laid(map, base);
}

/** The textures of our own, not GLTFLoader's (which may be on several materials) */
const ownTextures = new WeakSet<Texture>();

/** A texture where the material has it laid (KHR_texture_transform): itself where it lies so, else one of our own of its picture */
function laid(map: Texture, { offset, rotation, scale }: TextureFact): Texture {
  const angle = (rotation * Math.PI) / 180;
  const now = [map.offset.x, map.offset.y, map.rotation, map.repeat.x, map.repeat.y];
  if ([...offset, angle, ...scale].every((v, i) => Math.abs(v - (now[i] ?? 0)) < 1e-9)) return map;
  const own = ownTextures.has(map) ? map : map.clone();
  if (own !== map) {
    ownTextures.add(own);
    own.needsUpdate = true;
  }
  own.offset.set(...offset);
  own.rotation = angle;
  own.repeat.set(...scale);
  // glTF turns after scaling, three.js before
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  own.matrixAutoUpdate = false;
  own.matrix.set(scale[0] * cos, scale[1] * sin, offset[0], -scale[0] * sin, scale[1] * cos, offset[1], 0, 0, 1);
  return own;
}

/** Where the material's textures are laid, and how strong those with a strength are */
function applyTextures(m: MeshPhysicalMaterial, textures: readonly TextureFact[]): void {
  for (const x of textures) {
    const key = MAPS[x.slot];
    for (const k of key === 'metalnessMap' ? (['metalnessMap', 'roughnessMap'] as const) : key ? [key] : []) {
      const map: unknown = m[k];
      if (isTexture(map)) Reflect.set(m, k, laid(map, x));
    }
    const normal = x.slot === 'normalTexture' ? m.normalScale : x.slot === 'clearcoatNormalTexture' ? m.clearcoatNormalScale : null;
    // Its sign says which way the picture's green goes, as GLTFLoader found
    normal?.set(x.strength, normal.y < 0 ? -x.strength : x.strength);
    if (x.slot === 'occlusionTexture') m.aoMapIntensity = x.strength;
  }
}

export function applyMaterial(m: MeshPhysicalMaterial, v: MaterialValues): void {
  m.color.setRGB(...v.baseColor);
  applyAlpha(m, v);
  applyTextures(m, v.textures);
  if (v.unlit) {
    const plain = unlit.get(m) ?? new MeshBasicMaterial();
    unlit.set(m, plain);
    plain.color.copy(m.color);
    plain.map = m.map;
    plain.vertexColors = m.vertexColors;
    applyAlpha(plain, v);
  } else {
    unlit.get(m)?.dispose();
    unlit.delete(m);
  }
  m.metalness = v.metallic;
  m.roughness = v.roughness;
  m.transmission = v.transmission;
  m.ior = v.ior;
  m.thickness = v.thickness;
  m.attenuationColor.setRGB(...v.attenuationColor);
  m.attenuationDistance = v.attenuationDistance > 0 ? v.attenuationDistance : Infinity;
  m.dispersion = v.dispersion;
  m.clearcoat = v.clearcoat;
  m.clearcoatRoughness = v.clearcoatRoughness;
  m.sheen = v.sheenColor.some((c) => c > 0) ? 1 : 0;
  m.sheenColor.setRGB(...v.sheenColor);
  m.sheenRoughness = v.sheenRoughness;
  m.specularIntensity = v.specular;
  m.specularColor.setRGB(...v.specularColor);
  m.anisotropy = v.anisotropy;
  m.anisotropyRotation = v.anisotropyRotation;
  m.iridescence = v.iridescence;
  m.iridescenceIOR = v.iridescenceIor;
  m.iridescenceThicknessMaximum = v.iridescenceThickness;
  m.emissive.setRGB(...v.emissive);
  m.emissiveIntensity = v.emissiveStrength;
  // What three.js has no field for, where the path tracer's extractScene reads it (no scatter colour: no scattering)
  m.userData = {
    ...m.userData,
    diffuseTransmission: v.diffuseTransmission,
    diffuseTransmissionColor: [...v.diffuseTransmissionColor],
    scatterColor: v.scatter > 0 ? [...v.scatterColor] : undefined,
    scatterStrength: v.scatter,
    scatterAnisotropy: v.scatterAnisotropy
  };
  const scatters = v.transmission > 0 ? v.scatter : 0;
  const stand = translucencies.get(m) ?? translucent(m);
  stand.translucency.value = 0.5 * Math.max(v.diffuseTransmission, scatters);
  const [r, g, b] = v.scatterColor;
  const k = Math.min(scatters, 1);
  stand.translucencyColor.value.setRGB(1 + (r - 1) * k, 1 + (g - 1) * k, 1 + (b - 1) * k);
}
