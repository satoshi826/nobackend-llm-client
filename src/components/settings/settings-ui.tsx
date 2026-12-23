// Building blocks of the settings screen, shared with the settings tabs that features register
import type { ComponentChildren } from 'preact';
import { isOneOf } from '../../lib/parse';
import { PERMISSIONS, type Permission } from '../../lib/tools/types';
import { keyStatus } from '../../state/keys';
import { modelKey, providerById, visibleModels } from '../../state/models';
import { saveSettings, settings } from '../../state/settings';
import { useId, useRef } from 'preact/hooks';
import { reflow } from '../../state/screen/motion';
import { HelpTip, SearchChoice, Select, cx, type Choice } from '../ui';
import { t } from '../messages';
import { formatUsd } from '../../lib/i18n';
import { arrangeModels, type ModelSort } from '../../lib/model-list';
import { ModelSortSelect } from '../ModelSortSelect';

/** Label of a permission choice (call it at render time: the language can change) */
const permLabel = (p: Permission): string => t(`perm.${p}`);

// ---- Grouped lists: each group of settings is one card, its rows divided by lines ----
// A hint stays in view only when it is short and needed to choose right every time (a warning, a cost, a consequence
// the user would not expect); what is needed but long, or needed only once (how it works, why, edge cases), is `help`,
// behind the help button beside the name (docs/design-system.md "Settings are grouped lists")

/** A setting's name with its help button after its last word */
function Name({ label, help, class: className }: { label: string; help?: string; class?: string }) {
  return (
    <div class={className}>
      {label}
      {help && <HelpTip label={label} text={help} class="ml-1" />}
    </div>
  );
}

/**
 * A group of settings: its heading (with help beside it) and a short note above, the rows in one card (divided by
 * lines), and a footnote below. Groups are kept well apart, so where one ends is seen before anything is read
 */
export function Group({ title, note, help, footer, children }: { title?: string; note?: ComponentChildren; help?: string; footer?: ComponentChildren; children: ComponentChildren }) {
  return (
    <section data-reflow>
      {(title || note) && (
        <div data-tip-around>
          {/* The help button beside the heading, not in it: a heading is read by its words */}
          {title && (
            <div class="flex items-center gap-1 px-1">
              <h3 class="text-sm font-semibold text-ink-strong">{title}</h3>
              {help && <HelpTip label={title} text={help} />}
            </div>
          )}
          {note && <p class="mt-1 px-1 text-xs leading-5 text-muted">{note}</p>}
        </div>
      )}
      <div class="mt-2.5 divide-y divide-line rounded-2xl border border-line bg-glass">{children}</div>
      {footer && <p class="mt-2 px-1 text-xs leading-5 text-muted">{footer}</p>}
    </section>
  );
}

/**
 * One setting in a group: its name (with help beside it, and a short hint) on the left, its control on the right, or
 * on a line of its own at the right when the row is too narrow for both (a phone, a recessed row); a control too wide
 * for that (a model choice, a text, a picker) goes `below`, the row's full width. A row of only `below` holds a
 * control that names itself (a slider with its label, a set of swatches under the group's heading)
 */
export function Row({ label, hint, help, control, below, disabled }: { label?: string; hint?: string; help?: string; control?: ComponentChildren; below?: ComponentChildren; disabled?: boolean }) {
  return (
    <div data-tip-around data-reflow class={cx('px-4 py-3', disabled && 'opacity-50')}>
      {(label || hint || control) && (
        <div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <div class="min-w-0 flex-[1_1_8rem]">
            {label && <Name label={label} help={help} class="text-sm text-ink" />}
            {hint && <div class="mt-0.5 text-xs leading-5 text-muted">{hint}</div>}
          </div>
          {control && <div class="ml-auto shrink-0">{control}</div>}
        </div>
      )}
      {below && <div class={label || hint || control ? 'mt-2.5' : undefined}>{below}</div>}
    </div>
  );
}

/** Settings that go with the one above them, recessed under it */
function Recessed({ children }: { children: ComponentChildren }) {
  return <div class="divide-y divide-line rounded-xl bg-sunken [&>div]:px-3">{children}</div>;
}

/**
 * A setting turned on or off, in a group: its name (with help beside it) and hint name the switch. What only matters
 * while it is on (children) opens under it, recessed, and is not shown while it is off. Turned by a press, what it
 * shows or hides moves the rest (`reflow`)
 */
export function ToggleRow({ checked, onChange, label, hint, help, children }: { checked: boolean; onChange(v: boolean): void; label: string; hint?: string; help?: string; children?: ComponentChildren }) {
  const id = useId();
  const row = useRef<HTMLDivElement>(null);
  return (
    <div ref={row} data-reflow class="px-4 py-3">
      {/* Two labels name the switch (its name, then its hint); the help button stands outside them, so it is not read
          as part of the name and pressing it leaves the switch as it is */}
      <div data-tip-around class="flex items-start justify-between gap-4">
        <span class="min-w-0">
          <span class="block text-sm text-ink">
            <label for={id} class="cursor-pointer">
              {label}
            </label>
            {help && <HelpTip label={label} text={help} class="ml-1" />}
          </span>
          {hint && (
            <label for={id} class="mt-0.5 block cursor-pointer text-xs leading-5 text-muted">
              {hint}
            </label>
          )}
        </span>
        <Switch id={id} class="mt-0.5" checked={checked} onChange={(v) => reflow(row.current, () => onChange(v))} />
      </div>
      {children && checked && (
        <div data-reflow class="mt-3">
          <Recessed>{children}</Recessed>
        </div>
      )}
    </div>
  );
}

/** An on/off switch on its own; label names it where no visible text does (a switch at the end of a row) */
export function Switch({ id, checked, onChange, label, disabled, class: className }: { id?: string; checked: boolean; onChange(v: boolean): void; label?: string; disabled?: boolean; class?: string }) {
  return <input id={id} type="checkbox" role="switch" class={cx('switch shrink-0', className)} checked={checked} disabled={disabled} aria-label={label} onChange={(e) => onChange(e.currentTarget.checked)} />;
}

/**
 * "Confirm before running" as a row of a group; saved for every tool in tools, read from the first. What goes with it
 * (children) is recessed under it; what only matters while the tools may be used is left out by the caller then, which
 * moves the rest (`reflow`)
 */
export function PermissionRow({ label, hint, help, tools, fallback = 'ask', children }: { label: string; hint?: string; help?: string; tools: string[]; fallback?: Permission; children?: ComponentChildren }) {
  const perms = settings.value.toolPermissions;
  const save = (v: Permission) => void saveSettings({ toolPermissions: { ...perms, ...Object.fromEntries(tools.map((n) => [n, v])) } });
  const [first] = tools;
  const current = (first === undefined ? undefined : perms[first]) ?? fallback;
  const row = (
    <Row
      label={label}
      hint={hint}
      help={help}
      control={
        <Select aria-label={label} value={current} onChange={(e) => {
            const v = e.currentTarget.value;
            if (isOneOf(PERMISSIONS, v)) reflow(e.currentTarget, () => save(v));
          }}>
          {PERMISSIONS.map((v) => (
            <option key={v} value={v}>
              {permLabel(v)}
            </option>
          ))}
        </Select>
      }
    />
  );
  if (!children) return row;
  return (
    <div>
      {row}
      <div class="px-4 pb-3">
        <Recessed>{children}</Recessed>
      </div>
    </div>
  );
}

/** The models a side job can use (value "providerId|modelId"), the conversation's model ('') first, the rest in `sort` */
function modelChoices(sort: ModelSort): Choice[] {
  const usable = visibleModels.value.filter((m) => keyStatus(m.providerId).present);
  return [
    { value: '', label: t('model.same') },
    ...arrangeModels(usable, { query: '', filters: [], sort }).map((m) => {
      const provider = providerById(m.providerId)?.name ?? m.providerId;
      const price = m.pricing?.inputPerMTok;
      return { value: modelKey(m.providerId, m.id), label: m.name, sub: price != null ? t('model.subPriced', { provider, price: formatUsd(price) }) : provider };
    })
  ];
}

/** The model of a side job, as a Row's second line (the row names it) */
export function ModelChoice({ label, value, onChange }: { label: string; value: string; onChange(v: string): void }) {
  return <SearchChoice label={label} value={value} choices={modelChoices(settings.value.modelSort)} onChange={onChange} controls={<ModelSortSelect />} />;
}

