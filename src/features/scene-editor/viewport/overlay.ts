// Everything the user does in the view, on a transparent canvas over the drawer's: turning and zooming the camera,
// picking objects, the boxes of what is selected, the shot's camera and the ground's grid; and the tool in use, which
// gets each press first (a drag of its own) and draws its own parts in `layer`. It finds objects by casting rays at
// the three.js graph (no drawing needed), so it works over any drawer.
import { Box3, Box3Helper, BufferGeometry, Color, GridHelper, Group, LineBasicMaterial, LineDashedMaterial, LineSegments, Material, Mesh, MeshBasicMaterial, MOUSE, PerspectiveCamera, Raycaster, Scene, Vector2, Vector3, type Object3D, type WebGLRenderer } from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { JOINED } from '../../../../sandbox/joined.js';
import type { CameraState, Vec3 } from '../../../lib/scene/model';
import type { ToolDrag, ToolView, ViewPointer } from '../core/editor';
import { Bones, type Bone } from './bones';
import { leaveRenderer, takeRenderer } from './renderers';

export interface OverlayEvents {
  /** The user turned, moved or zoomed the camera */
  cameraMoved(position: Vec3, target: Vec3): void;
  /** A press on the view that did not drag: the object under it (null: none) and the point hit; deep for a double
   *  press, extend with Shift or mod */
  picked(object: Object3D | null, point: Vec3 | null, how: { deep: boolean; extend: boolean }): void;
  /** A tool's drag began (its cancel, for Esc) or ended (null) */
  dragging(drag: { cancel(): void } | null): void;
  /** A turn of the camera let go: the edit's step ends */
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
  /** Where the tool in use puts its three.js parts */
  readonly layer = new Group();
  private readonly renderer: WebGLRenderer;
  private readonly scene = new Scene();
  private readonly orbit: OrbitControls;
  private readonly boxes: Box3Helper[] = [];
  private held: readonly Object3D[] = [];
  /** Whether the boxes are of the held objects as they are now: one of thousands of parts takes long to measure */
  private measured = false;
  private grid: GridHelper | null = null;
  private gridCell = 0;
  private models: Scene | null = null;
  /** Writes depth only: the objects drawn with it hide the grid and the box behind them, as they hide each other in the drawer's picture */
  private readonly occluder = new MeshBasicMaterial({ colorWrite: false });
  private readonly shot = new LineSegments(new BufferGeometry(), new LineBasicMaterial({ color: token('--accent', '#cbd5e1') }));
  /** What the model changed, dashed where the selection is solid: a box where each object is, one where it was, a line between */
  private readonly marks = new LineSegments(new BufferGeometry(), new LineDashedMaterial({ color: token('--ink-strong', '#ffffff') }));
  /** The skeleton of what is selected */
  private readonly bones = new Bones(token('--ink', '#e2e8f0'), token('--accent', '#cbd5e1'));
  private applying = false;
  private down: { id: number; x: number; y: number } | null = null;
  private tool: ToolView | null = null;
  private drag: { drag: ToolDrag; pointer: number } | null = null;
  private readonly events: OverlayEvents;
  /** Ends the listening to the canvas, which outlives the overlay (renderers.ts) */
  private readonly listening = new AbortController();

  constructor(events: OverlayEvents) {
    this.events = events;
    this.renderer = takeRenderer('overlay');
    this.renderer.autoClear = false;
    this.canvas = this.renderer.domElement;
    this.canvas.style.touchAction = 'none';
    const { signal } = this.listening;
    // Before the camera's controls hear of a press: a tool that takes it stops them for its drag
    this.canvas.addEventListener('pointerdown', (e) => this.pressed(e), { signal });
    this.canvas.addEventListener('pointermove', (e) => this.moved(e), { signal });
    this.canvas.addEventListener('pointerup', (e) => this.released(e), { signal });
    this.canvas.addEventListener('pointercancel', (e) => this.lost(e), { signal });
    this.canvas.addEventListener('dblclick', (e) => this.pick(e, true), { signal });
    this.orbit = new OrbitControls(this.camera, this.canvas);
    // The middle button turns the view too, so a tool that takes the left one leaves a way to turn it
    this.orbit.mouseButtons = { LEFT: MOUSE.ROTATE, MIDDLE: MOUSE.ROTATE, RIGHT: MOUSE.PAN };
    this.orbit.addEventListener('change', () => {
      if (!this.applying) events.cameraMoved(this.camera.position.toArray(), this.orbit.target.toArray());
    });
    this.orbit.addEventListener('end', () => events.settled());
    this.shot.visible = false;
    this.marks.visible = false;
    this.scene.add(this.shot, this.marks, this.bones.group, this.layer);
  }

  /** The tool in use (null: none, a press selects and a drag turns the view) */
  setTool(tool: ToolView | null): void {
    this.cancelDrag();
    this.tool?.dispose();
    this.tool = tool;
    this.events.changed();
  }

  /** Takes back the tool's drag under way (Esc) */
  cancelDrag(): void {
    const d = this.drag;
    if (!d) return;
    this.drag = null;
    this.down = null;
    d.drag.cancel();
    this.ended();
  }

  private pointer(e: PointerEvent | MouseEvent): ViewPointer {
    const rect = this.canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    return { x, y, ndc: { x: (x / rect.width) * 2 - 1, y: -(y / rect.height) * 2 + 1 }, extend: e.shiftKey || e.metaKey || e.ctrlKey };
  }

  private pressed(e: PointerEvent): void {
    // Another pointer beside the one that drags is not the tool's, nor is a second finger's a press (a pinch)
    if (this.drag || (this.down && !e.isPrimary)) return;
    this.down = { id: e.pointerId, x: e.clientX, y: e.clientY };
    if (!e.isPrimary || e.button !== 0) return;
    const drag = this.tool?.press?.(this.pointer(e)) ?? null;
    if (!drag) return;
    this.orbit.enabled = false;
    this.canvas.setPointerCapture(e.pointerId);
    this.drag = { drag, pointer: e.pointerId };
    this.events.dragging({ cancel: () => this.cancelDrag() });
  }

  private moved(e: PointerEvent): void {
    if (this.drag) {
      if (e.pointerId === this.drag.pointer) this.drag.drag.move(this.pointer(e));
    } else if (e.buttons === 0) this.tool?.hover?.(this.pointer(e));
  }

  private released(e: PointerEvent): void {
    const down = this.down;
    if (down?.id !== e.pointerId) return;
    this.down = null;
    const still = Math.hypot(e.clientX - down.x, e.clientY - down.y) <= CLICK_SLOP;
    const d = this.drag;
    if (d) {
      this.drag = null;
      // A drag that did not move is no drag: taken back, and a press on the scene if the tool says so
      if (still) d.drag.cancel();
      else d.drag.end(this.pointer(e));
      this.ended();
      if (still && d.drag.click) this.pick(e, false);
      return;
    }
    if (still) this.pick(e, false);
  }

  /** The browser took the pointer away */
  private lost(e: PointerEvent): void {
    if (this.down?.id !== e.pointerId) return;
    this.down = null;
    this.cancelDrag();
  }

  private ended(): void {
    this.orbit.enabled = true;
    this.events.dragging(null);
    this.events.changed();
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

  /** The objects to pick from, given again when they change; the grid fitted to their size */
  setModels(models: Scene, radius: number): void {
    this.models = models;
    this.measured = false;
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

  /** The selected objects, each drawn with its box */
  showSelection(objects: readonly Object3D[]): void {
    // Told again as the view turns too
    if (objects.length !== this.held.length || objects.some((o, i) => o !== this.held[i])) this.measured = false;
    this.held = objects;
    while (this.boxes.length < objects.length) {
      const box = new Box3Helper(new Box3(), token('--accent', '#cbd5e1'));
      this.boxes.push(box);
      this.scene.add(box);
    }
  }

  /** The bones drawn over everything, which a press near one picks before what is under it */
  showBones(bones: readonly Bone[]): void {
    this.bones.show(bones);
  }

  /** The boxes of what changed (now; was, where it is no longer there) */
  showMarks(marks: readonly { now: Box3 | null; was: Box3 | null }[], radius: number): void {
    const lines = marks.flatMap(({ now, was }) => [...(now ? edgesOf(now) : []), ...(was ? edgesOf(was) : []), ...(now && was ? [was.getCenter(new Vector3()), now.getCenter(new Vector3())] : [])]);
    this.marks.visible = lines.length > 0;
    if (!lines.length) return;
    // As many points as before or not, a geometry is made anew: setFromPoints keeps the first size
    this.marks.geometry.dispose();
    this.marks.geometry = new BufferGeometry().setFromPoints(lines);
    this.marks.computeLineDistances();
    this.marks.material.dashSize = this.marks.material.gapSize = radius * 0.03;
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

  private measure(): void {
    this.boxes.forEach((b, i) => {
      const o = this.held[i];
      // A mesh's own box is of every morph target at once: one that has them is measured as it is shaped now
      if (o) b.box.setFromObject(o, o instanceof Mesh && !!o.morphTargetInfluences?.length);
      // What has no size (a lamp, a camera) has no box
      b.visible = !!o && !b.box.isEmpty();
    });
    this.measured = true;
  }

  draw(): void {
    if (!this.measured) this.measure();
    this.bones.update();
    this.tool?.update?.();
    // (set each time: a context the browser gave back clears to black)
    this.renderer.setClearColor(0x000000, 0);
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
    const p = this.pointer(e);
    const bone = this.bones.near(p, { width: this.canvas.clientWidth, height: this.canvas.clientHeight }, this.camera, e instanceof PointerEvent && e.pointerType === 'touch');
    if (bone) {
      this.events.picked(bone.object, new Vector3().setFromMatrixPosition(bone.object.matrixWorld).toArray(), { deep: true, extend: p.extend });
      return;
    }
    const ray = new Raycaster();
    ray.layers.enable(JOINED);
    ray.setFromCamera(new Vector2(p.ndc.x, p.ndc.y), this.camera);
    const hit = ray.intersectObject(this.models, true).find((h) => shown(h.object));
    this.events.picked(hit?.object ?? null, hit ? hit.point.toArray() : null, { deep, extend: p.extend });
  }

  dispose(): void {
    this.setTool(null);
    this.orbit.dispose();
    this.boxes.forEach((b) => b.dispose());
    this.bones.dispose();
    this.grid?.dispose();
    this.occluder.dispose();
    this.shot.geometry.dispose();
    this.shot.material.dispose();
    this.marks.geometry.dispose();
    this.marks.material.dispose();
    this.listening.abort();
    leaveRenderer('overlay', this.renderer);
  }
}

/** The twelve edges of a box, a pair of points each */
function edgesOf(b: Box3): Vector3[] {
  const corner = (i: number) => new Vector3(i & 1 ? b.max.x : b.min.x, i & 2 ? b.max.y : b.min.y, i & 4 ? b.max.z : b.min.z);
  return [0, 1, 2, 3, 4, 5, 6, 7].flatMap((i) => [1, 2, 4].flatMap((bit) => (i & bit ? [] : [corner(i), corner(i | bit)])));
}

/** Whether an object is drawn: it and everything above it visible */
function shown(o: Object3D): boolean {
  for (let at: Object3D | null = o; at; at = at.parent) if (!at.visible) return false;
  return true;
}
