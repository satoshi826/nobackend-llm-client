// The scene's objects as a three.js object graph: what every way of drawing reads (the preview draws it, the path
// tracer's extractScene reads it), never a renderer itself. Each asset's GLB is parsed once; after that the graph
// follows the SceneState (sync): where each object is, whether it is in the scene, and its materials' values.
import { Box3, Material, Mesh, MeshPhysicalMaterial, MeshStandardMaterial, Scene, Vector3, type Object3D } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import type { MaterialValues, SceneState, Vec3 } from '../../../lib/scene/model';
import { reachable } from '../../../lib/scene/model';

export class Models {
  /**
   * Every asset's objects; its own transform stays the identity, so its children's world matrices are the scene's. A
   * Scene (inside a drawer's own, where its background and environment are not read) so that a view can draw it
   * alone with one material for all, as the overlay draws its depth.
   */
  readonly root = new Scene();
  private readonly objects = new Map<string, Object3D>();
  private readonly ids = new WeakMap<Object3D, string>();
  private readonly materials = new Map<string, MeshPhysicalMaterial[]>();
  private last: SceneState | null = null;
  /** Bumped whenever what the graph shows changes, for views that redraw on change */
  version = 0;

  constructor() {
    this.root.name = 'Scene objects';
  }

  /** Parses an asset's GLB and adds its objects (hidden until a sync says they are in the scene) */
  async add(asset: string, bytes: Uint8Array): Promise<void> {
    const gltf = await new GLTFLoader().parseAsync(bytes.slice().buffer, '');
    const { associations } = gltf.parser;
    const physical = new Map<Material, MeshPhysicalMaterial>();
    gltf.scene.traverse((o) => {
      const node = associations.get(o)?.nodes;
      if (node !== undefined && !this.ids.has(o)) {
        const id = `${asset}/n${node}`;
        this.objects.set(id, o);
        this.ids.set(o, id);
        o.visible = false;
      }
      if (!(o instanceof Mesh)) return;
      const material: unknown = o.material;
      const list = (Array.isArray(material) ? material : [material]).filter((m): m is Material => m instanceof Material);
      const made = list.map((m) => {
        const index = associations.get(m)?.materials;
        const p = physical.get(m) ?? toPhysical(m);
        physical.set(m, p);
        if (index !== undefined) {
          const id = `${asset}/m${index}`;
          const known = this.materials.get(id) ?? [];
          if (!known.includes(p)) this.materials.set(id, [...known, p]);
        }
        return p;
      });
      if (made[0]) o.material = Array.isArray(material) ? made : made[0];
    });
    this.root.add(gltf.scene);
    this.last = null;
    this.version++;
  }

  /** Makes the graph show the state; cheap when little changed (objects and materials compared by identity) */
  sync(state: SceneState): void {
    const before = this.last;
    if (state === before) return;
    if (!before || before.roots !== state.roots || before.objects !== state.objects) {
      const shown = new Set(reachable(state));
      for (const [id, o] of this.objects) {
        o.visible = shown.has(id);
        const object = state.objects[id];
        if (!object || object === before?.objects[id]) continue;
        o.position.set(...object.translation);
        o.quaternion.set(...object.rotation);
        o.scale.set(...object.scale);
      }
    }
    if (!before || before.materials !== state.materials)
      for (const [id, list] of this.materials) {
        const values = state.materials[id];
        if (values && values !== before?.materials[id]) list.forEach((m) => applyMaterial(m, values));
      }
    this.root.updateMatrixWorld(true);
    this.last = state;
    this.version++;
  }

  object(id: string): Object3D | undefined {
    return this.objects.get(id);
  }

  /** The id of the object a three.js object belongs to: itself, or the nearest one above it that has an id */
  idOf(o: Object3D | null): string | undefined {
    for (let at = o; at; at = at.parent) {
      const id = this.ids.get(at);
      if (id) return id;
    }
    return undefined;
  }

  /** The box of what is in the scene, in world space; null when nothing with a size is */
  bounds(of: Object3D = this.root): Box3 | null {
    const box = new Box3();
    of.traverseVisible((o) => {
      if (o instanceof Mesh) box.union(new Box3().setFromObject(o, false));
    });
    return box.isEmpty() ? null : box;
  }

  /** The middle and the radius of what is in the scene (a 1 m ball at the origin when it is empty) */
  extent(): { centre: Vec3; radius: number } {
    const box = this.bounds();
    if (!box) return { centre: [0, 0.5, 0], radius: 0.5 };
    const c = box.getCenter(new Vector3());
    return { centre: [c.x, c.y, c.z], radius: Math.max(box.getSize(new Vector3()).length() / 2, 1e-3) };
  }
}

/** A material as MeshPhysicalMaterial, which has every value the editor sets (GLTFLoader makes a standard one where the file uses no extension) */
function toPhysical(m: Material): MeshPhysicalMaterial {
  if (m instanceof MeshPhysicalMaterial) return m;
  const p = new MeshPhysicalMaterial();
  if (m instanceof MeshStandardMaterial) {
    // The standard part as it is; the physical part keeps its defaults (a physical material's copy would read them from m)
    MeshStandardMaterial.prototype.copy.call(p, m);
    p.defines = { STANDARD: '', PHYSICAL: '' };
  }
  return p;
}

function applyMaterial(m: MeshPhysicalMaterial, v: MaterialValues): void {
  m.color.setRGB(...v.baseColor);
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
  m.emissive.setRGB(...v.emissive);
  m.emissiveIntensity = v.emissiveStrength;
}
