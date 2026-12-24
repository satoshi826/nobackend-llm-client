// The sides of a 3D model one touch away (ModelControls.on-use.tsx): a small cube, seen from the corner the model is first seen
// from. The face the model is seen from offers the opposite side
import { cx } from '../../../components/ui';
import type { Turn } from '../../../lib/scene/view-light';
import { t } from './model-view-messages';

type Side = Exclude<Turn, 'reset'>;

/** Each face in a box of its own (percents of an 80 × 92 px cube), and the side behind it */
const FACES: { side: Side; behind: Side; box: string; shape: string }[] = [
  { side: 'top', behind: 'bottom', box: 'inset-x-0 top-0 h-1/2', shape: '[clip-path:polygon(50%_0,100%_50%,50%_100%,0_50%)]' },
  { side: 'front', behind: 'back', box: 'left-0 top-1/4 h-3/4 w-1/2', shape: '[clip-path:polygon(0_0,100%_33.3%,100%_100%,0_66.7%)]' },
  { side: 'right', behind: 'left', box: 'right-0 top-1/4 h-3/4 w-1/2', shape: '[clip-path:polygon(0_33.3%,100%_0,100%_66.7%,0_100%)]' }
];

export function SideCube({ side, onTurn, class: className }: { side?: Turn; onTurn(to: Turn): void; class?: string }) {
  return (
    <div role="group" aria-label={t('turn.label')} class={cx('absolute h-23 w-20', className)}>
      {FACES.map((f) => {
        const to = side === f.side ? f.behind : f.side;
        return (
          <button
            key={f.side}
            type="button"
            class={cx('pointer-events-auto absolute flex items-center justify-center text-[11px] text-ink transition-colors duration-200 [background:color-mix(in_srgb,var(--bg)_55%,transparent)] hover:text-ink-strong hover:[background:color-mix(in_srgb,var(--bg)_35%,transparent)] focus-visible:bg-accent! focus-visible:text-accent-ink', f.box, f.shape)}
            onClick={() => onTurn(to)}
          >
            {t(`turn.${to}`)}
          </button>
        );
      })}
      <svg aria-hidden="true" viewBox="0 0 80 92" class="pointer-events-none absolute inset-0 fill-none stroke-ink/35" stroke-linejoin="round">
        <path d="M40 .5 79.5 23v46L40 91.5.5 69V23zM.5 23 40 46l39.5-23M40 46v45.5" />
      </svg>
    </div>
  );
}
