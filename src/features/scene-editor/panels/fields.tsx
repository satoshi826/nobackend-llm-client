// The editor's own controls: numbers, three numbers (x, y, z), a colour. Each changes as it is typed or turned, under
// one key, so a drag or a typed number is one step of undo.
import { useId } from 'preact/hooks';
import { cx, TextField } from '../../../components/ui';
import type { Vec3 } from '../../../lib/scene/model';
import { t } from '../texts';

/** Shown numbers keep at most this many decimals */
const round = (v: number, digits: number): number => Math.round(v * 10 ** digits) / 10 ** digits;

export function NumberField({ label, value, onChange, step = 0.01, min, max, digits = 3, unit, class: className }: { label: string; value: number; onChange: (v: number) => void; step?: number; min?: number; max?: number; digits?: number; unit?: string; class?: string }) {
  const id = useId();
  return (
    <label for={id} class={cx('flex min-w-0 items-center gap-1.5 text-xs text-muted', className)}>
      <span class="shrink-0">{label}</span>
      <TextField
        id={id}
        compact
        type="number"
        inputMode="decimal"
        class="w-full min-w-0 tabular-nums"
        value={round(value, digits)}
        step={step}
        min={min}
        max={max}
        onInput={(e) => {
          const v = Number(e.currentTarget.value);
          if (e.currentTarget.value !== '' && Number.isFinite(v)) onChange(min !== undefined || max !== undefined ? Math.min(max ?? Infinity, Math.max(min ?? -Infinity, v)) : v);
        }}
      />
      {unit && <span class="shrink-0 text-faint">{unit}</span>}
    </label>
  );
}

/** Three numbers in a row: x, y and z */
export function Vec3Field({ label, value, onChange, step, digits, unit }: { label: string; value: Vec3; onChange: (v: Vec3) => void; step?: number; digits?: number; unit?: string }) {
  const set = (i: number, v: number) => onChange([i === 0 ? v : value[0], i === 1 ? v : value[1], i === 2 ? v : value[2]]);
  return (
    <fieldset class="min-w-0">
      <legend class="mb-1.5 text-sm text-ink">
        {label}
        {unit && <span class="ml-1 text-xs text-faint">({unit})</span>}
      </legend>
      <div class="grid grid-cols-3 gap-2">
        {(['x', 'y', 'z'] as const).map((axis, i) => (
          <NumberField key={axis} label={axis.toUpperCase()} value={value[i] ?? 0} onChange={(v) => set(i, v)} step={step} digits={digits} />
        ))}
      </div>
    </fieldset>
  );
}

const toSrgb = (v: number): number => (v <= 0.0031308 ? v * 12.92 : 1.055 * Math.max(v, 0) ** (1 / 2.4) - 0.055);
const toLinear = (v: number): number => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);

/** A linear colour as the browser's colour input shows it (sRGB, 8 bits a channel) */
export const hexOf = (c: Vec3): string => `#${c.map((v) => Math.round(Math.min(1, Math.max(0, toSrgb(v))) * 255).toString(16).padStart(2, '0')).join('')}`;
const linearOf = (hex: string): Vec3 => {
  const n = (i: number) => toLinear(parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16) / 255);
  return [n(0), n(1), n(2)];
};

/** A colour to pick (the swatch opens the browser's own picker), its value written beside it */
export function ColorField({ label, value, onChange }: { label: string; value: Vec3; onChange: (v: Vec3) => void }) {
  const id = useId();
  const hex = hexOf(value);
  return (
    <div class="flex items-center justify-between gap-3 text-sm">
      <label for={id} class="text-ink">
        {label}
      </label>
      <span class="flex items-center gap-2">
        <span class="font-mono text-xs tabular-nums text-muted">{hex}</span>
        <input
          id={id}
          type="color"
          aria-label={t('color.pick', { name: label })}
          class="h-7 w-10 cursor-pointer rounded-md border border-line bg-sunken p-0.5 transition hover:border-line-strong"
          value={hex}
          onInput={(e) => onChange(linearOf(e.currentTarget.value))}
        />
      </span>
    </div>
  );
}
