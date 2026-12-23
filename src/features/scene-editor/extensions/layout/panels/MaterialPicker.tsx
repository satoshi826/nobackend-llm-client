// The material's look in one row: its swatch and its name (a preset's, or Custom). Pressed, it opens the presets as
// swatches, each with its name under it (some look alike, glass and water most), grouped by kind in one grid of
// equal columns. A name wraps between words within its column; a word longer than the column (プラスチック on a
// narrow screen) runs past both its sides alike, into the room its neighbours' shorter names leave.
import { useRef, useState } from 'preact/hooks';
import { Popover } from '../../../../../components/menu';
import { Chevron, useSelectedBox } from '../../../../../components/ui';
import type { MaterialValues } from '../../../../../lib/scene/model';
import { applyPreset, presetOf, type Preset } from '../../../../../lib/scene/presets';
import { t } from '../../../texts';
import { Swatch } from './Swatch';

/** The presets by kind: light goes through them, metals, the rest, and those whose light does more than reflect */
export const KINDS: readonly { kind: 'clear' | 'metal' | 'other' | 'special'; presets: readonly Preset[] }[] = [
  { kind: 'clear', presets: ['glass', 'frostedGlass', 'tintedGlass', 'diamond', 'water'] },
  { kind: 'metal', presets: ['gold', 'silver', 'copper', 'chrome', 'aluminium'] },
  { kind: 'other', presets: ['plastic', 'matte', 'ceramic', 'fabric', 'glowing'] },
  { kind: 'special', presets: ['brushed', 'iridescent', 'wax', 'jade', 'rubber'] }
];

/** About the picker's height, in CSS pixels: it opens above its row when there is not this much room below */
const HEIGHT = 380;

export function MaterialPicker({ values, onPick }: { values: MaterialValues; onPick: (p: Preset) => void }) {
  const [open, setOpen] = useState(false);
  const [above, setAbove] = useState(false);
  // Opened from the keyboard, the focus goes into the swatches; opened by a press, it stays, so no tooltip pops up
  const [byKeys, setByKeys] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  const box = useSelectedBox(grid, '[aria-current="true"]');
  const active = presetOf(values);
  const nameOf = (p: Preset | undefined) => (p ? t(`preset.${p}`) : t('material.custom'));
  return (
    <>
      <button
        ref={anchor}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        class="flex h-6 w-full min-w-0 items-center gap-2 rounded-md border border-line bg-sunken pr-1.5 pl-1 text-xs text-ink transition-colors duration-200 hover:border-line-strong pointer-coarse:h-8"
        onClick={(e) => {
          setAbove(innerHeight - e.currentTarget.getBoundingClientRect().bottom < HEIGHT);
          setByKeys(e.detail === 0);
          setOpen(!open);
        }}
      >
        <Swatch material={values} />
        <span class="min-w-0 flex-1 truncate text-left">{nameOf(active)}</span>
        <Chevron open={open} />
      </button>
      {open && (
        <Popover anchor={anchor.current} onClose={() => setOpen(false)} placement={above ? 'top-start' : 'bottom-start'} role="dialog" autoFocus={byKeys} label={t('material.preset')} class="w-[21rem] max-w-[calc(100vw-1rem)] p-2">
          <div ref={grid} class="relative isolate grid grid-cols-5">
            {box && (
              <span
                aria-hidden="true"
                class="absolute top-0 left-0 -z-10 rounded-lg border border-line-strong bg-glass-strong transition-[translate] duration-(--swap) ease-(--ease-out) motion-reduce:transition-none"
                style={{ width: `${box.w}px`, height: `${box.h}px`, translate: `${box.x}px ${box.y}px` }}
              />
            )}
            {KINDS.map(({ kind, presets }) => (
              <section key={kind} aria-label={t(`material.kind.${kind}`)} class="col-span-5 grid grid-cols-subgrid">
                <h4 class="col-span-5 px-1 pt-1 pb-0.5 text-[11px] text-faint">{t(`material.kind.${kind}`)}</h4>
                {presets.map((p) => (
                  <button
                    key={p}
                    type="button"
                    aria-current={p === active ? 'true' : undefined}
                    class="group flex min-w-0 flex-col items-center gap-0.5 rounded-lg pt-1 pb-1.5 text-[11px] leading-tight text-muted transition-colors duration-200 hover:text-ink aria-current:text-ink-strong"
                    onClick={() => {
                      if (p !== active) onPick(p);
                      setOpen(false);
                    }}
                  >
                    <Swatch material={applyPreset(values, p)} class="size-9 transition-transform duration-200 group-hover:scale-105 group-active:scale-95" />
                    <span class="flex justify-center self-stretch text-center [word-break:keep-all]">{nameOf(p)}</span>
                  </button>
                ))}
              </section>
            ))}
          </div>
        </Popover>
      )}
    </>
  );
}
