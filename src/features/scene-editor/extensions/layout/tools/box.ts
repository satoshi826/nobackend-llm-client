// Selecting by drawing a rectangle on the view: what it meets is selected (added, with Shift or mod). A press that
// does not move still selects what is under it.
import { added, NOTHING } from '../../../../../lib/scene/selection';
import type { ToolHost, ToolView } from '../../../core/editor';

export const boxSelect = (host: ToolHost): ToolView => ({
  press: (p) => {
    const rect = document.createElement('div');
    rect.className = 'pointer-events-none absolute rounded-sm border border-accent bg-accent-soft';
    host.dom.append(rect);
    const draw = (to: { x: number; y: number }) => {
      Object.assign(rect.style, { left: `${Math.min(p.x, to.x)}px`, top: `${Math.min(p.y, to.y)}px`, width: `${Math.abs(to.x - p.x)}px`, height: `${Math.abs(to.y - p.y)}px` });
    };
    draw(p);
    return {
      click: true,
      move: draw,
      end: (q) => {
        rect.remove();
        const { store } = host.editor;
        const ids = host.objectsIn(p, q);
        store.setSelection(added(p.extend ? store.selection.value : NOTHING, ids));
      },
      cancel: () => rect.remove()
    };
  },
  dispose: () => undefined
});
