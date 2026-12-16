// The view: the drawer's canvas, the overlay's canvas over it, and, looking through the shot's camera, the frame of
// the picture it takes (else the shot's camera is drawn in the scene). Drawn only when something it shows changed.
import type { ComponentChildren } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { Object3D } from 'three';
import type { SceneState, Vec3 } from '../../../lib/scene/model';
import { t } from '../texts';
import type { Editor } from '../core/editor';
import { PreviewEnvironment } from '../three/environment';
import type { PreviewDrawer } from './drawer';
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

export function Viewport({ editor, makeDrawer, children }: { editor: Editor; makeDrawer: () => PreviewDrawer; children?: ComponentChildren }) {
  const { store } = editor;
  const host = useRef<HTMLDivElement>(null);
  const [frame, setFrame] = useState<Frame>(null);
  const parts = useRef<{ drawer: PreviewDrawer; overlay: Overlay; request(): void } | null>(null);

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
      overlay.draw();
    };
    const request = () => {
      if (!pending) pending = requestAnimationFrame(draw);
    };
    const overlay = new Overlay({
      cameraMoved: (position: Vec3, target: Vec3) => store.orbit(position, target),
      picked: (object: Object3D | null, point: Vec3 | null, deep: boolean) => {
        const state = store.state;
        if (store.pickingFocus.value) {
          if (!point) return;
          const { position, target } = state.camera;
          const forward = target.map((v, i) => v - (position[i] ?? 0));
          const length = Math.hypot(...forward);
          // Along the view, or straight to the point where the camera has no direction (its target where it stands)
          const along = length > 0 ? point.reduce((sum, v, i) => sum + (v - (position[i] ?? 0)) * ((forward[i] ?? 0) / length), 0) : Math.hypot(...point.map((v, i) => v - (position[i] ?? 0)));
          store.update((s) => ({ ...s, camera: { ...s.camera, focusDistance: Math.max(along, 1e-3) } }));
          store.pickingFocus.value = false;
          return;
        }
        const id = store.models.idOf(object);
        store.select(id ? (deep ? id : topOf(state, id)) : null);
      },
      transformed: (object: Object3D) => {
        const id = store.models.idOf(object);
        if (!id) return;
        store.update((s) => {
          const o = s.objects[id];
          return o ? { ...s, objects: { ...s.objects, [id]: { ...o, translation: object.position.toArray(), rotation: object.quaternion.toArray(), scale: object.scale.toArray() } } } : s;
        }, `${id}:gizmo`);
      },
      settled: () => store.settle(),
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
    parts.current = { drawer, overlay, request };
    return () => {
      cancelAnimationFrame(pending);
      resize.disconnect();
      overlay.dispose();
      drawer.dispose();
      drawer.canvas.remove();
      overlay.canvas.remove();
      parts.current = null;
    };
    // oxlint-disable-next-line react/exhaustive-deps -- the drawer is made once; another one is another view
  }, []);

  // What is shown follows the scene, the selection, the tool and the view's camera
  const state = store.scene.value;
  const selected = store.selected.value;
  const gizmo = editor.tool(store.tool.value)?.gizmo ?? null;
  const image = store.environmentImage.value;
  const view = store.view.value;
  const through = store.through.value;
  useEffect(() => {
    const p = parts.current;
    if (!p) return;
    const object = selected ? store.models.object(selected) : undefined;
    p.overlay.hold(object?.visible ? object : null, gizmo);
    p.request();
  }, [state, selected, gizmo, image, view, through, store]);

  return (
    <div ref={host} class="relative size-full overflow-hidden" data-picking={store.pickingFocus.value || undefined}>
      {/* The frame of the picture: what lies outside it is dimmed, and is not in the picture */}
      {frame && <div aria-hidden="true" class="pointer-events-none absolute rounded-sm outline outline-1 outline-line-strong" style={{ left: `${frame.left}px`, top: `${frame.top}px`, width: `${frame.width}px`, height: `${frame.height}px`, boxShadow: '0 0 0 100vmax color-mix(in srgb, var(--bg) 45%, transparent)' }} />}
      {children}
      {store.pickingFocus.value && (
        <p role="status" class="frosted pointer-events-none absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full px-3 py-1.5 text-xs text-ink">
          {t('view.pickFocus')}
        </p>
      )}
    </div>
  );
}
