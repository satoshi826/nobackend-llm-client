// The scene's objects as a tree: a press selects one; the parts of an object open under its chevron
import type { JSX } from 'preact';
import { useState } from 'preact/hooks';
import { Chevron, cx, EmptyState, Icon } from '../../../components/ui';
import type { SceneState } from '../../../lib/scene/model';
import { t } from '../texts';
import type { EditorStore } from '../store';

/** The objects above an object, nearest last */
function above(state: SceneState, id: string | null): string[] {
  const out: string[] = [];
  for (let at = id ? state.objects[id]?.parent : null; at; at = state.objects[at]?.parent) out.unshift(at);
  return out;
}

export function Outliner({ store }: { store: EditorStore }) {
  const state = store.scene.value;
  const selected = store.selected.value;
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  if (state.roots.length === 0)
    return (
      <EmptyState icon="files" compact>
        {t('outliner.empty')}
      </EmptyState>
    );
  // The way to the selected object stays open, so it can be seen in the tree
  const shown = new Set([...open, ...above(state, selected)]);
  const toggle = (id: string) => setOpen(new Set(shown.has(id) ? [...shown].filter((x) => x !== id) : [...shown, id]));
  const rows: JSX.Element[] = [];
  const visit = (id: string, depth: number) => {
    const o = state.objects[id];
    if (!o) return;
    const parts = o.children.length > 0;
    rows.push(
      <li key={id} class="flex items-center" style={{ paddingLeft: `${depth * 14}px` }}>
        <button
          type="button"
          aria-current={selected === id ? 'true' : undefined}
          class={cx('flex min-w-0 flex-1 items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm transition duration-200 active:scale-[.97]', selected === id ? 'bg-accent-soft text-ink-strong' : 'text-ink hover:bg-glass-strong')}
          onClick={() => store.select(id)}
        >
          <Icon name={o.mesh ? 'file' : 'folder'} class="size-3.5 shrink-0 text-faint" />
          <span class="truncate" data-tip={o.name}>
            {o.name}
          </span>
        </button>
        {parts && (
          <button type="button" aria-expanded={shown.has(id)} aria-label={t('outliner.parts', { name: o.name })} class="grid size-7 shrink-0 place-items-center rounded-lg hover:bg-glass-strong" onClick={() => toggle(id)}>
            <Chevron open={shown.has(id)} />
          </button>
        )}
      </li>
    );
    if (parts && shown.has(id)) o.children.forEach((c) => visit(c, depth + 1));
  };
  state.roots.forEach((r) => visit(r, 0));
  return (
    <ul class="space-y-0.5" aria-label={t('outliner.title')}>
      {rows}
    </ul>
  );
}
