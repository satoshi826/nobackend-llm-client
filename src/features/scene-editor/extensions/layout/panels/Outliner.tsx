// The scene's objects as a tree: a press selects one, with Shift or mod adds it or takes it out; the parts of an
// object open under its chevron
import type { JSX } from 'preact';
import { useState } from 'preact/hooks';
import { Chevron, cx, IconPath } from '../../../../../components/ui';
import type { SceneObject, SceneState } from '../../../../../lib/scene/model';
import { only, toggled } from '../../../../../lib/scene/selection';
import { bonesIn } from '../../../../../lib/scene/skeleton';
import { ICONS } from '../../../icons';
import type { EditorStore } from '../../../store';
import { t } from '../../../texts';

/** The objects above an object, nearest last */
function above(state: SceneState, id: string | null): string[] {
  const out: string[] = [];
  for (let at = id ? state.objects[id]?.parent : null; at; at = state.objects[at]?.parent) out.unshift(at);
  return out;
}

/** What an object is, by what it holds */
const iconOf = (o: SceneObject, bone: boolean) => (o.mesh ? ICONS.mesh : o.light ? ICONS.lamp : o.lens ? ICONS.camera : bone ? ICONS.bone : ICONS.group);

export function Outliner({ store }: { store: EditorStore }) {
  const state = store.scene.value;
  const selection = store.selection.value;
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  // The way to the active object stays open, so it can be seen in the tree
  const shown = new Set([...open, ...above(state, selection.active)]);
  const toggle = (id: string) => setOpen(new Set(shown.has(id) ? [...shown].filter((x) => x !== id) : [...shown, id]));
  const bones = bonesIn(state);
  const rows: JSX.Element[] = [];
  const visit = (id: string, depth: number) => {
    const o = state.objects[id];
    if (!o) return;
    const parts = o.children.length > 0;
    const on = selection.ids.includes(id);
    rows.push(
      <li key={id} class="flex items-center" style={{ paddingLeft: `${depth * 14}px` }}>
        <button
          type="button"
          aria-pressed={on}
          // The active one, which the panels show, is ringed among those selected
          class={cx('flex h-6 min-w-0 flex-1 items-center gap-2 rounded-md px-2 text-left text-[13px] transition-colors duration-200 pointer-coarse:h-9', on ? 'bg-glass-strong text-ink-strong' : 'text-ink hover:bg-glass', selection.active === id && 'ring-1 ring-line ring-inset')}
          onClick={(e) => store.setSelection(e.shiftKey || e.metaKey || e.ctrlKey ? toggled(selection, id) : only(id))}
        >
          <IconPath d={iconOf(o, bones.has(id)).d} class="size-3.5 shrink-0 text-faint" />
          <span class={cx('truncate', !o.visible && 'text-faint')} data-tip={o.name}>
            {o.name}
          </span>
          {o.fixedTo && (
            <span class="ml-auto shrink-0 text-faint" role="img" aria-label={`${t('object.fixedTo')}: ${t(o.fixedTo === 'camera' ? 'camera.shot' : 'light.sun')}`} data-tip={`${t('object.fixedTo')}: ${t(o.fixedTo === 'camera' ? 'camera.shot' : 'light.sun')}`}>
              <IconPath d={(o.fixedTo === 'camera' ? ICONS.camera : ICONS.sun).d} class="size-3.5" />
            </span>
          )}
        </button>
        {parts && (
          <button type="button" aria-expanded={shown.has(id)} aria-label={t('outliner.parts', { name: o.name })} class="grid size-6 shrink-0 place-items-center rounded-md hover:bg-glass-strong pointer-coarse:size-9" onClick={() => toggle(id)}>
            <Chevron open={shown.has(id)} />
          </button>
        )}
      </li>
    );
    if (parts && shown.has(id)) o.children.forEach((c) => visit(c, depth + 1));
  };
  state.roots.forEach((r) => visit(r, 0));
  return (
    <ul aria-label={t('outliner.title')}>
      {rows}
    </ul>
  );
}
