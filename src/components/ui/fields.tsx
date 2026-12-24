// Form controls: text fields, selects, search, a choice among many, the checkbox and the slider
import type { ComponentChildren, InputHTMLAttributes, SelectHTMLAttributes, TextareaHTMLAttributes } from 'preact';
import { useId, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { t } from '../messages';
import { cx } from './cx';
import { Collapse } from './disclosure';
import { Badge, Spinner } from './feedback';
import { useFocusWhen } from './hooks';
import { HelpTip } from './help';
import { Chevron, Icon } from './icons';

/** One look for every text field, text area, select and search box */
const FIELD =
  'rounded-xl border border-line bg-sunken text-ink placeholder:text-faint transition hover:border-line-strong focus:border-line-strong focus:outline-none disabled:cursor-not-allowed disabled:opacity-50';
const SELECT = 'rounded-[10px] border border-line bg-sunken text-ink transition hover:border-line-strong disabled:cursor-not-allowed disabled:opacity-50';
const fieldSize = (compact?: boolean) => (compact ? 'px-2.5 py-1 text-xs' : 'px-3 py-2 text-sm');
/** A control's attributes with a plain string class (not a signal), so cx can take it */
type FieldProps<T> = T & { class?: string; compact?: boolean };

/** Text input. `compact` for dense rows (toolbars, cards) */
export function TextField({ compact, class: className, autoFocus, ...rest }: FieldProps<InputHTMLAttributes<HTMLInputElement>>) {
  return <input ref={useFocusWhen(autoFocus)} class={cx(FIELD, fieldSize(compact), className)} {...rest} />;
}

export function TextArea({ compact, class: className, autoFocus, ...rest }: FieldProps<TextareaHTMLAttributes<HTMLTextAreaElement>>) {
  return <textarea ref={useFocusWhen(autoFocus)} class={cx(FIELD, fieldSize(compact), className)} {...rest} />;
}

export function Select({ compact, class: className, children, title, ...rest }: FieldProps<SelectHTMLAttributes<HTMLSelectElement>>) {
  return (
    <select class={cx(SELECT, compact ? 'px-2 py-1 text-xs' : 'px-2.5 py-1.5 text-sm', className)} data-tip={title} {...rest}>
      {children}
    </select>
  );
}

/**
 * Search box: a field with the search icon; `label` is its accessible name. autoFocus: only where opening the field is
 * the user's own step toward typing (a search opened from its icon)
 */
export function SearchField({ value, onInput, placeholder, label, autoFocus, class: className }: { value: string; onInput(v: string): void; placeholder: string; label: string; autoFocus?: boolean; class?: string }) {
  return (
    <label class={cx(FIELD, 'flex items-center gap-2 px-2.5 py-1.5 text-sm focus-within:border-line-strong', className)}>
      <Icon name="search" class="size-3.5 shrink-0 text-faint" />
      <input ref={useFocusWhen(autoFocus)} class="w-full min-w-0 bg-transparent outline-none placeholder:text-faint" placeholder={placeholder} value={value} onInput={(e) => onInput(e.currentTarget.value)} aria-label={label} />
    </label>
  );
}

/** One of the choices of a SearchChoice: `sub` is a quieter second part (a provider, a price); `badge` marks a kind, with what it means */
export interface Choice {
  value: string;
  label: string;
  sub?: string;
  badge?: { label: string; title: string };
}

/** A choice's name, with its badge after it */
function ChoiceName({ c }: { c: Choice }) {
  return (
    <span class="flex flex-wrap items-center gap-1.5">
      <span class="[overflow-wrap:anywhere]">{c.label}</span>
      {c.badge && <Badge title={c.badge.title}>{c.badge.label}</Badge>}
    </span>
  );
}

/**
 * The field of a choice among many: what is chosen, and the chevron that opens the list under it (a spinner in its
 * place while busy: the list is being read). Its name is `label`, then what it shows
 */
export function ChoiceField({ label, open, busy, disabled, onClick, children }: { label: string; open: boolean; busy?: boolean; disabled?: boolean; onClick(): void; children: ComponentChildren }) {
  return (
    <button type="button" disabled={disabled} aria-expanded={open} onClick={onClick} class={cx(SELECT, 'flex w-full items-center gap-2 px-2.5 py-1.5 text-left')}>
      <span class="sr-only">{label}: </span>
      <span class="min-w-0 flex-1">{children}</span>
      {busy ? <Spinner class="size-4" /> : <Chevron open={open} />}
    </button>
  );
}

/** The list a ChoiceField opens: a search (with `controls` beside it) over the options (ChoiceOption), or a line saying none matches */
export function ChoiceList({ label, query, onQuery, controls, children }: { label: string; query: string; onQuery(q: string): void; controls?: ComponentChildren; children: ComponentChildren[] }) {
  return (
    <div class="mt-1.5 space-y-1.5 rounded-xl border border-line bg-sunken p-1.5">
      <div class="flex flex-wrap gap-1.5">
        <SearchField class="min-w-40 flex-1" value={query} onInput={onQuery} placeholder={t('ui.filter')} label={t('ui.filter')} />
        {controls}
      </div>
      {/* A list of buttons, not a listbox: an option holds no control, and a button is what a press picks */}
      <ul aria-label={label} class="scroll-thin max-h-72 overflow-y-auto">
        {children}
        {!children.length && <li class="px-2 py-3 text-xs text-muted">{t('ui.noMatch')}</li>}
      </ul>
    </div>
  );
}

/** One option of a ChoiceList, marked while it is the one chosen */
export function ChoiceOption({ selected, onClick, class: className, children }: { selected: boolean; onClick(): void; class?: string; children: ComponentChildren }) {
  return (
    <li class={className}>
      <button type="button" aria-current={selected || undefined} onClick={onClick} class={cx('flex w-full items-start gap-2 rounded-lg px-2 py-1.5 text-left', selected ? 'bg-glass-strong' : 'hover:bg-glass')}>
        <span class="min-w-0 flex-1">{children}</span>
        {selected && <Icon name="check" class="mt-0.5 size-4 shrink-0 text-ink-strong" />}
      </button>
    </li>
  );
}

/**
 * A choice among many (hundreds of models): the chosen one shows as a field; opening it shows, in place, a search and
 * the list to pick from. A drop-down of hundreds of entries cannot be searched and is hard to scroll on a phone
 */
export function SearchChoice({
  label,
  value,
  choices,
  onChange,
  disabled,
  controls
}: {
  label: string;
  value: string;
  choices: Choice[];
  onChange(value: string): void;
  disabled?: boolean;
  /** Beside the search: what orders the list */
  controls?: ComponentChildren;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const current = choices.find((c) => c.value === value);
  const words = q.trim().toLowerCase();
  const shown = words ? choices.filter((c) => `${c.label} ${c.sub ?? ''} ${c.badge?.label ?? ''}`.toLowerCase().includes(words)) : choices;
  const pick = (v: string) => {
    if (v !== value) onChange(v);
    setOpen(false);
    setQ('');
  };
  return (
    <div class={cx('text-sm', disabled && 'opacity-50')}>
      <ChoiceField label={label} open={open} disabled={disabled} onClick={() => setOpen(!open)}>
        {current ? <ChoiceName c={current} /> : <span class="block [overflow-wrap:anywhere]">{value}</span>}
        {current?.sub && <span class="block text-xs text-muted">{current.sub}</span>}
      </ChoiceField>
      <Collapse open={open}>
        <ChoiceList label={label} query={q} onQuery={setQ} controls={controls}>
          {shown.map((c) => (
            <ChoiceOption key={c.value} selected={c.value === value} onClick={() => pick(c.value)}>
              <ChoiceName c={c} />
              {c.sub && <span class="block text-xs text-muted">{c.sub}</span>}
            </ChoiceOption>
          ))}
        </ChoiceList>
      </Collapse>
    </div>
  );
}

/**
 * A checkbox in the app's look (the browser's own box does not fit the glass). Controlled: `checked` is the truth
 * and is put back into the DOM after every render, since the browser flips the box on click before onChange
 * decides (a Shift-click may select a range and keep it checked). onChange gets the click, for Shift / Ctrl.
 * With children it is a labelled row; without, `label` names it. round: the selection mark on cards.
 */
export function Checkbox({
  checked,
  onChange,
  label,
  round,
  disabled,
  class: className,
  children
}: {
  checked: boolean;
  onChange(next: boolean, e: MouseEvent): void;
  label?: string;
  round?: boolean;
  disabled?: boolean;
  class?: string;
  children?: ComponentChildren;
}) {
  const ref = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    if (ref.current && ref.current.checked !== checked) ref.current.checked = checked;
  });
  return (
    <label class={cx('inline-flex items-start gap-2', disabled ? 'cursor-not-allowed opacity-50' : 'cursor-pointer', className)} onClick={(e) => e.stopPropagation()}>
      <span class={cx('relative grid shrink-0 place-items-center', round ? 'size-5' : 'mt-0.5 size-4')}>
        <input
          ref={ref}
          type="checkbox"
          class={cx(
            'peer absolute inset-0 m-0 cursor-[inherit] appearance-none border transition duration-200 checked:border-accent checked:bg-accent',
            round ? 'rounded-full border-white/70 bg-black/45' : 'rounded-[5px] border-line-strong bg-sunken hover:border-ink/50'
          )}
          checked={checked}
          disabled={disabled}
          aria-label={children ? undefined : label}
          onClick={(e) => onChange(!checked, e)}
        />
        <Icon name="check" class={cx('pointer-events-none relative text-accent-ink opacity-0 transition-opacity peer-checked:opacity-100', round ? 'size-3.5' : 'size-3')} />
      </span>
      {children}
    </label>
  );
}

/**
 * A slider's track alone, for where its value is told beside it another way (a clip's time line): the filled part
 * follows the value (`--fill`). onInput fires while dragging
 */
export function SliderTrack({ value, min, max, class: className, ...rest }: { value: number; min: number; max: number; class?: string } & Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'role' | 'style' | 'value' | 'min' | 'max' | 'class'>) {
  const fill = max > min ? ((Math.min(max, Math.max(min, value)) - min) / (max - min)) * 100 : 0;
  return <input type="range" class={cx('slider', className)} min={min} max={max} value={value} style={{ '--fill': `${fill}%` }} {...rest} />;
}

/**
 * Slider: a label with the current value on one line, the track below; the knob grows on hover and while dragged. onChange fires while dragging.
 * format: how the value is shown (default: the number itself).
 */
export function Slider({
  label,
  value,
  min,
  max,
  step = 1,
  onChange,
  format,
  desc,
  help,
  disabled,
  class: className
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange(v: number): void;
  format?(v: number): string;
  desc?: string;
  /** What is needed but long, or needed only once, behind a help button beside the label */
  help?: string;
  disabled?: boolean;
  class?: string;
}) {
  const shown = format ? format(value) : String(value);
  const id = useId();
  return (
    <div data-tip-around class={cx('block text-sm', disabled && 'cursor-not-allowed opacity-50', className)}>
      <span class="flex items-baseline justify-between gap-3">
        <span class="flex items-center gap-1">
          <label for={id}>{label}</label>
          {help && <HelpTip label={label} text={help} />}
        </span>
        <span class="text-xs tabular-nums text-muted">{shown}</span>
      </span>
      <SliderTrack
        id={id}
        aria-describedby={desc ? `${id}-desc` : undefined}
        class="mt-2"
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        aria-valuetext={shown}
        onInput={(e) => onChange(Number(e.currentTarget.value))}
      />
      {desc && (
        <span id={`${id}-desc`} class="mt-1 block text-xs text-muted">
          {desc}
        </span>
      )}
    </div>
  );
}
