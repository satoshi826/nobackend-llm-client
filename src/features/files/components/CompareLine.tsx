// Where two versions of a 3D model meet in its view (ModelTabs.tsx's compare): the earlier one left of the line, the
// current one right of it. The view draws them (sandbox/view-3d.js); its handle stands above what covers the view's foot
import { useRef } from 'preact/hooks';
import { formatNumber } from '../../../lib/i18n';
import { t } from './model-view-messages';

const STEP = 0.05;
/** The handle stays whole at the view's edges */
const within = (split: number) => Math.min(0.94, Math.max(0.06, split));
const LABEL = 'view-tool absolute rounded-full px-3 py-1 text-xs';

/** split: the earlier version's share of the view's width; above, top: what covers the view's foot and head, in CSS pixels */
export function CompareLine({ split, above, top, onSplit }: { split: number; above: number; top: number; onSplit(split: number): void }) {
  const root = useRef<HTMLDivElement>(null);
  const held = useRef(false);
  const keys: Record<string, number> = { ArrowLeft: split - STEP, ArrowDown: split - STEP, ArrowRight: split + STEP, ArrowUp: split + STEP, Home: 0, End: 1 };
  return (
    <div ref={root} class="absolute inset-0">
      <span class={`${LABEL} left-3`} style={{ top: `${top + 8}px` }}>
        {t('compare.before')}
      </span>
      <span class={`${LABEL} right-3`} style={{ top: `${top + 8}px` }}>
        {t('compare.now')}
      </span>
      <div class="absolute w-px bg-white shadow-[0_0_0_1px_rgb(0_0_0/.35)]" style={{ left: `${split * 100}%`, top: `${top}px`, bottom: `${above}px` }} />
      <div
        role="slider"
        tabIndex={0}
        aria-label={t('compare.split')}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(split * 100)}
        aria-valuetext={t('compare.splitAt', { share: formatNumber(Math.round(split * 100)) })}
        class="view-tool pointer-events-auto absolute grid size-11 -translate-x-1/2 cursor-ew-resize touch-none place-items-center rounded-full [--tint:82%]"
        style={{ left: `${split * 100}%`, bottom: `${above + 8}px` }}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          held.current = true;
        }}
        onPointerMove={(e) => {
          const box = held.current && root.current?.getBoundingClientRect();
          if (box) onSplit(within((e.clientX - box.left) / box.width));
        }}
        onPointerUp={() => (held.current = false)}
        onPointerCancel={() => (held.current = false)}
        onKeyDown={(e) => {
          const next = keys[e.key];
          if (next === undefined) return;
          e.preventDefault();
          onSplit(within(next));
        }}
      >
        <svg aria-hidden="true" viewBox="0 0 24 24" class="size-5 fill-none stroke-current" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
          <path d="m9 7-5 5 5 5M15 7l5 5-5 5" />
        </svg>
      </div>
    </div>
  );
}
