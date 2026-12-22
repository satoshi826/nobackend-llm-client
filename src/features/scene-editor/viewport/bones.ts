// A skeleton over the model that hides it: each bone from its joint to the next, thick near its own end as 3D software
// draws one, and found by a press near it.
import { BufferAttribute, BufferGeometry, Group, LineBasicMaterial, LineSegments, Mesh, MeshBasicMaterial, Vector3, type Color, type Object3D, type PerspectiveCamera } from 'three';

export interface Bone {
  object: Object3D;
  /** The bones it goes to; none: it ends in the air */
  to: readonly Object3D[];
  /** The bone it comes from */
  from: Object3D | null;
  selected: boolean;
}

/** How near a press is to a bone, in CSS pixels */
const NEAR = { mouse: 7, touch: 16 };
const EDGES = [0, 1, 0, 2, 0, 3, 0, 4, 1, 2, 2, 3, 3, 4, 4, 1, 5, 1, 5, 2, 5, 3, 5, 4];
const FACES = [0, 1, 2, 0, 2, 3, 0, 3, 4, 0, 4, 1, 5, 2, 1, 5, 3, 2, 5, 4, 3, 5, 1, 4];

const at = (o: Object3D) => new Vector3().setFromMatrixPosition(o.matrixWorld);

/** Where each part of a bone starts and ends in the world */
function partsOf({ object, to, from }: Bone): [Vector3, Vector3][] {
  const start = at(object);
  if (to.length > 0) return to.map((o) => [start, at(o)]);
  // The last of a chain goes on as the one before it, half as far
  const end = from ? start.clone().addScaledVector(start.clone().sub(at(from)), 0.5) : start.clone().add(new Vector3(0, 0.1, 0));
  return [[start, end]];
}

/** The six corners of a bone: its joint, four around it a tenth of the way on, its end */
function cornersOf([start, end]: [Vector3, Vector3]): Vector3[] {
  const along = end.clone().sub(start);
  const thick = along.length() * 0.08;
  const side = new Vector3().crossVectors(along, Math.abs(along.y) > Math.abs(along.x) ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0)).setLength(thick);
  const other = new Vector3().crossVectors(along, side).setLength(thick);
  const middle = start.clone().addScaledVector(along, 0.12);
  return [start, middle.clone().add(side), middle.clone().add(other), middle.clone().sub(side), middle.clone().sub(other), end];
}

/** The bones selected, or the others, in one colour */
class Look {
  readonly group = new Group();
  private readonly lines: LineSegments<BufferGeometry, LineBasicMaterial>;
  private readonly faces: Mesh<BufferGeometry, MeshBasicMaterial>;

  constructor(color: Color, opacity: number, order: number) {
    const over = { color, transparent: true, depthTest: false, depthWrite: false };
    this.faces = new Mesh(new BufferGeometry(), new MeshBasicMaterial({ ...over, opacity }));
    this.lines = new LineSegments(new BufferGeometry(), new LineBasicMaterial(over));
    this.faces.renderOrder = order;
    this.lines.renderOrder = order + 1;
    for (const o of [this.faces, this.lines]) o.frustumCulled = false;
    this.group.add(this.faces, this.lines);
  }

  show(parts: readonly [Vector3, Vector3][]): void {
    const corners = parts.map(cornersOf);
    const fill = (geometry: BufferGeometry, index: readonly number[]) => {
      const points = corners.flatMap((c) => index.flatMap((i) => c[i]?.toArray() ?? []));
      const now = geometry.getAttribute('position');
      if (now instanceof BufferAttribute && now.array.length === points.length) {
        now.set(points);
        now.needsUpdate = true;
      } else {
        geometry.dispose();
        geometry.setAttribute('position', new BufferAttribute(new Float32Array(points), 3));
      }
    };
    this.group.visible = parts.length > 0;
    if (parts.length === 0) return;
    fill(this.lines.geometry, EDGES);
    fill(this.faces.geometry, FACES);
  }

  dispose(): void {
    for (const o of [this.faces, this.lines]) {
      o.geometry.dispose();
      o.material.dispose();
    }
  }
}

export class Bones {
  readonly group = new Group();
  private readonly plain: Look;
  private readonly chosen: Look;
  private bones: readonly Bone[] = [];

  constructor(color: Color, selected: Color) {
    this.plain = new Look(color, 0.25, 10);
    this.chosen = new Look(selected, 0.7, 12);
    this.group.add(this.plain.group, this.chosen.group);
  }

  show(bones: readonly Bone[]): void {
    this.bones = bones;
  }

  /** Puts them where their joints are now */
  update(): void {
    this.plain.show(this.bones.filter((b) => !b.selected).flatMap(partsOf));
    this.chosen.show(this.bones.filter((b) => b.selected).flatMap(partsOf));
  }

  /** The bone nearest to a point of the view (CSS pixels, of a view `size`), if one is near */
  near(p: { x: number; y: number }, size: { width: number; height: number }, camera: PerspectiveCamera, touch: boolean): Bone | null {
    let best: { bone: Bone; distance: number } | null = null;
    const seen = (v: Vector3) => {
      if (v.clone().applyMatrix4(camera.matrixWorldInverse).z >= 0) return null;
      const q = v.clone().project(camera);
      return { x: ((q.x + 1) / 2) * size.width, y: ((1 - q.y) / 2) * size.height };
    };
    for (const bone of this.bones)
      for (const part of partsOf(bone)) {
        const [a, b] = part.map(seen);
        if (!a || !b) continue;
        const [dx, dy] = [b.x - a.x, b.y - a.y];
        const u = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
        // At a joint, two bones are as near: it is where the next one starts
        const distance = Math.hypot(a.x + dx * u - p.x, a.y + dy * u - p.y) + u * 0.5;
        if (distance <= (touch ? NEAR.touch : NEAR.mouse) && (!best || distance < best.distance)) best = { bone, distance };
      }
    return best?.bone ?? null;
  }

  dispose(): void {
    this.plain.dispose();
    this.chosen.dispose();
  }
}
