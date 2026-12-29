// What a .blend holds that its view cannot show, over the view: one quiet line, which opens to the list by kind
import { useState } from 'preact/hooks';
import { Chevron, Collapse } from '../../../components/ui';
import { formatNumber } from '../../../lib/i18n';
import type { Lost } from '../../../lib/sandbox/blend-view.on-use';
import { t } from './model-view-messages';

const LABELS: Record<Lost['kind'], () => string> = {
  modifier: () => t('lost.modifier'),
  nodes: () => t('lost.nodes'),
  material: () => t('lost.material'),
  object: () => t('lost.object'),
  light: () => t('lost.light'),
  motion: () => t('lost.motion'),
  constraint: () => t('lost.constraint'),
  physics: () => t('lost.physics'),
  picture: () => t('lost.picture'),
  font: () => t('lost.font'),
  world: () => t('lost.world')
};

export function LostLine({ lost }: { lost: readonly Lost[] }) {
  const [open, setOpen] = useState(false);
  const kinds = [...new Set(lost.map((x) => x.kind))];
  return (
    <div class="view-tool pointer-events-auto mb-2 w-fit max-w-full overflow-hidden rounded-[18px] text-[13px] [--tint:82%]">
      <button type="button" aria-expanded={open} class="flex min-h-9 w-full items-center justify-between gap-2 px-4 py-1.5 text-left text-muted transition-colors hover:bg-glass-strong" onClick={() => setOpen(!open)}>
        {t('lost.count', { n: formatNumber(lost.length) })}
        <Chevron open={open} />
      </button>
      <Collapse open={open}>
        <dl tabIndex={0} class="scroll-thin -outline-offset-2! rounded-b-[17px] max-h-[min(14rem,40cqh)] overflow-y-auto border-t border-line px-4 py-2.5 [overflow-wrap:anywhere]">
          {kinds.map((kind) => (
            <div key={kind} class="py-1">
              <dt class="text-xs text-muted">{LABELS[kind]()}</dt>
              {lost.map((x) => x.kind === kind && <dd key={x.name}>{x.name}</dd>)}
            </div>
          ))}
        </dl>
      </Collapse>
    </div>
  );
}
