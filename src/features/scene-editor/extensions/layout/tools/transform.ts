// Moving, turning and scaling what is selected with a gizmo (three.js's TransformControls, fed the view's pointer
// rather than listening itself). The gizmo stands on a pivot at the middle of the selection, turned as the active
// object; a drag moves the pivot, and every selected object follows it as if fixed to it. One drag is one step.
import { Matrix4, Object3D, Quaternion, Vector3 } from 'three';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import type { SceneObject } from '../../../../../lib/scene/model';
import { topmost } from '../../../../../lib/scene/skeleton';
import type { ToolHost, ToolView, ViewPointer } from '../../../core/editor';

export type Gizmo = 'translate' | 'rotate' | 'scale';

/** The pointer TransformControls reads: x and y in the camera's terms, and the button (-1 on a move, as a DOM event has it) */
interface At {
  x: number;
  y: number;
  button: number;
}
/** TransformControls driven by the view's pointer; its types ask for a PointerEvent, of which it reads only an At */
interface Driven {
  pointerHover(p: At | null): void;
  pointerDown(p: At | null): void;
  pointerMove(p: At | null): void;
  pointerUp(p: At | null): void;
}

export const transform =
  (mode: Gizmo) =>
  (host: ToolHost): ToolView => {
    const { store } = host.editor;
    const controls = new TransformControls(host.camera);
    const drive: Driven = controls;
    controls.setSize(0.8);
    controls.setMode(mode);
    const pivot = new Object3D();
    const gizmo = controls.getHelper();
    host.layer.add(pivot, gizmo);
    controls.addEventListener('change', () => host.changed());
    // The handle under the pointer lights up
    controls.addEventListener('axis-changed', () => host.changed());
    const at = (p: ViewPointer, button = 0): At => ({ x: p.ndc.x, y: p.ndc.y, button });

    /** The selected objects in the scene, with their three.js objects; one under another goes with that one */
    const held = () =>
      topmost(store.state, store.selection.value.ids).flatMap((id) => {
        const o = store.models.object(id);
        return o?.visible ? [{ id, o }] : [];
      });

    /** The pivot at the middle of the selection, turned as its active object; the gizmo on it (none: nothing selected) */
    const place = () => {
      const list = held();
      if (list.length === 0) {
        controls.detach();
        return;
      }
      const middle = new Vector3();
      list.forEach(({ o }) => middle.add(o.getWorldPosition(new Vector3())));
      const active = list.find((x) => x.id === store.selected.value) ?? list[0];
      pivot.position.copy(middle.divideScalar(list.length));
      active?.o.getWorldQuaternion(pivot.quaternion);
      pivot.scale.set(1, 1, 1);
      pivot.updateMatrixWorld();
      controls.attach(pivot);
    };

    return {
      update: () => {
        if (!controls.dragging) place();
      },
      hover: (p) => drive.pointerHover(at(p)),
      press: (p) => {
        place();
        // A finger has no hover: the handle under it is found as it presses
        drive.pointerHover(at(p));
        drive.pointerDown(at(p));
        if (!controls.dragging) return null;
        const start = pivot.matrixWorld.clone().invert();
        const items = held().map(({ id, o }) => ({ id, world: o.matrixWorld.clone(), parent: o.parent ? o.parent.matrixWorld.clone().invert() : new Matrix4() }));
        const release = (q: ViewPointer | null) => drive.pointerUp(q ? at(q) : null);
        return {
          move: (q) => {
            drive.pointerMove(at(q, -1));
            pivot.updateMatrixWorld();
            const delta = pivot.matrixWorld.clone().multiply(start);
            store.update((s) => {
              const objects: Record<string, SceneObject> = { ...s.objects };
              for (const { id, world, parent } of items) {
                const o = s.objects[id];
                if (!o) continue;
                const position = new Vector3();
                const rotation = new Quaternion();
                const scale = new Vector3();
                parent.clone().multiply(delta).multiply(world).decompose(position, rotation, scale);
                objects[id] = { ...o, translation: position.toArray(), rotation: rotation.toArray(), scale: scale.toArray() };
              }
              return { ...s, objects };
            }, 'transform');
          },
          end: (q) => {
            release(q);
            store.commit();
          },
          cancel: () => {
            release(null);
            store.cancel();
            place();
          }
        };
      },
      dispose: () => {
        controls.detach();
        host.layer.remove(pivot, gizmo);
        // The gizmo's own parts; controls.dispose() would also unhook it from an element it was never given
        gizmo.dispose();
      }
    };
  };
