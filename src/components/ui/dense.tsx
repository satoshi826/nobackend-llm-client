// The parts of a tool workspace (the scene editor): panes edge to edge, sections that fold, rows of a label column and
// a control column, numbers dragged or typed, dividers that resize. 24 px rows on a fine pointer, 32 on a coarse one.
import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { cx } from './cx';
import { Collapse } from './disclosure';
import { HelpTip } from './help';
import { Chevron } from './icons';

/**
 * A pane's heading: its icon and name (what the pane is), then, quieter, what it shows now (the selected object), and
 * its actions at the right. The strongest line of a pane; sections and rows sit under it.
 */
export function PaneHead({ icon, title, detail, children }: { icon?: ComponentChildren; title: string; detail?: string; children?: ComponentChildren }) {
  return (
    <div class="flex h-9 shrink-0 items-center gap-2 border-b border-line pr-1.5 pl-3">
      {icon && <span class="shrink-0 text-muted [&>svg]:size-4">{icon}</span>}
      <h2 class="flex min-w-0 flex-1 items-baseline gap-2">
        <span class="shrink-0 text-[13px] font-semibold text-ink-strong">{title}</span>
        {detail && <span class="truncate text-xs text-muted">{detail}</span>}
      </h2>
      {children}
    </div>
  );
}

/**
 * A group of rows under a heading that folds it (the chevron at the right end), divided from the next by a line. Its
 * rows share one label column, as wide as the longest name up to 45 % of the row, so names are not cut short
 * where there is room; what is not a row takes the whole width. Rows stop at 36 rem, so a control is not stretched
 * across a wide pane.
 */
export function Section({ title, defaultOpen = true, openWhen, children }: { title: string; defaultOpen?: boolean; /** Opens it as it turns true (a search that leads into it) */ openWhen?: boolean; children: ComponentChildren }) {
  const [open, setOpen] = useState(defaultOpen);
  useEffect(() => {
    if (openWhen) setOpen(true);
  }, [openWhen]);
  return (
    <section class="border-b border-line">
      <h3>
        <button type="button" aria-expanded={open} class="flex h-8 w-full items-center gap-2 px-3 text-left text-xs font-medium text-ink transition-colors duration-200 hover:bg-glass pointer-coarse:h-10" onClick={() => setOpen(!open)}>
          <span class="min-w-0 flex-1 truncate">{title}</span>
          <Chevron open={open} />
        </button>
      </h3>
      <Collapse open={open} class="@container grid max-w-[36rem] grid-cols-[fit-content(55%)_minmax(0,1fr)] gap-x-3 gap-y-1 px-3 pb-3 [&>*]:col-span-2">
        {children}
      </Collapse>
    </section>
  );
}

/**
 * A setting: its name in the section's label column, its control in the other. `field` names the row for the command
 * search, which takes the user to it. A wide control (`below`) takes the whole row under the name; one that needs
 * about 14 rem (three numbers) goes under it only where the section is narrower than the name and that would take
 * (`below="narrow"`). `mark` stands at the label column's far edge, next to the control, so that the control keeps its
 * width. Its control is marked `data-edits`, by which a workspace that takes no edits for a while stops it, unless it
 * only chooses what is shown (`edits={false}`).
 */
export function PropRow({ label, field, help, below, mark, edits = true, children }: { label: string; field?: string; help?: string; below?: boolean | 'narrow'; mark?: ComponentChildren; edits?: boolean; children: ComponentChildren }) {
  return (
    <div
      data-field={field}
      class={cx('min-w-0', below === true ? 'space-y-1 py-0.5' : 'grid grid-cols-subgrid items-center', below === 'narrow' && '@max-[24rem]:block @max-[24rem]:space-y-1 @max-[24rem]:py-0.5')}
    >
      <span class="flex min-h-6 min-w-0 items-center gap-1 text-xs text-muted pointer-coarse:min-h-8">
        <span class="min-w-0 break-words">{label}</span>
        {help && <HelpTip label={label} text={help} />}
        {mark && <span class="ml-auto flex shrink-0">{mark}</span>}
      </span>
      <div class="min-w-0" data-edits={edits || undefined}>
        {children}
      </div>
    </div>
  );
}

const AXIS = { x: 'text-axis-x', y: 'text-axis-y', z: 'text-axis-z' } as const;
const FIELD = 'relative flex h-6 w-full min-w-0 items-center gap-1 overflow-hidden rounded-md border border-line bg-sunken px-1.5 text-xs tabular-nums pointer-coarse:h-8';

const clamp = (v: number, min = -Infinity, max = Infinity) => Math.min(max, Math.max(min, v));
const plain = (v: number, digits: number) => String(Math.round(v * 10 ** digits) / 10 ** digits);

/**
 * A number to drag or type: dragged sideways it changes by `step` a pixel (a tenth of that with Shift), or across its
 * width when it has both ends, which its fill shows; pressed without a drag, or Enter, it becomes a field to type in.
 * Arrow keys step it. `axis` marks it X, Y or Z in that axis's colour.
 */
export function NumberField({
  label,
  value,
  onChange,
  min,
  max,
  step = 0.01,
  digits = 3,
  unit,
  format,
  axis
}: {
  /** Its accessible name (the row's label, with the axis) */
  label: string;
  value: number;
  onChange: (v: number) => void;
  min?: number;
  max?: number;
  step?: number;
  digits?: number;
  unit?: string;
  format?: (v: number) => string;
  axis?: 'x' | 'y' | 'z';
}) {
  const [editing, setEditing] = useState(false);
  const drag = useRef<{ id: number; x: number; value: number; moved: boolean; width: number } | null>(null);
  const ranged = min !== undefined && max !== undefined && Number.isFinite(min) && Number.isFinite(max);
  const set = (v: number) => onChange(clamp(v, min, max));
  const shown = format ? format(value) : plain(value, digits);
  if (editing)
    return (
      <input
        type="text"
        inputMode="decimal"
        aria-label={label}
        class={cx(FIELD, 'text-ink outline-none focus:border-line-strong')}
        defaultValue={plain(value, digits)}
        ref={(el) => {
          if (el && document.activeElement !== el) {
            el.focus();
            el.select();
          }
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur();
          if (e.key === 'Escape') {
            // Leaves the number as it was: what was typed is put back before the field goes (and may blur as it goes)
            e.stopPropagation();
            e.currentTarget.value = plain(value, digits);
            setEditing(false);
          }
        }}
        onBlur={(e) => {
          // A number left as it was is no change (nor a step to undo)
          const typed = e.currentTarget.value;
          const v = Number(typed.replace(',', '.'));
          if (typed.trim() !== '' && typed !== plain(value, digits) && Number.isFinite(v)) set(v);
          setEditing(false);
        }}
      />
    );
  return (
    <div
      role="slider"
      tabIndex={0}
      aria-label={label}
      aria-valuenow={value}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuetext={unit ? `${shown} ${unit}` : shown}
      class={cx(FIELD, 'cursor-ew-resize touch-pan-y select-none outline-none hover:border-line-strong focus-visible:border-line-strong')}
      onPointerDown={(e) => {
        if (drag.current && !e.isPrimary) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { id: e.pointerId, x: e.clientX, value, moved: false, width: e.currentTarget.clientWidth };
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (d?.id !== e.pointerId) return;
        const dx = e.clientX - d.x;
        if (!d.moved && Math.abs(dx) < 3) return;
        d.moved = true;
        const fine = e.shiftKey ? 0.1 : 1;
        set(ranged ? d.value + (dx / d.width) * (max - min) * fine : d.value + dx * step * fine);
      }}
      onPointerUp={(e) => {
        if (drag.current?.id !== e.pointerId) return;
        if (!drag.current.moved) setEditing(true);
        drag.current = null;
      }}
      onPointerCancel={(e) => {
        if (drag.current?.id === e.pointerId) drag.current = null;
      }}
      onKeyDown={(e) => {
        const by = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[e.key];
        if (by !== undefined) {
          e.preventDefault();
          set(value + by * step * (e.shiftKey ? 10 : 1));
        } else if (e.key === 'Enter') setEditing(true);
      }}
    >
      {ranged && <span aria-hidden="true" class="pointer-events-none absolute inset-y-0 left-0 bg-glass-strong" style={{ width: `${clamp((value - min) / (max - min), 0, 1) * 100}%` }} />}
      {axis && <b class={cx('relative text-[11px] font-semibold', AXIS[axis])}>{axis.toUpperCase()}</b>}
      <span class="relative ml-auto truncate text-ink">{shown}</span>
      {unit && <span class="relative text-faint">{unit}</span>}
    </div>
  );
}

/** Three numbers, x, y and z, each in its axis's colour */
export function Vec3Field({ label, value, onChange, step, digits, format }: { label: string; value: readonly [number, number, number]; onChange: (v: [number, number, number]) => void; step?: number; digits?: number; format?: (v: number) => string }) {
  const set = (i: number, v: number) => onChange([i === 0 ? v : value[0], i === 1 ? v : value[1], i === 2 ? v : value[2]]);
  return (
    <div class="grid grid-cols-3 gap-1">
      {(['x', 'y', 'z'] as const).map((axis, i) => (
        <NumberField key={axis} label={`${label} ${axis.toUpperCase()}`} axis={axis} value={value[i] ?? 0} onChange={(v) => set(i, v)} step={step} digits={digits} format={format} />
      ))}
    </div>
  );
}

/** A colour (#rrggbb) to pick with the browser's picker, its value written in it */
export function ColorField({ label, value, onChange }: { label: string; value: string; onChange: (hex: string) => void }) {
  return (
    <label class={cx(FIELD, 'cursor-pointer hover:border-line-strong')}>
      <span aria-hidden="true" class="size-3.5 shrink-0 rounded-sm border border-line" style={{ background: value }} />
      <span class="ml-auto font-mono text-[11px] text-muted">{value}</span>
      <input type="color" aria-label={label} class="absolute inset-0 cursor-pointer opacity-0" value={value} onInput={(e) => onChange(e.currentTarget.value)} />
    </label>
  );
}

/**
 * The line between two panes, dragged to resize them (it follows the pointer) or moved with the arrow keys. `value` is
 * the size it sets; `grows` is the way the pointer moves to make it larger.
 */
export function Divider({ label, orientation, value, min, max, grows, onChange }: { label: string; orientation: 'vertical' | 'horizontal'; value: number; min: number; max: number; grows: 'left' | 'right' | 'up' | 'down'; onChange: (v: number) => void }) {
  const start = useRef<{ id: number; at: number; value: number } | null>(null);
  const end = (e: PointerEvent) => {
    if (start.current?.id === e.pointerId) start.current = null;
  };
  const sign = grows === 'right' || grows === 'down' ? 1 : -1;
  const across = orientation === 'vertical';
  return (
    <div
      role="separator"
      tabIndex={0}
      aria-label={label}
      aria-orientation={orientation}
      aria-valuenow={Math.round(value)}
      aria-valuemin={min}
      aria-valuemax={max}
      class={cx(
        'group relative z-10 shrink-0 touch-none outline-none',
        across ? '-mx-[3px] w-[7px] cursor-col-resize' : '-my-[3px] h-[7px] cursor-row-resize'
      )}
      onPointerDown={(e) => {
        if (start.current && !e.isPrimary) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        start.current = { id: e.pointerId, at: across ? e.clientX : e.clientY, value };
      }}
      onPointerMove={(e) => {
        const s = start.current;
        if (s?.id === e.pointerId) onChange(clamp(s.value + sign * ((across ? e.clientX : e.clientY) - s.at), min, max));
      }}
      onPointerUp={end}
      onPointerCancel={end}
      onKeyDown={(e) => {
        const keys: Record<string, number> = across ? { ArrowLeft: -1, ArrowRight: 1 } : { ArrowUp: -1, ArrowDown: 1 };
        const by = keys[e.key];
        if (by === undefined) return;
        e.preventDefault();
        onChange(clamp(value + sign * by * 16, min, max));
      }}
    >
      <span aria-hidden="true" class={cx('absolute bg-line transition-colors duration-200 group-hover:bg-line-strong group-focus-visible:bg-line-strong', across ? 'inset-y-0 left-[3px] w-px' : 'inset-x-0 top-[3px] h-px')} />
    </div>
  );
}
