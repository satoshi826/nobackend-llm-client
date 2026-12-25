// A part of a 3D model pointed at for the next message (ModelControls.on-use.tsx): while this shows, a press on the model
// points at the part under it; its list does the same without a gesture
import { useComputed } from '@preact/signals';
import { useContext, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { MenuItem, Popover } from '../../../components/menu';
import { InPane } from '../../../components/preview/Preview';
import { Chevron, cx, Icon, IconButton } from '../../../components/ui';
import type { FileEntry } from '../../../lib/db/catalog';
import type { ModelPart } from '../../../lib/scene/named-parts';
import type { Viewing } from '../../../lib/scene/view-light';
import { currentConv, currentDraft, messages } from '../../../state/screen/open';
import { modelPathOf } from '../state/attachments';
import { keepPointed, pointedName, unpoint } from '../state/pointed';
import { pointAt } from '../state/screen/attach';
import { t } from './model-view-messages';

export const PIN = 'M12 21s-6.5-5.7-6.5-11a6.5 6.5 0 0 1 13 0c0 5.3-6.5 11-6.5 11ZM12 12.3a2.3 2.3 0 1 0 0-4.6 2.3 2.3 0 0 0 0 4.6Z';

interface Pointing {
  parts: readonly ModelPart[];
  /** The parts the next message points at */
  at: readonly ModelPart[];
  /** Whether a press on the model points */
  on: boolean;
  onToggle(on: boolean): void;
  choose(part: ModelPart): void;
}

/** A press of the model while it points: at a part (its node), at none (null), or at what has no name to say */
export function pressed(f: FileEntry, parts: readonly ModelPart[], node: number | null) {
  const part = parts.find((p) => p.node === node);
  if (part) void pointAt(f, [part.path]);
  else if (node === null) unpoint(currentConv.peek());
}

/** Pointing at a model's parts for the next message, which the view shows; undefined where the chat's model does not reach the file */
export function usePointing(f: FileEntry, parts: readonly ModelPart[], onChange: (next: Partial<Viewing>) => void): Pointing | undefined {
  const [on, setOn] = useState(false);
  const pointed = useComputed(() => currentDraft.value.pointed).value;
  const reached = useComputed(() => modelPathOf(currentConv.value.id, messages.value, f.id) !== undefined).value;
  const can = useContext(InPane) && reached && parts.length > 0;
  const at = useMemo(() => (can && pointed?.fileId === f.id ? parts.filter((p) => pointed.objects.includes(p.path)) : []), [can, pointed, f.id, parts]);
  const picks = can && on;
  useEffect(() => {
    onChange({ point: { nodes: at.map((p) => p.node), picks } });
    // oxlint-disable-next-line react/exhaustive-deps -- onChange only writes
  }, [at, picks]);
  // One the model has no longer is not asked about
  useEffect(() => keepPointed(f.id, (path) => parts.some((p) => p.path === path)), [f.id, parts]);
  return can ? { parts, at, on, onToggle: setOn, choose: (part) => pressed(f, parts, part.node) } : undefined;
}

export function PointBar({ pointing: { parts, at, onToggle, choose } }: { pointing: Pointing }) {
  const [listed, setListed] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const said = at.length ? pointedName(at.map((p) => p.path)) : t('point.hint');
  return (
    <div role="group" aria-label={t('point.label')} class="view-tool pointer-events-auto mb-2 flex h-11 items-center rounded-full">
      <button ref={opener} type="button" aria-haspopup="menu" aria-expanded={listed} class="flex h-full min-w-0 flex-1 items-center gap-1.5 rounded-full px-4 text-sm hover:bg-glass-strong" onClick={() => setListed(!listed)}>
        <span class={cx('truncate', at.length > 0 && 'font-medium text-ink-strong')}>{said}</span>
        <Chevron open={listed} />
      </button>
      <span role="status" class="sr-only">
        {said}
      </span>
      <IconButton label={t('point.end')} class="size-11 shrink-0 rounded-full!" onClick={() => onToggle(false)}>
        <Icon name="x" />
      </IconButton>
      {listed && (
        <Popover anchor={opener.current} onClose={() => setListed(false)} placement="top-start" label={t('point.label')} class="w-64">
          {/* Low, so the model stays in sight */}
          <div class="scroll-thin max-h-72 overflow-y-auto">
            {parts.map((p) => (
              <MenuItem
                key={p.node}
                checked={at.includes(p)}
                class="pointer-coarse:py-3"
                icon={<Icon name="check" class={cx('mt-0.5 size-4 shrink-0', !at.includes(p) && 'invisible')} />}
                onSelect={() => {
                  setListed(false);
                  choose(p);
                }}
              >
                <span class="block truncate" style={{ paddingLeft: `${Math.min(p.depth, 6) * 12}px` }}>
                  {p.path.split('/').at(-1)}
                </span>
              </MenuItem>
            ))}
          </div>
        </Popover>
      )}
    </div>
  );
}
