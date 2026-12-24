// The view: the drawer's canvas, the overlay's canvas over it, and, looking through the shot's camera, the frame of
// the picture it takes (else the shot's camera is drawn in the scene). Drawn only when something it shows changed.
import type { ComponentChildren } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { Box3, Vector3, type Object3D, type PerspectiveCamera } from 'three';
import type { SceneState, Vec3 } from '../../../lib/scene/model';
import { only, toggled } from '../../../lib/scene/selection';
import { bonesUnder, skeletonOf } from '../../../lib/scene/skeleton';
import { t } from '../texts';
import type { Editor, ToolHost } from '../core/editor';
import type { EditorStore } from '../store';
import { PreviewEnvironment } from '../three/environment';
import type { PreviewDrawer } from './drawer';
import { MarkLabels, placeMarks } from './marks';
import { Overlay } from './overlay';

/** Room left above and below the frame of the picture, in CSS pixels */
const MARGIN = 20;
/** Room at each side, past the tools floating over the left edge, so the frame stays in the middle */
const MARGIN_SIDE = 60;

/** The object at the top of the scene that an object belongs to */
function topOf(state: SceneState, id: string): string {
  let at = id;
  for (let up = state.objects[at]?.parent; up; up = state.objects[up]?.parent) at = up;
  return at;
}

type Frame = { left: number; top: number; width: number; height: number } | null;

/** The objects at the top of the scene whose box, seen by the camera, meets the rectangle from a to b (CSS pixels of a view `size`) */
function objectsIn(store: EditorStore, camera: PerspectiveCamera, size: { width: number; height: number }, a: { x: number; y: number }, b: { x: number; y: number }): string[] {
  const [left, right] = [Math.min(a.x, b.x), Math.max(a.x, b.x)];
  const [top, bottom] = [Math.min(a.y, b.y), Math.max(a.y, b.y)];
  camera.updateMatrixWorld();
  return store.state.roots.filter((id) => {
    const o = store.models.object(id);
    const box = o?.visible ? store.models.bounds(o) : null;
    if (!box) return false;
    // The box's corners in front of the camera, on the screen
    const seen = new Box3();
    for (let i = 0; i < 8; i++) {
      const corner = new Vector3(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z);
      if (corner.clone().applyMatrix4(camera.matrixWorldInverse).z >= 0) continue;
      corner.project(camera);
      seen.expandByPoint(new Vector3(((corner.x + 1) / 2) * size.width, ((1 - corner.y) / 2) * size.height, 0));
    }
    return !seen.isEmpty() && seen.min.x <= right && seen.max.x >= left && seen.min.y <= bottom && seen.max.y >= top;
  });
}

export function Viewport({ editor, makeDrawer, children }: { editor: Editor; makeDrawer: () => PreviewDrawer; children?: ComponentChildren }) {
  const { store } = editor;
  const host = useRef<HTMLDivElement>(null);
  const [frame, setFrame] = useState<Frame>(null);
  const parts = useRef<{ drawer: PreviewDrawer; overlay: Overlay; request(): void; tools: ToolHost } | null>(null);

  useLayoutEffect(() => {
    const el = host.current;
    if (!el) return;
    const drawer = makeDrawer();
    const environment = new PreviewEnvironment();
    let pending = 0;
    let size = { width: 1, height: 1 };
    let version = -1;
    const draw = () => {
      pending = 0;
      const state = store.state;
      const r = state.render.width / state.render.height;
      if (store.through.value) {
        const room = { width: Math.max(size.width - 2 * MARGIN_SIDE, 1), height: Math.max(size.height - 2 * MARGIN, 1) };
        const fw = Math.min(room.width, room.height * r);
        const fh = fw / r;
        const next = { left: (size.width - fw) / 2, top: (size.height - fh) / 2, width: fw, height: fh };
        setFrame((was) => (was && was.left === next.left && was.top === next.top && was.width === next.width && was.height === next.height ? was : next));
        overlay.setCamera(state.camera, size.height / fh);
        overlay.showShot(null, r);
      } else {
        setFrame(null);
        const view = store.view.value;
        overlay.setCamera(view, 1);
        // Seen from where it stands, the shot's camera would be lines across the view's edges
        const { position, target } = state.camera;
        const apart = Math.hypot(...view.position.map((v, i) => v - (position[i] ?? 0)));
        const reach = Math.hypot(...target.map((v, i) => v - (position[i] ?? 0)));
        overlay.showShot(apart > reach * 1e-3 ? state.camera : null, r);
      }
      if (version !== store.models.version) {
        version = store.models.version;
        overlay.setModels(store.models.root, store.models.extent().radius);
      }
      drawer.draw({ models: store.models.root, state, look: environment.get(state, store.environmentImage.value), camera: overlay.camera });
      const boxes = store.marks.value.map(({ now, was }) => ({ now: now === null ? null : store.models.boundsIn(state, now), was: was === null ? null : store.models.boundsIn(store.turn.value?.without ?? state, was) }));
      overlay.showMarks(boxes, boxes.length ? store.models.extent().radius : 0);
      overlay.draw();
      placeMarks(el, boxes.map((b) => b.now ?? b.was), overlay.camera, size);
    };
    const request = () => {
      if (!pending) pending = requestAnimationFrame(draw);
    };
    const overlay = new Overlay({
      cameraMoved: (position: Vec3, target: Vec3) => {
        store.orbit(position, target);
        // Drawn again also when the shot's camera may not move: the overlay's own goes back to it
        request();
      },
      picked: (object: Object3D | null, point: Vec3 | null, { deep, extend }: { deep: boolean; extend: boolean }) => {
        const state = store.state;
        const found = store.models.idOf(object);
        if (store.pickingFocus.value) {
          // The focus follows what was pressed, as it moves
          if (!point || !found) return;
          store.focusOn(topOf(state, found));
          store.pickingFocus.value = false;
          return;
        }
        const id = found ? (deep ? found : topOf(state, found)) : null;
        if (extend) {
          if (id) store.setSelection(toggled(store.selection.value, id));
        } else store.setSelection(only(id));
      },
      dragging: (drag) => (editor.drag.value = drag),
      settled: () => store.commit(),
      changed: request
    });
    drawer.canvas.className = overlay.canvas.className = 'absolute inset-0 size-full';
    overlay.canvas.tabIndex = 0;
    overlay.canvas.setAttribute('role', 'application');
    overlay.canvas.setAttribute('aria-label', t('view.label'));
    el.prepend(drawer.canvas, overlay.canvas);
    const resize = new ResizeObserver(([entry]) => {
      if (!entry) return;
      size = { width: entry.contentRect.width, height: entry.contentRect.height };
      const dpr = Math.min(devicePixelRatio || 1, 2);
      drawer.setSize(size.width, size.height, dpr);
      overlay.setSize(size.width, size.height, dpr);
      draw();
    });
    resize.observe(el);
    const tools: ToolHost = {
      editor,
      camera: overlay.camera,
      layer: overlay.layer,
      dom: el,
      objectsIn: (a, b) => objectsIn(store, overlay.camera, { width: overlay.canvas.clientWidth, height: overlay.canvas.clientHeight }, a, b),
      changed: request
    };
    parts.current = { drawer, overlay, request, tools };
    return () => {
      cancelAnimationFrame(pending);
      resize.disconnect();
      overlay.dispose();
      drawer.dispose();
      store.models.release();
      environment.dispose(store.environmentImage.peek());
      drawer.canvas.remove();
      overlay.canvas.remove();
      parts.current = null;
    };
    // oxlint-disable-next-line react/exhaustive-deps -- the drawer is made once; another one is another view
  }, []);

  // The tool in use, in this view
  const tool = store.tool.value;
  useEffect(() => {
    const p = parts.current;
    if (p) p.overlay.setTool(editor.tool(tool)?.view?.(p.tools) ?? null);
  }, [tool, editor]);

  // What is shown follows the scene, the selection, the tool and the view's camera
  const state = store.scene.value;
  const selection = store.selection.value;
  const image = store.environmentImage.value;
  const view = store.view.value;
  const through = store.through.value;
  const marks = store.marks.value;
  useEffect(() => {
    const p = parts.current;
    if (!p) return;
    p.overlay.showSelection(selection.ids.flatMap((id) => {
      const o = store.models.object(id);
      return o?.visible ? [o] : [];
    }));
    const bones = new Set(skeletonOf(state, selection.ids));
    const next = new Map([...bones].map((id) => [id, bonesUnder(state, bones, id)]));
    const before = new Map([...next].flatMap(([id, to]) => to.map((x) => [x, id])));
    const objects = (ids: readonly string[]) => ids.flatMap((id) => store.models.object(id) ?? []);
    p.overlay.showBones(
      [...next].flatMap(([id, to]) => objects([id]).map((object) => ({ object, to: objects(to), from: objects([before.get(id) ?? ''])[0] ?? null, selected: selection.ids.includes(id) })))
    );
    p.request();
  }, [state, selection, image, view, through, marks, store]);

  return (
    <div ref={host} class="relative size-full overflow-hidden" data-picking={store.pickingFocus.value || undefined}>
      {/* The frame of the picture: what lies outside it is dimmed, and is not in the picture */}
      {frame && <div aria-hidden="true" class="pointer-events-none absolute rounded-sm outline outline-1 outline-line-strong" style={{ left: `${frame.left}px`, top: `${frame.top}px`, width: `${frame.width}px`, height: `${frame.height}px`, boxShadow: '0 0 0 100vmax color-mix(in srgb, var(--bg) 45%, transparent)' }} />}
      <MarkLabels marks={marks} />
      {children}
      {store.pickingFocus.value && (
        <p role="status" class="frosted pointer-events-none absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full px-3 py-1.5 text-xs text-ink">
          {t('view.pickFocus')}
        </p>
      )}
    </div>
  );
}
