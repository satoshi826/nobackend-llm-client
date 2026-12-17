// The edge of a panel on wide screens (the sidebar's right one, the pane's left one): dragged (or moved with the arrow
// keys) it sets the panel's width, saved when let go; a double click puts the default back
import { cx } from './ui';

export interface WidthBounds {
  min: number;
  max: number;
  default: number;
}

export function WidthHandle({ width, bounds, label, edge, onWidth, onSave }: { width: number; bounds: WidthBounds; label: string; edge: 'left' | 'right'; onWidth(w: number): void; onSave(w: number): void }) {
  const fit = (w: number) => Math.round(Math.max(bounds.min, Math.min(bounds.max, w)));
  // Toward the panel's outside is wider: right for the sidebar, left for the pane
  const out = edge === 'right' ? 1 : -1;
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={width}
      aria-valuemin={bounds.min}
      aria-valuemax={bounds.max}
      tabIndex={0}
      class={cx('group/edge absolute inset-y-4 z-10 hidden w-2 cursor-col-resize touch-none justify-center outline-none md:flex', edge === 'right' ? '-right-2.5' : '-left-2.5')}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        const el = e.currentTarget;
        el.setPointerCapture(e.pointerId);
        const from = e.clientX;
        let w = width;
        const move = (m: PointerEvent) => onWidth((w = fit(width + out * (m.clientX - from))));
        const up = () => {
          el.removeEventListener('pointermove', move);
          el.removeEventListener('pointerup', up);
          el.removeEventListener('pointercancel', up);
          onSave(w);
        };
        el.addEventListener('pointermove', move);
        el.addEventListener('pointerup', up);
        el.addEventListener('pointercancel', up);
      }}
      onDblClick={() => {
        onWidth(bounds.default);
        onSave(bounds.default);
      }}
      onKeyDown={(e) => {
        const by = e.key === 'ArrowLeft' ? -16 : e.key === 'ArrowRight' ? 16 : 0;
        if (!by) return;
        e.preventDefault();
        const w = fit(width + out * by);
        onWidth(w);
        onSave(w);
      }}
    >
      <span class="h-full w-0.5 rounded-full bg-transparent transition-colors group-hover/edge:bg-line-strong group-focus-visible/edge:bg-accent group-active/edge:bg-accent" />
    </div>
  );
}
