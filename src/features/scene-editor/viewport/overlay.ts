// Everything the user does in the view, on a transparent canvas over the drawer's: turning and zooming the camera,
// picking an object, the gizmo that moves, turns and scales it, the selection's box and the ground's grid. It finds
// objects by casting rays at the three.js graph (no drawing needed), so it works over any drawer.
import { Box3, Box3Helper, BufferGeometry, Color, GridHelper, LineBasicMaterial, LineSegments, Material, MeshBasicMaterial, PerspectiveCamera, Raycaster, Scene, Vector2, Vector3, WebGLRenderer, type Object3D } from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import type { CameraState, Vec3 } from '../../../lib/scene/model';

export type Gizmo = 'translate' | 'rotate' | 'scale';

export interface OverlayEvents {
  /** The user turned, moved or zoomed the camera */
  cameraMoved(position: Vec3, target: Vec3): void;
  /** A press on the view that did not drag: the object under it (null: none) and the point hit; deep for a double press */
  picked(object: Object3D | null, point: Vec3 | null, deep: boolean): void;
  /** The gizmo moved the object it holds (its position, quaternion and scale are already changed) */
  transformed(object: Object3D): void;
  /** A drag (of the camera or the gizmo) let go: the edit's step ends */
  settled(): void;
  /** Something the overlay shows changed: draw again */
  changed(): void;
}

/** A press that moves less than this many pixels is a press, not a drag */
const CLICK_SLOP = 4;

const token = (name: string, fallback: string): Color => {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return new Color(/^#[\da-f]{3,8}$/i.test(value) ? value.slice(0, 7) : fallback);
};

export class Overlay {
  readonly canvas: HTMLCanvasElement;
  readonly camera = new PerspectiveCamera(35, 1, 0.01, 1000);
  private readonly renderer: WebGLRenderer;
  private readonly scene = new Scene();
  private readonly orbit: OrbitControls;
  private readonly gizmo: TransformControls;
  private readonly selection = new Box3Helper(new Box3(), token('--accent', '#cbd5e1'));
  private grid: GridHelper | null = null;
  private gridCell = 0;
  private models: Scene | null = null;
  /** Writes depth only: the objects drawn with it hide the grid and the box behind them, as they hide each other in the drawer's picture */
  private readonly occluder = new MeshBasicMaterial({ colorWrite: false });
  private held: Object3D | null = null;
  private readonly shot = new LineSegments(new BufferGeometry(), new LineBasicMaterial({ color: token('--accent', '#cbd5e1') }));
  private applying = false;
  private down: { x: number; y: number } | null = null;
  private readonly events: OverlayEvents;

  constructor(events: OverlayEvents) {
    this.events = events;
    this.renderer = new WebGLRenderer({ antialias: true, alpha: true });
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.autoClear = false;
    this.canvas = this.renderer.domElement;
    this.canvas.style.touchAction = 'none';
    this.orbit = new OrbitControls(this.camera, this.canvas);
    this.orbit.addEventListener('change', () => {
      if (!this.applying) events.cameraMoved(this.camera.position.toArray(), this.orbit.target.toArray());
    });
    this.orbit.addEventListener('end', () => events.settled());
    this.gizmo = new TransformControls(this.camera, this.canvas);
    this.gizmo.setSize(0.8);
    this.gizmo.addEventListener('dragging-changed', (e) => {
      this.orbit.enabled = !e.value;
      if (!e.value) events.settled();
    });
    this.gizmo.addEventListener('objectChange', () => {
      if (this.held) events.transformed(this.held);
    });
    this.gizmo.addEventListener('change', () => events.changed());
    this.selection.visible = false;
    this.shot.visible = false;
    this.scene.add(this.selection, this.shot, this.gizmo.getHelper());
    this.canvas.addEventListener('pointerdown', (e) => (this.down = { x: e.clientX, y: e.clientY }));
    this.canvas.addEventListener('pointerup', (e) => {
      const down = this.down;
      this.down = null;
      if (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > CLICK_SLOP || this.gizmo.dragging || this.gizmo.axis !== null) return;
      this.pick(e, false);
    });
    this.canvas.addEventListener('dblclick', (e) => this.pick(e, true));
  }

  setSize(width: number, height: number, pixelRatio: number): void {
    this.renderer.setPixelRatio(pixelRatio);
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / Math.max(height, 1);
    this.camera.updateProjectionMatrix();
  }

  /**
   * The state's camera, seen in a view `spread` times as tall as the frame of the picture: the field of view widened
   * so that the frame shows exactly what the picture will
   */
  setCamera(camera: Pick<CameraState, 'position' | 'target' | 'fovY'>, spread: number): void {
    this.applying = true;
    const c = this.camera;
    c.fov = (2 * Math.atan(Math.tan((camera.fovY * Math.PI) / 360) * spread) * 180) / Math.PI;
    const distance = Math.hypot(...camera.position.map((p, i) => p - (camera.target[i] ?? 0)));
    c.near = Math.max(distance / 1000, 1e-4);
    c.far = Math.max(distance * 1000, 10);
    c.position.set(...camera.position);
    this.orbit.target.set(...camera.target);
    c.updateProjectionMatrix();
    this.orbit.update();
    this.applying = false;
  }

  /** The objects to pick from; the grid fitted to their size */
  setModels(models: Scene, radius: number): void {
    this.models = models;
    // Cells of a power of ten, about a twentieth of the scene, so a ring and a room both get a grid to read
    const cell = 10 ** Math.floor(Math.log10(Math.max(radius, 1e-3) / 5));
    if (cell === this.gridCell) return;
    this.gridCell = cell;
    if (this.grid) {
      this.scene.remove(this.grid);
      this.grid.dispose();
    }
    const cells = 100;
    this.grid = new GridHelper(cell * cells, cells, token('--faint', '#868ba3'), token('--line-strong', '#3d4250'));
    const m: unknown = this.grid.material;
    if (m instanceof Material) {
      m.transparent = true;
      m.opacity = 0.35;
      m.depthWrite = false;
    }
    // A little under the floor (y = 0), so that a floor hides it rather than flickering with it
    this.grid.position.y = -cell * 0.01;
    this.scene.add(this.grid);
  }

  /** The selected object (its box) and how the gizmo on it changes it (none: no gizmo) */
  hold(object: Object3D | null, gizmo: Gizmo | null): void {
    this.held = object;
    if (object && gizmo) {
      this.gizmo.attach(object);
      this.gizmo.setMode(gizmo);
    } else this.gizmo.detach();
    this.selection.visible = !!object;
  }

  /** The shot's camera drawn as the pyramid of what it sees, `aspect` its picture's width over height (null: not drawn) */
  showShot(camera: CameraState | null, aspect: number): void {
    this.shot.visible = !!camera;
    if (!camera) return;
    const eye = new Vector3(...camera.position);
    const forward = new Vector3(...camera.target).sub(eye);
    // As long as a fifth of the way to what it looks at, so it stays in view beside the scene
    const length = Math.max(forward.length() * 0.2, 1e-3);
    forward.normalize();
    const right = new Vector3().crossVectors(forward, new Vector3(0, 1, 0)).normalize();
    const up = new Vector3().crossVectors(right, forward);
    const h = Math.tan((camera.fovY * Math.PI) / 360) * length;
    const w = h * aspect;
    const centre = eye.clone().addScaledVector(forward, length);
    const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x = 0, y = 0]) => centre.clone().addScaledVector(right, x * w).addScaledVector(up, y * h));
    const tip = centre.clone().addScaledVector(up, h * 1.35);
    const lines = corners.flatMap((c, i) => [eye, c, c, corners[(i + 1) % 4] ?? c]);
    // The triangle above its picture, which way is up
    lines.push(corners[3] ?? eye, tip, tip, corners[2] ?? eye);
    this.shot.geometry.setFromPoints(lines);
  }

  draw(): void {
    if (this.held) this.selection.box.setFromObject(this.held);
    this.renderer.clear();
    if (this.models) {
      this.models.overrideMaterial = this.occluder;
      this.renderer.render(this.models, this.camera);
      this.models.overrideMaterial = null;
    }
    this.renderer.render(this.scene, this.camera);
  }

  private pick(e: MouseEvent, deep: boolean): void {
    if (!this.models) return;
    const rect = this.canvas.getBoundingClientRect();
    const at = new Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    const ray = new Raycaster();
    ray.setFromCamera(at, this.camera);
    const hit = ray.intersectObject(this.models, true).find((h) => shown(h.object));
    this.events.picked(hit?.object ?? null, hit ? hit.point.toArray() : null, deep);
  }

  dispose(): void {
    this.orbit.dispose();
    this.gizmo.dispose();
    this.grid?.dispose();
    this.occluder.dispose();
    this.shot.geometry.dispose();
    this.shot.material.dispose();
    this.renderer.dispose();
  }
}

/** Whether an object is drawn: it and everything above it visible */
function shown(o: Object3D): boolean {
  for (let at: Object3D | null = o; at; at = at.parent) if (!at.visible) return false;
  return true;
}
