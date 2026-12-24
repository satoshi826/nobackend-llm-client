// What the model does, over the view's foot. While it works on the scene, that editing waits for it (Locked.tsx). After
// that, what it changed in its last turn: how much, a way to take it all back, and, opened, each
// thing that changed (a press shows it) and the changes not made because the user changed the same values. The marks
// on the objects are the view's (viewport/marks.tsx).
import type { ComponentChildren } from 'preact';
import { useRef, useState } from 'preact/hooks';
import { Popover } from '../../../components/menu';
import { Button, CautionDot, Chevron, Icon, IconButton, Mark } from '../../../components/ui';
import { formatNumber } from '../../../lib/i18n';
import { hexOf } from '../../../lib/scene/color';
import { displayed, namesOf, type Declined, type Owner } from '../../../lib/scene/merge';
import type { Vec3 } from '../../../lib/scene/model';
import { only } from '../../../lib/scene/selection';
import type { Changed } from '../../../lib/scene/turn';
import type { Editor } from '../core/editor';
import { kindsText, valueLabel } from '../labels';
import type { EditorStore } from '../store';
import { t } from '../texts';
import { CommandButton } from './parts';

/** Whether what was taken back is still said: until the next edit */
const justTaken = (store: EditorStore) => store.turn.value?.takenBack?.scene === store.base.value;

/** Whether the bar is over the view's foot now */
export const changesShown = (store: EditorStore) =>
  store.locked.value || (store.showing.value !== 'none' && !store.pickingFocus.value && (justTaken(store) || store.changed.value.length > 0 || store.declined.value.length > 0));

export function ModelChanges({ editor }: { editor: Editor }) {
  const { store } = editor;
  const taken = store.turn.value?.takenBack;
  const things = store.changed.value;
  const declined = store.declined.value;
  const [open, setOpen] = useState(false);
  const bar = useRef<HTMLDivElement>(null);
  if (!changesShown(store)) return null;
  if (store.locked.value)
    return (
      <Bar key="locked">
        <Mark kind="answer" class="ml-2" />
        <p class="min-w-0 py-1 pr-2 pl-1 font-medium text-ink-strong">{t('locked')}</p>
      </Bar>
    );
  const close = (
    <IconButton size="dense" label={t('close')} class="text-muted hover:text-ink" onClick={() => (store.showing.value = 'none')}>
      <Icon name="x" />
    </IconButton>
  );
  if (taken && justTaken(store))
    return (
      <Bar key="taken">
        <p class="min-w-0 flex-1 py-1 pl-2">{taken.kept ? t('changes.takenKept', { n: formatNumber(taken.kept) }) : t('changes.taken')}</p>
        {close}
      </Bar>
    );
  const n = formatNumber(things.length);
  const m = formatNumber(declined.length);
  return (
    <Bar key="changes" at={bar}>
      <button type="button" class="flex min-h-7 min-w-0 flex-1 items-center gap-1.5 rounded-[10px] px-2 text-left font-medium text-ink-strong transition-colors duration-200 hover:bg-glass-strong pointer-coarse:min-h-10" aria-haspopup="dialog" aria-expanded={open} aria-describedby={things.length && declined.length ? 'changes-not-made' : undefined} onClick={() => setOpen(!open)}>
        <Icon name="history" class="hidden size-4 shrink-0 text-muted @sm:block" />
        <span class="whitespace-nowrap">{things.length ? t('changes.count', { n }) : t('changes.declined', { m })}</span>
        {/* Without the room for the words, a dot: the list says them */}
        {things.length > 0 && declined.length > 0 && (
          <>
            <span class="hidden whitespace-nowrap text-muted @sm:inline">{t('changes.notMade', { m })}</span>
            <span class="flex @sm:hidden">
              <CautionDot id="changes-not-made" label={t('changes.notMade', { m })} />
            </span>
          </>
        )}
        <Chevron open={open} class="size-3.5 shrink-0 text-faint" />
      </button>
      {things.length > 0 && (
        <Button size="dense" variant="outline" onClick={() => store.takeBack()}>
          {t('changes.takeBack')}
        </Button>
      )}
      {close}
      {open && (
        <Popover anchor={bar.current} role="dialog" label={t('changes.title')} onClose={() => setOpen(false)} class="w-80">
          {things.length > 0 && (
            <>
              <ul aria-label={t('changes.title')}>
                {things.map((x) => (
                  <li key={`${x.of.kind}:${x.of.name ?? ''}`}>
                    <Thing editor={editor} x={x} onDone={() => setOpen(false)} />
                  </li>
                ))}
              </ul>
              <div class="px-1 pt-1.5 pb-1">
                <CommandButton editor={editor} id="changes.mark" />
              </div>
            </>
          )}
          {declined.length > 0 && <DeclinedList store={store} declined={declined} divided={things.length > 0} onDone={() => setOpen(false)} />}
        </Popover>
      )}
    </Bar>
  );
}

/** Clear of the tools at the left edge; in the middle where there is room */
function Bar({ at, children }: { at?: { current: HTMLDivElement | null }; children: ComponentChildren }) {
  return (
    <div class="@container pointer-events-none absolute right-2 bottom-2 left-14 flex justify-center pointer-coarse:left-16">
      <div ref={at} role="status" class="fade-in frosted pointer-events-auto flex max-w-full items-center gap-1 rounded-[14px] p-1 text-[13px]">
        {children}
      </div>
    </div>
  );
}

const isColor = (v: unknown): v is Vec3 => Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === 'number');

/** The objects a changed thing is: itself, or those made of the material */
function objectsOf(store: EditorStore, of: Owner): string[] {
  const names = namesOf(store.base.value);
  if (of.name === undefined) return [];
  if (of.kind === 'object') return names.objectIds.has(of.name) ? [names.objectIds.get(of.name) ?? ''] : [];
  const material = names.materialIds.get(of.name);
  return [...names.objects.keys()].filter((id) => material !== undefined && store.base.value.objects[id]?.materials.includes(material));
}

/** A thing that changed; a press selects it and turns the view to it, where it is something in the view */
function Thing({ editor, x, onDone }: { editor: Editor; x: Changed; onDone: () => void }) {
  const { store } = editor;
  const ids = objectsOf(store, x.of);
  const text = (
    <>
      <span class="min-w-0 truncate text-ink">{valueLabel(x.of, '')}</span>
      {x.color && isColor(x.color.from) && isColor(x.color.to) && (
        <span aria-hidden="true" class="flex shrink-0 items-center gap-1 text-faint">
          <Swatch color={x.color.from} />→<Swatch color={x.color.to} />
        </span>
      )}
      <span class="ml-auto shrink-0 text-xs text-muted">{kindsText(x.kinds)}</span>
    </>
  );
  if (!ids.length) return <div class="flex min-h-8 items-center gap-2 px-2.5 text-[13px]">{text}</div>;
  return (
    <button
      type="button"
      class="flex min-h-8 w-full items-center gap-2 rounded-lg px-2.5 text-left text-[13px] transition-colors duration-200 hover:bg-glass-strong pointer-coarse:min-h-10"
      onClick={() => {
        store.setSelection({ ...only(ids[0] ?? null), ids });
        store.frameSelection();
        if (x.of.kind === 'material') editor.panel.value = 'material';
        onDone();
      }}
    >
      {text}
    </button>
  );
}

const Swatch = ({ color }: { color: Vec3 }) => <span class="size-3.5 rounded-full border border-line-strong" style={{ background: hexOf(color) }} />;

/** A value as the panels show it (lib/scene/merge.ts displayed), its numbers in the UI's format */
function shownValue(of: Owner, field: string, v: unknown): string {
  const { value, unit } = displayed(of, field, v);
  const text = (x: unknown): string =>
    typeof x === 'number' ? `${formatNumber(x)}${unit === 'mm' ? ' mm' : (unit ?? '')}` : Array.isArray(x) ? `[${x.map(text).join(', ')}]` : typeof x === 'string' ? x : JSON.stringify(x);
  return text(value);
}

/** The model's changes not made: each, the user's value and the model's, and a way to make them after all */
function DeclinedList({ store, declined, divided, onDone }: { store: EditorStore; declined: readonly Declined[]; divided: boolean; onDone: () => void }) {
  return (
    <div class={divided ? 'mt-1 border-t border-line px-2.5 pt-2 pb-1' : 'px-2.5 py-1'}>
      <p class="text-[13px] text-ink">{t('changes.declinedWhy')}</p>
      <ul class="mt-1 space-y-0.5 text-xs text-muted">
        {declined.map((d) => (
          <li key={`${d.of.kind}:${d.of.name ?? ''}|${d.field}`}>
            {d.field === 'removed'
              ? t(d.mine === 'removed' ? 'changes.declinedRemoved' : 'changes.declinedKept', { what: valueLabel(d.of, d.field) })
              : t('changes.declinedRow', { what: valueLabel(d.of, d.field), mine: shownValue(d.of, d.field, d.mine), theirs: shownValue(d.of, d.field, d.theirs) })}
          </li>
        ))}
      </ul>
      {declined.some((d) => d.value) && (
        <Button size="dense" variant="outline" class="mt-2" onClick={() => (store.takeDeclined(), onDone())}>
          {t('changes.takeDeclined')}
        </Button>
      )}
    </div>
  );
}
