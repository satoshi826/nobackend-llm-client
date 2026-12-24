// The controls over a 3D model's view (ModelFile.tsx): the light it is seen in, where that light comes from, what is
// behind it, its animation, and the side it is seen from. They change how it looks here only, never its file
import type { ReadonlySignal } from '@preact/signals';
import { useRef } from 'preact/hooks';
import { Button, cx, Icon, IconButton, IconPath, Select } from '../../../components/ui';
import type { LightSettings } from '../../../lib/scene/gltf';
import type { SunState } from '../../../lib/scene/model';
import { firstLight, hasOwnLight, litBy, TURNS, VIEW_LIGHTS, type Viewing } from '../../../lib/scene/view-light';
import { isOneOf } from '../../../lib/parse';
import { t } from './model-view-messages';

const PAUSE = 'M8 5v14M16 5v14';
/** The least height the light is turned to: lower, its shadows have no end */
const LOWEST = 2;
/** How far a drag goes from overhead to the horizon, in CSS pixels: longer than the dial, to turn it finely */
const REACH = 70;

type Direction = Pick<SunState, 'azimuth' | 'elevation'>;

/**
 * Where the light comes from, on a dial that is the sky seen from above: the middle is overhead, the rim the horizon,
 * the lower side the model's front. Dragged it turns, a press puts the light there, the arrow keys move it
 */
function LightDial({ value: { azimuth, elevation }, disabled, onChange }: { value: Direction; disabled: boolean; onChange(d: Direction): void }) {
  const from = useRef<{ x: number; y: number; at: [number, number]; moved: boolean } | null>(null);
  const out = 1 - Math.min(90, Math.max(0, elevation)) / 90;
  const turn = (azimuth * Math.PI) / 180;
  const at: [number, number] = [out * Math.sin(turn), out * Math.cos(turn)];
  /** The light at a point of the dial (1 from its middle to its rim) */
  const put = (x: number, y: number) => {
    const r = Math.min(1, Math.hypot(x, y));
    onChange({ azimuth: r < 0.02 ? azimuth : (Math.atan2(x, y) * 180) / Math.PI, elevation: Math.max(LOWEST, 90 * (1 - r)) });
  };
  const keys: Record<string, Direction> = {
    ArrowLeft: { azimuth: azimuth - 10, elevation },
    ArrowRight: { azimuth: azimuth + 10, elevation },
    ArrowUp: { azimuth, elevation: Math.min(90, elevation + 5) },
    ArrowDown: { azimuth, elevation: Math.max(LOWEST, elevation - 5) }
  };
  return (
    <div
      role="slider"
      tabIndex={disabled ? -1 : 0}
      aria-label={t('light.direction')}
      aria-disabled={disabled}
      aria-valuemin={-180}
      aria-valuemax={180}
      aria-valuenow={Math.round(azimuth)}
      aria-valuetext={t('light.directionValue', { azimuth: Math.round(azimuth), elevation: Math.round(elevation) })}
      data-tip={t('light.direction')}
      class={cx('relative size-8 shrink-0 touch-none rounded-full border border-line-strong bg-sunken transition-colors duration-200 select-none pointer-coarse:size-9', disabled ? 'cursor-not-allowed opacity-40' : 'cursor-grab hover:border-ink/50 active:cursor-grabbing')}
      onPointerDown={(e) => {
        if (disabled) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        from.current = { x: e.clientX, y: e.clientY, at, moved: false };
      }}
      onPointerMove={(e) => {
        const f = from.current;
        if (!f) return;
        const [dx, dy] = [e.clientX - f.x, e.clientY - f.y];
        if (!f.moved && Math.hypot(dx, dy) < 3) return;
        f.moved = true;
        put(f.at[0] + dx / REACH, f.at[1] + dy / REACH);
      }}
      onPointerUp={(e) => {
        const f = from.current;
        from.current = null;
        if (!f || f.moved) return;
        const box = e.currentTarget.getBoundingClientRect();
        put(((e.clientX - box.left) / box.width) * 2 - 1, ((e.clientY - box.top) / box.height) * 2 - 1);
      }}
      onPointerCancel={() => (from.current = null)}
      onKeyDown={(e) => {
        const next = keys[e.key];
        if (!next || disabled) return;
        e.preventDefault();
        onChange({ ...next, azimuth: ((((next.azimuth + 180) % 360) + 360) % 360) - 180 });
      }}
    >
      <span aria-hidden="true" class="absolute top-1/2 left-1/2 size-2.5 rounded-full bg-accent" style={{ transform: `translate(calc(-50% + ${at[0] * 10}px), calc(-50% + ${at[1] * 10}px))` }} />
    </div>
  );
}

const GROUP = 'panel shrink-0 pointer-events-auto flex items-center gap-1 rounded-xl p-1 text-ink';

export function ModelControls({ viewing, onChange, own, clips, together }: { viewing: ReadonlySignal<Viewing>; onChange(next: Partial<Viewing>): void; /** The light the file says */ own: LightSettings; clips: readonly string[]; /** Whether the clips can play as one */ together: boolean }) {
  const v = viewing.value;
  const lit = litBy(v, own);
  const { clip, playing } = v.play;
  const plain = lit.background.type === 'color';
  return (
    // In a short view (a phone's half-height sheet) one row that scrolls sideways, to leave the model in sight
    <div class="pointer-events-none absolute inset-x-2 bottom-2 flex flex-wrap items-center gap-1.5 [@container_(max-height:24rem)]:flex-nowrap [@container_(max-height:24rem)]:overflow-x-auto [@container_(max-height:24rem)]:[scrollbar-width:none]">
      <div class={GROUP}>
        {/* Another light comes from where it does, on the background chosen */}
        <Select compact aria-label={t('light.label')} class="h-8 pointer-coarse:h-9" value={v.light ?? firstLight(own)} onChange={(e) => isOneOf(VIEW_LIGHTS, e.currentTarget.value) && onChange({ light: e.currentTarget.value, direction: undefined })}>
          {VIEW_LIGHTS.filter((l) => l !== 'own' || hasOwnLight(own)).map((l) => (
            <option key={l} value={l}>
              {t(`light.${l}`)}
            </option>
          ))}
        </Select>
        <LightDial value={lit.sun} disabled={!lit.sun.on} onChange={(direction) => onChange({ direction })} />
        <IconButton label={t('background.plain')} aria-pressed={plain} class={cx('size-8 pointer-coarse:size-9', plain && 'bg-glass-strong text-ink-strong')} onClick={() => onChange({ plain: !plain })}>
          <Icon name="image" />
        </IconButton>
      </div>
      {clips.length > 0 && (
        <div class={GROUP}>
          <IconButton label={t(playing ? 'clip.pause' : 'clip.play')} class="size-8 pointer-coarse:size-9" onClick={() => onChange({ play: { clip, playing: !playing } })}>
            {playing ? <IconPath d={PAUSE} /> : <Icon name="play" />}
          </IconButton>
          {clips.length > 1 && (
            <Select compact aria-label={t('clip.label')} class="h-8 max-w-32 pointer-coarse:h-9" value={String(clip)} onChange={(e) => onChange({ play: { clip: e.currentTarget.value === 'all' ? 'all' : Number(e.currentTarget.value), playing } })}>
              {together && <option value="all">{t('clip.all')}</option>}
              {clips.map((name, i) => (
                <option key={i} value={String(i)}>
                  {name || t('clip.unnamed', { n: i + 1 })}
                </option>
              ))}
            </Select>
          )}
        </div>
      )}
      <div role="group" aria-label={t('turn.label')} class={cx(GROUP, 'gap-0! sm:ml-auto')}>
        {TURNS.map((name) => (
          <Button key={name} class="h-8 text-xs! pointer-coarse:h-9" onClick={() => onChange({ side: { name } })}>
            {t(`turn.${name}`)}
          </Button>
        ))}
      </div>
    </div>
  );
}
