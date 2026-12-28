// Tabs (Segmented, SideTabs) and the highlight that slides to the selected item, which other lists use too
import type { RefObject } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { cx } from './cx';
import { Icon, type IconName } from './icons';

/**
 * A tab of a tab list: a press chooses it (the one already selected does nothing); the list is one stop for Tab (on the
 * selected tab), and the arrow keys along it choose the previous or next tab and keep focus on it
 */
function tabProps<T extends string>(list: RefObject<HTMLElement | null>, tabs: { id: T }[], id: T, value: T, onChange: (id: T) => void, prev: string, next: string) {
  const choose = (to: T) => to !== value && onChange(to);
  return {
    'aria-selected': id === value,
    tabIndex: id === value ? 0 : -1,
    onClick: () => choose(id),
    onKeyDown: (e: KeyboardEvent) => {
      if (e.key !== prev && e.key !== next) return;
      e.preventDefault();
      const i = tabs.findIndex((x) => x.id === value);
      const to = tabs[(i + (e.key === next ? 1 : tabs.length - 1)) % tabs.length];
      if (to) choose(to.id);
      requestAnimationFrame(() => list.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus());
    }
  };
}

/**
 * Segmented control (a few mutually exclusive choices: sidebar tabs, layouts, ranges): a sunken track whose
 * selected segment slides to the chosen item. onChange runs for another item only. Arrow keys move the choice.
 * `stretch` makes the items share the width.
 * An item with `iconOnly` shows just its icon; its label is the accessible name and the tooltip.
 */
export function Segmented<T extends string>({
  items,
  value,
  onChange,
  label,
  size = 'md',
  stretch,
  class: className
}: {
  items: { id: NoInfer<T>; label: string; icon?: IconName; iconOnly?: boolean }[];
  value: T;
  onChange(id: NoInfer<T>): void;
  label: string;
  size?: 'sm' | 'md';
  stretch?: boolean;
  class?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const box = useSelectedBox(ref, '[aria-selected="true"]');
  return (
    <div ref={ref} role="tablist" aria-label={label} class={cx('relative rounded-xl border border-line bg-sunken p-0.5', stretch ? 'flex' : 'inline-flex', className)}>
      {box && (
        <span
          aria-hidden="true"
          class="absolute top-0 left-0 rounded-[9px] border border-line bg-glass-strong shadow-sm transition-[translate,width] duration-300 ease-[cubic-bezier(.2,.8,.2,1)]"
          style={{ width: `${box.w}px`, height: `${box.h}px`, translate: `${box.x}px ${box.y}px` }}
        />
      )}
      {items.map((x) => (
        <button
          key={x.id}
          type="button"
          role="tab"
          aria-label={x.iconOnly ? x.label : undefined}
          {...tabProps(ref, items, x.id, value, onChange, 'ArrowLeft', 'ArrowRight')}
          class={cx(
            'relative z-10 flex items-center justify-center gap-1.5 whitespace-nowrap rounded-[9px]',
            size === 'sm' ? 'min-w-6 px-2 py-1 text-xs' : 'px-2.5 py-1.5 text-sm',
            stretch && 'flex-1',
            value === x.id ? 'text-ink-strong' : 'text-muted hover:text-ink'
          )}
        >
          {x.icon && <Icon name={x.icon} class={size === 'sm' ? 'size-3.5' : 'size-4'} />}
          {!x.iconOnly && x.label}
        </button>
      ))}
    </div>
  );
}

/**
 * Tabs on a line at the head of a panel of tools, of which there may be more than fit (they scroll sideways): a bar under
 * them slides to the selected one. panel: the id of the element that holds what the tab shows (role="tabpanel",
 * aria-labelledby={`${panel}-tab`})
 */
export function LineTabs<T extends string>({ tabs, value, onChange, label, panel, class: className }: { tabs: { id: NoInfer<T>; label: string }[]; value: T; onChange(id: NoInfer<T>): void; label: string; panel: string; class?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const box = useSelectedBox(ref, '[aria-selected="true"]');
  return (
    <div ref={ref} role="tablist" aria-label={label} class={cx('relative flex overflow-x-auto [scrollbar-width:none]', className)}>
      {box && <span aria-hidden="true" class="absolute bottom-0 left-0 h-0.5 rounded-full bg-accent transition-[translate,width] duration-300 ease-(--ease-out)" style={{ width: `${box.w - 20}px`, translate: `${box.x + 10}px 0` }} />}
      {tabs.map((x) => (
        <button
          key={x.id}
          type="button"
          role="tab"
          id={x.id === value ? `${panel}-tab` : undefined}
          aria-controls={x.id === value ? panel : undefined}
          {...tabProps(ref, tabs, x.id, value, onChange, 'ArrowLeft', 'ArrowRight')}
          class={cx('h-11 shrink-0 px-2.5 text-sm whitespace-nowrap', x.id === value ? 'text-ink-strong' : 'text-muted hover:text-ink')}
        >
          {x.label}
        </button>
      ))}
    </div>
  );
}

type Box = { x: number; y: number; w: number; h: number };

/** The box of the item matching `selector` inside `list`, kept as prev when unchanged (so it renders no more) */
function boxIn(list: HTMLElement | null, selector: string, prev: Box | null): Box | null {
  const el = list?.querySelector<HTMLElement>(selector);
  const next = el ? { x: el.offsetLeft, y: el.offsetTop, w: el.offsetWidth, h: el.offsetHeight } : null;
  return prev === next || (prev && next && prev.x === next.x && prev.y === next.y && prev.w === next.w && prev.h === next.h) ? prev : next;
}

/**
 * Where the item matching `selector` sits inside `ref` (a positioned element), measured after every render and
 * when `ref` changes size (the window or the sidebar resized, with no render): for a highlight that slides to the
 * selected item. null while nothing matches
 */
export function useSelectedBox(ref: RefObject<HTMLElement | null>, selector: string): Box | null {
  const [box, setBox] = useState<Box | null>(null);
  // oxlint-disable-next-line react/exhaustive-deps -- measured after every render on purpose; an unchanged box keeps the state, so it renders no more
  useLayoutEffect(() => setBox((prev) => boxIn(ref.current, selector, prev)));
  useEffect(() => {
    const list = ref.current;
    if (!list) return;
    const observer = new ResizeObserver(() => setBox((prev) => boxIn(list, selector, prev)));
    observer.observe(list);
    return () => observer.disconnect();
  }, [ref, selector]);
  return box;
}

/**
 * The background that slides to the selected row of a column (settings tabs, conversations, file views). Put it
 * first inside the column, which must be `relative isolate`; `box` comes from useSelectedBox on that column.
 */
export function RowHighlight({ box, class: className }: { box: Box | null; class?: string }) {
  if (!box) return null;
  return (
    <span
      aria-hidden="true"
      class={cx('absolute top-0 -z-10 rounded-[10px] border border-line bg-glass-strong transition-[translate,height] duration-(--swap) ease-(--ease-out)', className)}
      style={{ height: `${box.h}px`, translate: `0 ${box.y}px` }}
    />
  );
}

/** Tabs in a column (settings on wide screens): the selected tab's background slides to it */
/** Vertical tabs; a tab's `mark` is a caution dot after its label, with what it means for screen readers */
export function SideTabs<T extends string>({ tabs, value, onChange, label, class: className }: { tabs: { id: T; label: string; icon?: IconName; mark?: string | null }[]; value: T; onChange(id: T): void; label?: string; class?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const bar = useSelectedBox(ref, '[aria-selected="true"]');
  return (
    <div ref={ref} role="tablist" aria-orientation="vertical" aria-label={label} class={cx('relative isolate flex flex-col gap-0.5', className)}>
      <RowHighlight box={bar} class="inset-x-0" />
      {tabs.map((x) => (
        <button
          key={x.id}
          type="button"
          role="tab"
          aria-describedby={x.mark ? `tab-mark-${x.id}` : undefined}
          {...tabProps(ref, tabs, x.id, value, onChange, 'ArrowUp', 'ArrowDown')}
          class={cx('flex items-center gap-2 rounded-[10px] px-3 py-2 text-left text-sm', value === x.id ? 'text-ink-strong' : 'text-muted hover:text-ink')}
        >
          {x.icon && <Icon name={x.icon} class="size-4 shrink-0" />}
          {x.label}
          {x.mark && <CautionDot id={`tab-mark-${x.id}`} label={x.mark} />}
        </button>
      ))}
    </div>
  );
}

/**
 * A small caution dot beside a label (something there needs the user). Its meaning is the control's description
 * (aria-describedby={id}), not part of its name, so the control keeps the name it is found by
 */
export function CautionDot({ id, label }: { id: string; label: string }) {
  return (
    <>
      <span class="ml-auto size-2 shrink-0 rounded-full bg-warn" aria-hidden="true" data-tip={label} />
      <span id={id} hidden>
        {label}
      </span>
    </>
  );
}
